// The sync of the account's connected computers at Hatchway into Pi: once a minute while signed in it makes, renames
// (unless renamed in Pi) and deletes ConnectedMachine things as Radius's sync does, keyed by the hub's machine id, and
// keeps each one's online state. Signed out, or the hub out of reach for three passes: nothing
// changes but `online` (false).

import {
	type Context,
	type Ctx,
	type FacetHost,
	lit,
	map,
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
import { machineGone } from "@earendil-works/pi-roam/v1/server/environments";
import { ConnectedMachine, ConnectedMachineId } from "./contract.ts";
import type { Hub, HubMachine } from "./hub.ts";
import { HubError } from "./hub-client.ts";
import { MachineStore, MachineSync } from "./own.ts";
import { sandboxesPlugin } from "./plugin.ts";

/** Where a synced computer is in Pi: its thing, its thing being deleted by the sync, or deleted by hand. */
const Place = union([
	obj({ kind: lit("made"), thing: ConnectedMachineId }),
	obj({ kind: lit("going"), thing: ConnectedMachineId }),
	obj({ kind: lit("deleted") }),
]);
type Place = Static<typeof Place>;

/** What the sync knows of one computer: its name at the hub as last synced, and where it is in Pi. */
const Entry = obj({ name: str(), place: Place });
type Entry = Static<typeof Entry>;

/** What the sync knows of each computer, by the hub's machine id. */
const Synced = sandboxesPlugin.document("connected-machines", {
	schema: obj({ machines: map(Entry) }),
	version: 1,
	initial: () => ({ machines: {} }),
	persist: true,
	checkpointWhen: () => true,
});

/** How long the sync waits between two passes, unless woken. */
const PASS_MS = 60_000;

/** How many failed passes in a row make every computer offline. */
const FAILURES_OFFLINE = 3;

/** Where a deleted-by-hand entry stands (`deleted`). */
const DELETED: Place = { kind: "deleted" };

/** Serves `MachineSync` on `host`: the connected computers' sync loop, woken once a minute or by `wake`. */
export function serveMachineSync(
	host: FacetHost<PiRoamPrincipal>,
	hub: Hub,
	options: { readonly passMs?: number } = {},
): void {
	host.serve(MachineSync, (_params, self) => {
		const synced = self.document(Synced);
		const sync = new Sync({
			passMs: options.passMs ?? PASS_MS,
			hub,
			synced,
			things: self.get(Things, {}),
			store: self.get(MachineStore, {}),
		});
		self.onLive((ctx) => sync.run(ctx));
		return {
			wake: async () => {
				await sync.wake();
				return null;
			},
			made: async ({ thing, machine }, ctx) => {
				await sync.made(thing, machine, ctx);
				return null;
			},
			gone: async ({ thing, machine }, ctx) => {
				await sync.gone(thing, machine, ctx);
				return null;
			},
		};
	});
}

type SyncParts = {
	readonly passMs: number;
	readonly hub: Hub;
	readonly synced: SingletonHandle<{ readonly machines: Readonly<Record<string, Entry>> }>;
	readonly things: Reference<typeof Things>;
	readonly store: Reference<typeof MachineStore>;
};

/** The sync's moves, for one MachineSync object. */
class Sync {
	readonly #parts: SyncParts;
	#round = new AbortController();
	#next = nextPass();
	#line: Promise<void> = Promise.resolve();
	/** Passes in a row that couldn't ask the hub. */
	#failures = 0;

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
						reportError("hatchway-sandboxes: a machine sync pass failed", error, ctx);
				});
				done.resolve();
				if (!this.#round.signal.aborted) await this.#rest(ctx);
			}
		} finally {
			this.#next.reject(new Error("hatchway-sandboxes: the machine sync ended"));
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

	/** Thing `thing` of hub machine `machine` stands: its entry is kept unless one does already. */
	async made(thing: ConnectedMachineId, machine: string, ctx: Context): Promise<void> {
		if (this.#entryOf(machine) !== undefined) return;
		const name = await this.#parts.things.nameOf({ thing }, ctx);
		if (name === null) await this.write(machine, { name: "", place: DELETED }, ctx);
		else await this.write(machine, { name, place: { kind: "made", thing } }, ctx);
	}

	/** Thing `thing` of hub machine `machine` was deleted: forgotten when the sync deleted it, else remembered. */
	async gone(thing: ConnectedMachineId, machine: string, ctx: Context): Promise<void> {
		const entry = this.#entryOf(machine);
		if (entry === undefined || entry.place.kind === "deleted" || entry.place.thing !== thing) return;
		await this.write(machine, entry.place.kind === "going" ? undefined : { ...entry, place: DELETED }, ctx);
	}

	/** Changes hub machine `machine`'s entry to `entry` (`undefined`: forgotten). */
	write(machine: string, entry: Entry | undefined, ctx: Context): Promise<void> {
		return this.#parts.synced.change((draft) => {
			if (entry === undefined) delete draft.machines[machine];
			else draft.machines[machine] = entry;
		}, ctx);
	}

	#pass(ctx: Ctx<PiRoamPrincipal>): Promise<void> {
		const work = this.#line.then(async () => {
			let listed: readonly HubMachine[];
			try {
				listed = await this.#parts.hub.machines(ctx);
				this.#failures = 0;
			} catch (error) {
				ctx.abortSignal?.throwIfAborted();
				this.#failures++;
				// A blip must not cut the sessions working on a computer: only a sign-out counts at once.
				const signedOut = error instanceof HubError && error.kind === "signed-out";
				if (signedOut || this.#failures >= FAILURES_OFFLINE) await this.#offlineAll(ctx);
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

	/** Signed out or the hub unreachable: only `online` changes, to false. */
	async #offlineAll(ctx: Ctx<PiRoamPrincipal>): Promise<void> {
		for (const [id, entry] of Object.entries(this.#parts.synced.value.machines)) {
			if (entry.place.kind !== "made") continue;
			const thing = entry.place.thing;
			const current = await this.#parts.store.get({ thing }, ctx);
			if (current === null) {
				await this.#parts.store.set({ thing, machine: id, platform: "", version: "", online: false }, ctx);
				continue;
			}
			if (!current.online) continue;
			await this.#parts.store.set(
				{ thing, machine: id, platform: current.platform, version: current.version, online: false },
				ctx,
			);
			await this.#drop(thing, ctx);
		}
	}

	/** Keeps `thing`'s system, version and `online` as listed; going offline drops the keeper's connection. */
	async #setOnline(
		id: string,
		thing: ConnectedMachineId,
		platform: string,
		version: string,
		online: boolean,
		ctx: Ctx<PiRoamPrincipal>,
	): Promise<void> {
		const current = await this.#parts.store.get({ thing }, ctx);
		const wasOnline = current?.online === true;
		if (current !== null && current.platform === platform && current.version === version && current.online === online)
			return;
		await this.#parts.store.set({ thing, machine: id, platform, version, online }, ctx);
		if (wasOnline && !online) await this.#drop(thing, ctx);
	}

	async #drop(thing: ConnectedMachineId, ctx: Ctx<PiRoamPrincipal>): Promise<void> {
		try {
			await machineGone(thing, ctx);
		} catch (error) {
			if (ctx.abortSignal?.aborted !== true)
				reportError(`hatchway-sandboxes: dropping connected computer ${thing}'s connection`, error, ctx);
		}
	}

	/** Follows hub listing `listed`: makes, renames, keeps online and deletes the things that ask. */
	async #follow(listed: readonly HubMachine[], ctx: Ctx<PiRoamPrincipal>): Promise<void> {
		const present = new Set<string>();
		for (const machine of listed) {
			if (ctx.abortSignal?.aborted === true) return;
			present.add(machine.id);
			const entry = this.#entryOf(machine.id);
			const name = machine.name === "" ? machine.id : machine.name;
			if (entry === undefined) {
				await this.#make(machine, name, ctx);
				continue;
			}
			if (entry.place.kind === "deleted") continue;
			if (entry.place.kind === "going") {
				// An interrupted delete the hub still lists: keep the thing that is still there.
				const exists = await this.#parts.things.nameOf({ thing: entry.place.thing }, ctx);
				if (exists !== null)
					await this.write(machine.id, { ...entry, place: { kind: "made", thing: entry.place.thing } }, ctx);
				continue;
			}
			const thing = entry.place.thing;
			await this.#setOnline(machine.id, thing, machine.platform, machine.version, machine.online, ctx);
			if (entry.name !== name) {
				const now = await this.#parts.things.nameOf({ thing }, ctx);
				if (now !== null) {
					if (now === entry.name) await this.#parts.things.rename({ thing, name }, ctx);
					await this.write(machine.id, { ...entry, name }, ctx);
				}
			}
		}
		for (const [id, entry] of Object.entries(this.#parts.synced.value.machines)) {
			if (present.has(id)) continue;
			if (entry.place.kind === "deleted") await this.write(id, undefined, ctx);
			else if (entry.place.kind === "made" || entry.place.kind === "going")
				await this.#remove(id, entry, entry.place.thing, ctx);
		}
	}

	/** Makes hub machine `machine` in Pi, keeping its entry. */
	async #make(machine: HubMachine, name: string, ctx: Ctx<PiRoamPrincipal>): Promise<void> {
		const { things, store } = this.#parts;
		try {
			const pi = await things.pi({}, ctx);
			const by = { kind: "person", person: await things.owner({}, ctx) } as const;
			const input = { machine: machine.id };
			const { thing } = await makeThing(
				things,
				ConnectedMachine,
				{ workspace: pi, name, input, by, key: machine.id },
				ctx,
			);
			await store.set(
				{
					thing,
					machine: machine.id,
					platform: machine.platform,
					version: machine.version,
					online: machine.online,
				},
				ctx,
			);
			await this.write(machine.id, { name, place: { kind: "made", thing } }, ctx);
			if ((await things.nameOf({ thing }, ctx)) === null)
				await this.write(machine.id, { name, place: DELETED }, ctx);
		} catch (error) {
			reportError(`hatchway-sandboxes: connected computer ${machine.id} was not made in Pi`, error, ctx);
		}
	}

	/** Deletes thing `thing` of hub machine `id`, gone from the hub; a deleted thing's entry is forgotten. */
	async #remove(id: string, entry: Entry, thing: ConnectedMachineId, ctx: Ctx<PiRoamPrincipal>): Promise<void> {
		const name = await this.#parts.things.nameOf({ thing }, ctx);
		if (name === null) {
			await this.write(id, undefined, ctx);
			return;
		}
		await this.write(id, { ...entry, place: { kind: "going", thing } }, ctx);
		try {
			await this.#parts.things.remove({ thing }, ctx);
		} catch (error) {
			reportError(`hatchway-sandboxes: removing connected computer ${id} from Pi`, error, ctx);
			return;
		}
		if (this.#entryOf(id)?.place.kind === "going") await this.write(id, undefined, ctx);
	}

	#entryOf(id: string): Entry | undefined {
		const { machines } = this.#parts.synced.value;
		return Object.hasOwn(machines, id) ? machines[id] : undefined;
	}
}

/** A pass to come: rejected once the sync ends, which nobody need be waiting for. */
function nextPass(): PromiseWithResolvers<void> {
	const next = Promise.withResolvers<void>();
	next.promise.catch(() => {});
	return next;
}
