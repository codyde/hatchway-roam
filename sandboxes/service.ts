// The server's one object for its sandboxes: the per-session `ensure` job, the relay and its tickets and Work follows,
// the hub's actions on a box, and the archive watch's closing and napping. The hub's token stays in this facet.

import { randomBytes } from "node:crypto";
import {
	appendedPath,
	awaitWithContext,
	type Context,
	type Ctx,
	type FacetHost,
	type FolderPath,
	invalid,
	type PiRoamPrincipal,
	type Reference,
	type RegistryValue,
	reportError,
	type SessionId,
	until,
	untilAborted,
	uuidv7,
	withAbortSignal,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import type { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { InstructionsKind } from "@earendil-works/pi-roam/v1/prompt";
import {
	callerKey,
	makeThing,
	OneThing,
	placedFolder,
	ServerRuntime,
	SessionAccess,
	Things,
	type Transport,
	type TransportEvents,
} from "@earendil-works/pi-roam/v1/server";
import {
	MachineConnections,
	type MachineKeep,
	reachMachine,
	reconnectMachine,
} from "@earendil-works/pi-roam/v1/server/environments";
import { AgentKind } from "@earendil-works/pi-roam/v1/sessions";
import {
	type BoxFacts,
	type ConnectedMachineId,
	NewSandbox,
	type Provider,
	Sandbox,
	type SandboxId,
	type WorkspaceThingId,
} from "./contract.ts";
import { ArchiveWatch } from "./follow-sessions.ts";
import type { Box, Hub } from "./hub.ts";
import {
	type EnsureAnswer,
	GONE_MESSAGE,
	goneFacts,
	MachineStore,
	type RelayHolder,
	type RelayTarget,
	SandboxHolder,
	type SandboxRow,
	SandboxService,
	SandboxStore,
} from "./own.ts";
import { sandboxesPlugin } from "./plugin.ts";
import { Relay, type Ticketed } from "./relay.ts";
import { WorkspaceStore } from "./workspace-store.ts";

/** The door into a sandbox, as this facet uses it: `open(box, token, events, context)` answers the pi-env stream. */
export type Door = {
	open(
		box: string,
		token: string,
		events: TransportEvents,
		context: Context,
	): Promise<{ write(data: Uint8Array): void; close(): void | Promise<void> }>;
};

/** The post box into a connected computer, as this facet uses it: `open(machine, token, events, context)` answers a pi-env stream. */
export type PostBox = {
	open(
		machine: string,
		token: string,
		events: TransportEvents,
		context: Context,
	): Promise<{ write(data: Uint8Array): void; close(): void | Promise<void> }>;
};

/** What the service is made with: the hub, the door, the post box and the server's own values. */
export type ServiceDeps = {
	readonly hub: Hub;
	readonly door: Door;
	readonly postBox: PostBox;
	readonly store: Reference<typeof SandboxStore>;
	readonly machines: Reference<typeof MachineStore>;
	readonly workspaces: Reference<typeof WorkspaceStore>;
	readonly runtime: RegistryValue<ServerRuntime>;
	readonly keep: RegistryValue<MachineKeep>;
};

/** What the plugin's own seed was named before: renamed once to `NEW_SANDBOX_NAME` while it still has it. */
const OLD_NEW_SANDBOX_NAME = "New sandbox";
const NEW_SANDBOX_NAME = "Hatchway sandbox";

/** A ticket's holder: what the relay keeps for it, which channel it opens, an agent's Work, and its session once one holds it. */
type Ticket = Ticketed & {
	readonly work: Reference<typeof SandboxHolder> | undefined;
	readonly session: SessionId | undefined;
	/** For a machine ticket: the hub's id of the connected computer the post box reaches. */
	readonly hubMachine?: string;
};

/** A keyed refusal the relay answers with (`error gone` and the like). */
type KeyedError = Error & { readonly key: string };

/** An error the relay answers with key `key`: its words stay on the server. */
function keyed(key: string, message: string): KeyedError {
	return Object.assign(new Error(message), { key });
}

/** What the agent reads when the hub no longer has its session's sandbox. */
function goneError(): Error {
	return new Error(GONE_MESSAGE);
}

/** Serves `SandboxService` on `host`, with the relay held for its life. */
export function serveService(
	host: FacetHost<PiRoamPrincipal>,
	deps: { readonly hub: Hub; readonly door: Door; readonly postBox: PostBox },
): void {
	host.serve(SandboxService, (_params, self) => {
		const runtime = self.registry(ServerRuntime);
		const service = new SandboxHub({
			hub: deps.hub,
			door: deps.door,
			postBox: deps.postBox,
			store: self.get(SandboxStore, {}),
			machines: self.get(MachineStore, {}),
			workspaces: self.get(WorkspaceStore, {}),
			runtime,
			keep: self.registry(MachineConnections),
		});
		const relay = self.open(
			async () =>
				Relay.start<Ticket>(runtime.value.dataDir, (ticket, token, events, signal) =>
					service.openChannel(ticket, token, events, signal),
				),
			(opened) => opened.end(),
		);
		service.attachRelay(relay);
		self.onLive(async (ctx) => {
			service.wentLive(ctx);
			await untilAborted(ctx);
		});
		return {
			ensure: ({ session, provider, from }, ctx) => service.ensure(session, provider, from, ctx),
			target: ({ machine, holder }, ctx) => service.target(machine, holder, ctx),
			reach: ({ thing }, ctx) => service.reach(thing, ctx),
			refresh: ({ thing }, ctx) => service.refresh(thing, ctx),
			nap: ({ thing }, ctx) => service.nap(thing, ctx),
			wake: ({ thing }, ctx) => service.wake(thing, ctx),
			remove: ({ thing }, ctx) => service.remove(thing, ctx),
			thingGone: ({ thing }, ctx) => service.thingGone(thing, ctx),
			forgetMachine: ({ machine }, ctx) => service.forgetMachine(machine, ctx),
			forgetSession: ({ session }, ctx) => service.forgetSession(session, ctx),
		};
	});
}

/** The server's sandboxes for one life of the service object. */
class SandboxHub {
	readonly #deps: ServiceDeps;
	readonly #live = Promise.withResolvers<Ctx<PiRoamPrincipal>>();
	readonly #jobs = new Map<SessionId, Promise<EnsureAnswer>>();
	readonly #tickets = new Map<string, Ticket>();
	readonly #stops = new Map<string, AbortController>();
	#relay: { readonly value: Relay<Ticket> } | undefined;
	#watch: ArchiveWatch | undefined;
	#closed = false;

	constructor(deps: ServiceDeps) {
		this.#deps = deps;
	}

	/** Gives the service its relay native (opened before it goes live). */
	attachRelay(relay: { readonly value: Relay<Ticket> }): void {
		this.#relay = relay;
	}

	/** The service is live: resolve its context, rename the old seed and start watching the sessions the store knows. */
	wentLive(ctx: Ctx<PiRoamPrincipal>): void {
		this.#live.resolve(ctx);
		void this.#renameSeed(ctx);
		ctx.abortSignal?.addEventListener(
			"abort",
			() => {
				this.#closed = true;
				this.#watch?.stop();
			},
			{ once: true },
		);
		const watch = new ArchiveWatch({
			live: ctx,
			sessions: async (at) => (await this.#deps.store.all(at)).map((row) => row.session),
			onGone: (session, at) => this.#onGone(session, at),
		});
		this.#watch = watch;
		void watch.catchUp().catch((error: unknown) => {
			if (ctx.abortSignal?.aborted !== true) reportError("hatchway-sandboxes: catching up archives", error, ctx);
		});
	}

	/** Renames the seeded New sandbox thing once, only while it still has its old name. */
	async #renameSeed(ctx: Ctx<PiRoamPrincipal>): Promise<void> {
		try {
			const one = await ctx.get(OneThing, { kind: NewSandbox.name });
			const id = await until(one.thing, (value) => value !== "", ctx);
			const things = await ctx.get(Things, {});
			try {
				if ((await things.nameOf({ thing: id }, ctx)) === OLD_NEW_SANDBOX_NAME) {
					await things.rename({ thing: id, name: NEW_SANDBOX_NAME }, ctx);
				}
			} finally {
				things.release();
			}
		} catch (error) {
			if (ctx.abortSignal?.aborted !== true)
				reportError("hatchway-sandboxes: renaming the seeded New sandbox thing", error, ctx);
		}
	}

	/** The relay's channel opener: checks the holder's Work, then the door or the post box. */
	async openChannel(ticket: Ticket, token: string, events: TransportEvents, signal: AbortSignal): Promise<Transport> {
		if (ticket.work !== undefined && !ticket.work.works.value)
			throw keyed("notAgent", "hatchway-sandboxes: not an agent working in this session");
		const live = await this.#live.promise;
		const scope = withAbortSignal(signal, live);
		if (ticket.kind === "machine") {
			const machine = ticket.hubMachine;
			if (machine === undefined) throw keyed("refused", "hatchway-sandboxes: no machine for this ticket");
			const transport = await this.#deps.postBox.open(machine, token, events, scope);
			if (ticket.work !== undefined && !ticket.work.works.value) {
				await Promise.resolve(transport.close()).catch(() => {});
				throw keyed("notAgent", "hatchway-sandboxes: not an agent working in this session");
			}
			return transport;
		}
		const box = await this.#deps.hub.get(ticket.subject, scope);
		if (box === undefined) {
			await this.#setGone(ticket.subject, undefined, live);
			throw keyed("gone", GONE_MESSAGE);
		}
		await this.#remember(ticket.subject, box.facts, live);
		if (ticket.work !== undefined && !ticket.work.works.value)
			throw keyed("notAgent", "hatchway-sandboxes: not an agent working in this session");
		return this.#deps.door.open(ticket.subject, token, events, scope);
	}

	/**
	 * Session `session`'s one sandbox, made once at `provider` on first use (a copy of Workspace thing `from`, when
	 * given) and resumed from the store after a restart.
	 */
	ensure(
		session: SessionId,
		provider: Provider,
		from: WorkspaceThingId | undefined,
		callerCtx: Ctx<PiRoamPrincipal>,
	): Promise<EnsureAnswer> {
		if (this.#closed) return Promise.reject(new Error("hatchway-sandboxes: the server's sandboxes closed"));
		let job = this.#jobs.get(session);
		if (job === undefined) {
			const started = this.#runEnsure(session, provider, from).finally(() => {
				if (this.#jobs.get(session) === started) this.#jobs.delete(session);
			});
			// A job whose caller left goes on for the next caller; its failure is kept for whoever waits now.
			started.catch(() => {});
			this.#jobs.set(session, started);
			job = started;
		}
		return awaitWithContext(job, callerCtx);
	}

	async #runEnsure(session: SessionId, provider: Provider, from: WorkspaceThingId | undefined): Promise<EnsureAnswer> {
		const ctx = await this.#live.promise;
		ctx.abortSignal?.throwIfAborted();
		let workspace = "";
		if (from !== undefined) {
			const facts = await this.#deps.workspaces.get({ thing: from }, ctx);
			if (facts === null) throw new Error("hatchway-sandboxes: that workspace isn't known here");
			workspace = facts.workspace;
		}
		const start = await this.#deps.store.start(
			{ session, key: uuidv7(), name: `pi-${randomBytes(3).toString("hex")}`, provider, workspace },
			ctx,
		);
		let box: Box;
		let repoDir = start.repoDir;
		let syncError = start.syncError;
		if (start.box === "") {
			if (start.workspace !== "") {
				// A copy of the workspace's template, under the stored key: the same box on a retry.
				const made = await this.#deps.hub.workspaceSandbox(
					start.workspace,
					{ name: start.name, key: start.key },
					ctx,
				);
				box = made.box;
				repoDir = made.repoDir;
				syncError = made.syncError ?? "";
				await this.#deps.store.setBox(
					{
						session,
						box: box.id,
						name: box.name,
						facts: box.facts,
						repoDir,
						commit: made.commit ?? "",
						syncError,
					},
					ctx,
				);
			} else {
				box = await this.#deps.hub.create({ name: start.name, key: start.key, provider: start.provider }, ctx);
				await this.#deps.store.setBox({ session, box: box.id, name: box.name, facts: box.facts }, ctx);
			}
		} else {
			const found = await this.#boxAtHub(start.box, ctx);
			if (found === undefined) {
				await this.#setGone(start.box, undefined, ctx);
				throw goneError();
			}
			box = found;
			await this.#remember(start.box, box.facts, ctx);
		}
		const things = await ctx.get(Things, {});
		try {
			const made = await makeThing(
				things,
				Sandbox,
				{
					workspace: session,
					name: box.name,
					input: { box: box.id },
					by: { kind: "plugin", plugin: sandboxesPlugin.name },
					// The same key every time: a retry after a crash answers the live thing, never a second.
					key: `${sandboxesPlugin.name}:${session}`,
				},
				ctx,
			);
			const thing = made.thing;
			if (start.thing !== thing) await this.#deps.store.setThing({ session, thing }, ctx);
			// A session started from a workspace works in its repository folder; any other in the sandbox's work folder.
			const folder =
				start.workspace !== ""
					? await this.#repoFolder(things, session, thing, repoDir, ctx)
					: await this.#workFolder(things, session, thing, ctx);
			if (!start.moved) {
				await this.#moveMain(session, thing, folder, ctx);
				await this.#deps.store.setMoved({ session }, ctx);
			}
			// A fast-forward that failed is a note for the agents, never an error of the start.
			if (start.workspace !== "" && syncError !== "") await this.#noteSync(session, syncError, ctx);
			this.#watch?.watch(session);
			return { sandbox: thing, folder };
		} finally {
			things.release();
		}
	}

	/**
	 * The workspace's repository folder in the sandbox, placed: `repoDir` as the hub's answer named it (the sandbox's
	 * home's `work` folder when the start row has none).
	 */
	async #repoFolder(
		things: Reference<typeof Things>,
		session: SessionId,
		thing: SandboxId,
		repoDir: string,
		ctx: Ctx<PiRoamPrincipal>,
	): Promise<FolderPath> {
		const host = await reachMachine(things, this.#deps.keep.value, session, thing, ctx);
		if (host === undefined) throw new Error("hatchway-sandboxes: this session's sandbox can't be reached");
		// The hub names the repository under `/root`, the box's home: the sandbox's own home spells it.
		const relative =
			repoDir === "/root" ? "" : repoDir.startsWith("/root/") ? repoDir.slice("/root/".length) : undefined;
		const wanted = relative === undefined ? repoDir : relative === "" ? host.home : appendedPath(host.home, relative);
		if (wanted === undefined) throw new Error("hatchway-sandboxes: the repository's folder isn't a full path");
		const placed = await placedFolder(host.env, wanted, ctx);
		if (!placed.ok) {
			throw new Error(
				`hatchway-sandboxes: couldn't find ${wanted} in the workspace's sandbox: ${placed.error.message}`,
			);
		}
		return placed.value;
	}

	/** Leaves the agents a note about a fast-forward that failed: never an error, and the same one on a retry. */
	async #noteSync(session: SessionId, why: string, ctx: Ctx<PiRoamPrincipal>): Promise<void> {
		try {
			const things = await ctx.get(Things, {});
			try {
				await makeThing(
					things,
					InstructionsKind,
					{
						workspace: session,
						name: "Workspace sync",
						input: {
							text: `This sandbox is a copy of the workspace, but the newest changes of its repository couldn't be pulled in: ${why}`,
						},
						by: { kind: "plugin", plugin: sandboxesPlugin.name },
						key: `${sandboxesPlugin.name}:${session}:workspace-sync`,
					},
					ctx,
				);
			} finally {
				things.release();
			}
		} catch (error) {
			if (ctx.abortSignal?.aborted === true) throw error;
			reportError("hatchway-sandboxes: leaving the workspace sync note", error, ctx);
		}
	}

	/**
	 * The sandbox's work folder, made and placed: `work` in its home (`/root/work` on a real sandbox). Reaching the
	 * machine here is the first connect, which prepares the door and holds the helper upload, so it can take seconds.
	 */
	async #workFolder(
		things: Reference<typeof Things>,
		session: SessionId,
		thing: SandboxId,
		ctx: Ctx<PiRoamPrincipal>,
	): Promise<FolderPath> {
		const host = await reachMachine(things, this.#deps.keep.value, session, thing, ctx);
		if (host === undefined) throw new Error("hatchway-sandboxes: this session's sandbox can't be reached");
		const path = appendedPath(host.home, "work");
		if (path === undefined) throw new Error("hatchway-sandboxes: the sandbox's home isn't a full path");
		const made = await host.env.createDir(path, { recursive: true }, ctx);
		if (!made.ok) {
			throw new Error(`hatchway-sandboxes: couldn't make ${path} in the sandbox: ${made.error.message}`);
		}
		const placed = await placedFolder(host.env, path, ctx);
		if (!placed.ok) throw placed.error;
		return placed.value;
	}

	/** Moves session `session`'s main conversation and default to `/root/work` on Sandbox thing `sandbox`. */
	async #moveMain(
		session: SessionId,
		sandbox: SandboxId,
		folder: FolderPath,
		ctx: Ctx<PiRoamPrincipal>,
	): Promise<void> {
		await this.#deps.runtime.value.host.root(async (root) => {
			const access = await root.get(SessionAccess, {
				session,
				callerKey: callerKey({ kind: "server" }),
			});
			try {
				const answer = await until(access.answer, (value) => value !== undefined && value !== null, root);
				if (answer === null) throw goneError();
				const agent = await root.get(AgentKind.contract, { workspace: session, thing: answer.agentThing });
				try {
					const configure = withTicks(agent, "configure");
					if (configure === undefined) throw new Error("hatchway-sandboxes: no Configure on the session's agent");
					const main = await until(configure.main, (value) => value !== undefined, root);
					await configure.moveLocation(
						{
							...(main === null ? {} : { conversation: main }),
							location: { machine: sandbox, folder },
						},
						root,
					);
				} finally {
					agent.release();
				}
			} finally {
				access.release();
			}
		}, ctx);
	}

	/** The relay target of machine `machine` (a Sandbox thing or a ConnectedMachine) for `holder`. */
	async target(machine: MachineId, holder: RelayHolder, ctx: Ctx<PiRoamPrincipal>): Promise<RelayTarget> {
		const row = await this.#deps.store.boxOfThing({ thing: machine as SandboxId }, ctx);
		let made: Omit<Ticket, "work">;
		if (row !== null) {
			if (row.facts.state === "gone") throw goneError();
			made = { key: ticketKey(machine, holder), kind: "sandbox", subject: row.box, session: undefined };
		} else {
			const facts = await this.#deps.machines.get({ thing: machine as ConnectedMachineId }, ctx);
			if (facts === null) throw invalid("args", `hatchway-sandboxes: no sandbox or connected computer ${machine}`);
			made = {
				key: ticketKey(machine, holder),
				kind: "machine",
				subject: machine,
				hubMachine: facts.machine,
				session: undefined,
			};
		}
		const key = made.key;
		let ticket = this.#tickets.get(key);
		if (ticket === undefined) {
			const live = await this.#live.promise;
			const work =
				holder.kind === "agent"
					? await live.get(SandboxHolder, {
							workspace: holder.workspace,
							machine,
							session: holder.session,
						})
					: undefined;
			const next: Ticket = {
				...made,
				work,
				session: holder.kind === "agent" ? holder.session : undefined,
			};
			ticket = next;
			this.#tickets.set(key, next);
			if (work !== undefined) {
				const stop = new AbortController();
				this.#stops.set(key, stop);
				void this.#followWork(next, work, withAbortSignal(stop.signal, live));
			}
		}
		const relay = this.#relay;
		if (relay === undefined) throw new Error("hatchway-sandboxes: the relay isn't open yet");
		return relay.value.issue(ticket);
	}

	/** Closes the ticket's channels whenever the agent's Work goes, and goes on watching for it to come back. */
	async #followWork(ticket: Ticket, work: Reference<typeof SandboxHolder>, ctx: Context): Promise<void> {
		try {
			for (;;) {
				await until(work.works, (now) => !now, ctx);
				this.#relay?.value.close(ticket.key);
				await until(work.works, (now) => now, ctx);
			}
		} catch {
			// The ticket was revoked, or the service ended.
		}
	}

	/** Checks Sandbox thing `thing`'s box at the hub, refusing a gone one; answers its box id and name. */
	async reach(thing: SandboxId, ctx: Ctx<PiRoamPrincipal>): Promise<{ box: string; name: string }> {
		const row = await this.#rowOfThing(thing, ctx);
		const found = await this.#boxAtHub(row.box, ctx);
		if (found === undefined) {
			await this.#setGone(row.box, row.facts, ctx);
			throw goneError();
		}
		await this.#remember(row.box, found.facts, ctx);
		return { box: found.id, name: found.name };
	}

	/** Reads the hub's facts of Sandbox thing `thing`'s box, keeping them (unknown when the hub can't be asked). */
	async refresh(thing: SandboxId, ctx: Ctx<PiRoamPrincipal>): Promise<null> {
		const row = await this.#deps.store.boxOfThing({ thing }, ctx);
		if (row === null) return null;
		try {
			const found = await this.#deps.hub.get(row.box, ctx);
			if (found === undefined) await this.#setGone(row.box, row.facts, ctx);
			else await this.#remember(row.box, found.facts, ctx);
		} catch (error) {
			if (ctx.abortSignal?.aborted !== true) {
				const unknown: BoxFacts = { ...row.facts, state: "unknown", online: false };
				await this.#remember(row.box, unknown, ctx).catch(() => {});
				reportError(`hatchway-sandboxes: asking the hub about sandbox ${row.box}`, error, ctx);
			}
		}
		return null;
	}

	/** Suspends the box now, memory and processes kept. */
	async nap(thing: SandboxId, ctx: Ctx<PiRoamPrincipal>): Promise<null> {
		const row = await this.#rowOfThing(thing, ctx);
		await this.#closeAndNap(row, ctx);
		return null;
	}

	/** Wakes the box without waiting for the next use. */
	async wake(thing: SandboxId, ctx: Ctx<PiRoamPrincipal>): Promise<null> {
		const row = await this.#rowOfThing(thing, ctx);
		await this.#deps.hub.wake(row.box, ctx);
		await this.refresh(thing, ctx);
		return null;
	}

	/** Deletes the box at the hub. */
	async remove(thing: SandboxId, ctx: Ctx<PiRoamPrincipal>): Promise<null> {
		const row = await this.#rowOfThing(thing, ctx);
		await this.#deps.hub.remove(row.box, ctx);
		await this.#deps.store.setFacts({ box: row.box, facts: goneFacts(row.facts) }, ctx);
		this.#revokeBox(row.box);
		await this.#dropKeeper(thing, ctx);
		return null;
	}

	/** The Sandbox thing `thing` was deleted: close its channels and leave its box napping at the hub. */
	async thingGone(thing: SandboxId, ctx: Ctx<PiRoamPrincipal>): Promise<null> {
		const row = await this.#deps.store.boxOfThing({ thing }, ctx);
		if (row === null) return null;
		await this.#leaveNapping(row, ctx);
		return null;
	}

	/** ConnectedMachine thing `machine` is gone: revoke its tickets and close its channels. */
	async forgetMachine(machine: ConnectedMachineId, _ctx: Ctx<PiRoamPrincipal>): Promise<null> {
		this.#revokeWhere((ticket) => ticket.kind === "machine" && ticket.subject === machine);
		this.#relay?.value.revokeMachine(machine);
		return null;
	}

	/** Session `session` is gone for good: leave its box napping, revoke its tickets, and forget its rows. */
	async forgetSession(session: SessionId, ctx: Ctx<PiRoamPrincipal>): Promise<null> {
		this.#watch?.forget(session);
		const row = await this.#deps.store.boxOfSession({ session }, ctx);
		if (row !== null) {
			await this.#leaveNapping(row, ctx);
			this.#revokeBox(row.box);
		}
		await this.#deps.store.forgetSession({ session }, ctx);
		return null;
	}

	/** The archive watch's callback: closes the session's channels and naps its box. */
	async #onGone(session: SessionId, ctx: Ctx<PiRoamPrincipal>): Promise<void> {
		const row = await this.#deps.store.boxOfSession({ session }, ctx);
		if (row === null) return;
		await this.#closeAndNap(row, ctx);
	}

	/**
	 * What a deleted thing or session leaves: its connections closed and its box napping. A hub that can't be asked
	 * must not hold up the deletion: with no connection left, the hub naps the box by itself.
	 */
	async #leaveNapping(row: SandboxRow, ctx: Ctx<PiRoamPrincipal>): Promise<void> {
		try {
			await this.#closeAndNap(row, ctx);
		} catch (error) {
			ctx.abortSignal?.throwIfAborted();
			reportError(`hatchway-sandboxes: napping ${row.box}, whose session went`, error, ctx);
		}
	}

	/** Closes the row's channels, then naps its box (when the hub still has it) and records the hub's answer. */
	async #closeAndNap(row: SandboxRow, ctx: Ctx<PiRoamPrincipal>): Promise<void> {
		this.#relay?.value.closeBox(row.box);
		if (row.thing !== "") await this.#dropKeeper(row.thing as SandboxId, ctx);
		const found = await this.#boxAtHub(row.box, ctx);
		if (found === undefined) {
			await this.#setGone(row.box, row.facts, ctx);
			return;
		}
		// Asleep already (every start looks at archived sessions again): nothing to do.
		if (found.facts.state !== "running") {
			await this.#remember(row.box, found.facts, ctx);
			return;
		}
		await this.#deps.hub.nap(row.box, ctx);
		await this.#remember(row.box, await this.#factsAfterNap(row.box, found.facts, ctx), ctx);
	}

	/** After a nap the box is napping; its facts come from the hub again (the old ones stand if it can't be asked). */
	async #factsAfterNap(box: string, before: BoxFacts, ctx: Ctx<PiRoamPrincipal>): Promise<BoxFacts> {
		try {
			const found = await this.#deps.hub.get(box, ctx);
			return found === undefined ? goneFacts(before) : found.facts;
		} catch {
			return { ...before, state: "napping", online: false };
		}
	}

	/** Drops the keeper's connection for Sandbox thing `thing` (next reach connects again). */
	async #dropKeeper(thing: SandboxId, ctx: Ctx<PiRoamPrincipal>): Promise<void> {
		try {
			await reconnectMachine(thing, ctx);
		} catch (error) {
			if (ctx.abortSignal?.aborted !== true)
				reportError(`hatchway-sandboxes: closing ${thing}'s connection`, error, ctx);
		}
	}

	/** The store's row of Sandbox thing `thing`; a thing with no row has no box. */
	async #rowOfThing(thing: SandboxId, ctx: Ctx<PiRoamPrincipal>): Promise<SandboxRow> {
		const row = await this.#deps.store.boxOfThing({ thing }, ctx);
		if (row === null) throw new Error(`hatchway-sandboxes: sandbox ${thing} has no box`);
		return row;
	}

	/** The hub's box `box`, or `undefined` when the hub has no such box. */
	async #boxAtHub(box: string, ctx: Context): Promise<Box | undefined> {
		return this.#deps.hub.get(box, ctx);
	}

	async #remember(box: string, facts: BoxFacts, ctx: Ctx<PiRoamPrincipal>): Promise<void> {
		await this.#deps.store.setFacts({ box, facts }, ctx);
	}

	async #setGone(box: string, previous: BoxFacts | undefined, ctx: Ctx<PiRoamPrincipal>): Promise<void> {
		await this.#deps.store.setFacts({ box, facts: goneFacts(previous) }, ctx);
	}

	/** Revokes one box's tickets and closes its channels. */
	#revokeBox(box: string): void {
		this.#revokeWhere((ticket) => ticket.kind === "sandbox" && ticket.subject === box);
		this.#relay?.value.revokeBox(box);
	}

	/** Revokes every ticket `match` takes, closing its channels and releasing its Work. */
	#revokeWhere(match: (ticket: Ticket) => boolean): void {
		for (const ticket of [...this.#tickets.values()]) {
			if (!match(ticket)) continue;
			this.#tickets.delete(ticket.key);
			this.#stops.get(ticket.key)?.abort();
			this.#stops.delete(ticket.key);
			ticket.work?.release();
		}
	}
}

/** The relay key of a ticket for machine `machine` and `holder`. */
function ticketKey(machine: string, holder: RelayHolder): string {
	return holder.kind === "server" ? `${machine} server` : `${machine} ${holder.session}`;
}
