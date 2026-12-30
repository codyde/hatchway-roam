// The sync of the account's Hatchway workspaces into Pi: once a minute while signed in it makes, renames (unless
// renamed in Pi) and deletes Workspace things as the connected computers' sync does, keyed by the hub's workspace id,
// in Global. A pass the hub can't answer (signed out, unreachable, workspaces turned off) changes nothing.

import {
	type Context,
	type Ctx,
	type FacetHost,
	lit,
	map,
	method,
	obj,
	type PiRoamPrincipal,
	type Reference,
	reportError,
	type SingletonHandle,
	type Static,
	sleep,
	str,
	union,
	withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import { makeThing, Things } from "@earendil-works/pi-roam/v1/server";
import { Workspace, WorkspaceThingId } from "./contract.ts";
import type { Hub, HubWorkspace } from "./hub.ts";
import { sandboxesPlugin } from "./plugin.ts";
import { factsOf, WorkspaceStore } from "./workspace-store.ts";

/** Where a synced workspace is in Pi: its thing, its thing being deleted by the sync, or deleted by hand. */
const Place = union([
	obj({ kind: lit("made"), thing: WorkspaceThingId }),
	obj({ kind: lit("going"), thing: WorkspaceThingId }),
	obj({ kind: lit("deleted") }),
]);
type Place = Static<typeof Place>;

/** What the sync knows of one workspace: its name at the hub as last synced, and where it is in Pi. */
const Entry = obj({ name: str(), place: Place });
type Entry = Static<typeof Entry>;

/** What the sync knows of each workspace, by the hub's workspace id. */
const Synced = sandboxesPlugin.document("workspace-sync", {
	schema: obj({ workspaces: map(Entry) }),
	version: 1,
	initial: () => ({ workspaces: {} }),
	persist: true,
	checkpointWhen: () => true,
});

/** How long the sync waits between two passes, unless woken. */
const PASS_MS = 60_000;

/** Where a deleted-by-hand entry stands (`deleted`). */
const DELETED: Place = { kind: "deleted" };

/** The workspaces' sync: a pass now, and the kind's hooks telling it a thing was made or deleted. */
export const WorkspaceSync = sandboxesPlugin.local("workspace-sync", {
	version: 1,
	params: {},
	members: {
		/** Runs a sync pass now, answering once it ran. */
		wake: method(obj({})),
		/** Thing `thing` of hub workspace `workspace` was made: the sync keeps it even if the make's answer was lost. */
		made: method(obj({ thing: WorkspaceThingId, workspace: str() })),
		/** Thing `thing` of hub workspace `workspace` was deleted. */
		gone: method(obj({ thing: WorkspaceThingId, workspace: str() })),
	},
});

/** Serves `WorkspaceSync` on `host`: the workspaces' sync loop, woken once a minute or by `wake`. */
export function serveWorkspaceSync(
	host: FacetHost<PiRoamPrincipal>,
	hub: Hub,
	options: { readonly passMs?: number } = {},
): void {
	host.serve(WorkspaceSync, (_params, self) => {
		const synced = self.document(Synced);
		const sync = new Sync({
			passMs: options.passMs ?? PASS_MS,
			hub,
			synced,
			things: self.get(Things, {}),
			store: self.get(WorkspaceStore, {}),
		});
		self.onLive((ctx) => sync.run(ctx));
		return {
			wake: async () => {
				await sync.wake();
				return null;
			},
			made: async ({ thing, workspace }, ctx) => {
				await sync.made(thing, workspace, ctx);
				return null;
			},
			gone: async ({ thing, workspace }, ctx) => {
				await sync.gone(thing, workspace, ctx);
				return null;
			},
		};
	});
}

type SyncParts = {
	readonly passMs: number;
	readonly hub: Hub;
	readonly synced: SingletonHandle<{ readonly workspaces: Readonly<Record<string, Entry>> }>;
	readonly things: Reference<typeof Things>;
	readonly store: Reference<typeof WorkspaceStore>;
};

/** The sync's moves, for one WorkspaceSync object. */
class Sync {
	readonly #parts: SyncParts;
	#round = new AbortController();
	#next = nextPass();
	#line: Promise<void> = Promise.resolve();

	constructor(parts: SyncParts) {
		this.#parts = parts;
	}

	/** Passes until the object ends: one now, then one a minute or when woken. */
	async run(ctx: Ctx<PiRoamPrincipal>): Promise<void> {
		try {
			for (;;) {
				const done = this.#next;
				this.#next = nextPass();
				this.#round = new AbortController();
				await this.#pass(ctx).catch((error: unknown) => {
					if (ctx.abortSignal?.aborted !== true)
						reportError("hatchway-sandboxes: a workspace sync pass failed", error, ctx);
				});
				done.resolve();
				if (!this.#round.signal.aborted) await this.#rest(ctx);
			}
		} finally {
			this.#next.reject(new Error("hatchway-sandboxes: the workspace sync ended"));
		}
	}

	/** A pass now, or right after the one under way: resolves once it ran. */
	wake(): Promise<void> {
		this.#round.abort();
		return this.#next.promise;
	}

	async #rest(ctx: Ctx<PiRoamPrincipal>): Promise<void> {
		try {
			await sleep(this.#parts.passMs, withAbortSignal(this.#round.signal, ctx));
		} catch (error) {
			if (ctx.abortSignal?.aborted === true) throw error;
		}
	}

	/** Thing `thing` of hub workspace `workspace` stands: its entry is kept unless one does already. */
	async made(thing: WorkspaceThingId, workspace: string, ctx: Context): Promise<void> {
		if (this.#entryOf(workspace) !== undefined) return;
		const name = await this.#parts.things.nameOf({ thing }, ctx);
		if (name === null) await this.write(workspace, { name: "", place: DELETED }, ctx);
		else await this.write(workspace, { name, place: { kind: "made", thing } }, ctx);
	}

	/** Thing `thing` of hub workspace `workspace` was deleted: forgotten when the sync deleted it, else remembered. */
	async gone(thing: WorkspaceThingId, workspace: string, ctx: Context): Promise<void> {
		const entry = this.#entryOf(workspace);
		if (entry === undefined || entry.place.kind === "deleted" || entry.place.thing !== thing) return;
		await this.write(workspace, entry.place.kind === "going" ? undefined : { ...entry, place: DELETED }, ctx);
	}

	/** Changes hub workspace `workspace`'s entry to `entry` (`undefined`: forgotten). */
	write(workspace: string, entry: Entry | undefined, ctx: Context): Promise<void> {
		return this.#parts.synced.change((draft) => {
			if (entry === undefined) delete draft.workspaces[workspace];
			else draft.workspaces[workspace] = entry;
		}, ctx);
	}

	#pass(ctx: Ctx<PiRoamPrincipal>): Promise<void> {
		const work = this.#line.then(async () => {
			let listed: readonly HubWorkspace[];
			try {
				listed = await this.#parts.hub.workspaces(ctx);
			} catch {
				// Signed out or the hub out of reach: a passing failure changes nothing.
				return;
			}
			await this.#follow(listed, ctx);
		});
		this.#line = work.then(
			() => {},
			() => {},
		);
		return work;
	}

	/** Follows hub listing `listed`: makes, renames, updates facts and deletes the things that ask. */
	async #follow(listed: readonly HubWorkspace[], ctx: Ctx<PiRoamPrincipal>): Promise<void> {
		const present = new Set<string>();
		for (const workspace of listed) {
			if (ctx.abortSignal?.aborted === true) return;
			present.add(workspace.id);
			const entry = this.#entryOf(workspace.id);
			const name = workspace.name === "" ? workspace.id : workspace.name;
			if (entry === undefined) {
				await this.#make(workspace, name, ctx);
				continue;
			}
			if (entry.place.kind === "deleted") continue;
			if (entry.place.kind === "going") {
				// An interrupted delete the hub still lists: keep the thing that is still there.
				const exists = await this.#parts.things.nameOf({ thing: entry.place.thing }, ctx);
				if (exists !== null)
					await this.write(workspace.id, { ...entry, place: { kind: "made", thing: entry.place.thing } }, ctx);
				continue;
			}
			const thing = entry.place.thing;
			await this.#parts.store.set({ thing, facts: factsOf(workspace) }, ctx);
			if (entry.name !== name) {
				const now = await this.#parts.things.nameOf({ thing }, ctx);
				if (now !== null) {
					if (now === entry.name) await this.#parts.things.rename({ thing, name }, ctx);
					await this.write(workspace.id, { ...entry, name }, ctx);
				}
			}
		}
		for (const [id, entry] of Object.entries(this.#parts.synced.value.workspaces)) {
			if (present.has(id)) continue;
			if (entry.place.kind === "deleted") await this.write(id, undefined, ctx);
			else if (entry.place.kind === "made" || entry.place.kind === "going")
				await this.#remove(id, entry, entry.place.thing, ctx);
		}
	}

	/** Makes hub workspace `workspace` in Pi, keeping its entry. */
	async #make(workspace: HubWorkspace, name: string, ctx: Ctx<PiRoamPrincipal>): Promise<void> {
		const { things, store } = this.#parts;
		try {
			const pi = await things.pi({}, ctx);
			const by = { kind: "person", person: await things.owner({}, ctx) } as const;
			const input = { workspace: workspace.id };
			const { thing } = await makeThing(
				things,
				Workspace,
				{ workspace: pi, name, input, by, key: workspace.id },
				ctx,
			);
			await store.set({ thing, facts: factsOf(workspace) }, ctx);
			await this.write(workspace.id, { name, place: { kind: "made", thing } }, ctx);
			if ((await things.nameOf({ thing }, ctx)) === null)
				await this.write(workspace.id, { name, place: DELETED }, ctx);
		} catch (error) {
			reportError(`hatchway-sandboxes: workspace ${workspace.id} was not made in Pi`, error, ctx);
		}
	}

	/** Deletes thing `thing` of hub workspace `id`, gone from the hub; a deleted thing's entry is forgotten. */
	async #remove(id: string, entry: Entry, thing: WorkspaceThingId, ctx: Ctx<PiRoamPrincipal>): Promise<void> {
		const name = await this.#parts.things.nameOf({ thing }, ctx);
		if (name === null) {
			await this.write(id, undefined, ctx);
			return;
		}
		await this.write(id, { ...entry, place: { kind: "going", thing } }, ctx);
		try {
			await this.#parts.things.remove({ thing }, ctx);
		} catch (error) {
			reportError(`hatchway-sandboxes: removing workspace ${id} from Pi`, error, ctx);
			return;
		}
		if (this.#entryOf(id)?.place.kind === "going") await this.write(id, undefined, ctx);
	}

	#entryOf(id: string): Entry | undefined {
		const { workspaces } = this.#parts.synced.value;
		return Object.hasOwn(workspaces, id) ? workspaces[id] : undefined;
	}
}

/** A pass to come: rejected once the sync ends, which nobody need be waiting for. */
function nextPass(): PromiseWithResolvers<void> {
	const next = Promise.withResolvers<void>();
	next.promise.catch(() => {});
	return next;
}
