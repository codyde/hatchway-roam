// The previews' server side: the Sandbox kind's port forward carrier (private proxies on 127.0.0.1, public links as
// hub exposures), the requests asking a person to make a preview public, and the archive watch that takes both down.
// The hub's token stays in the hub client: the proxy only ever goes through `hub.tunnel` and the hub's exposure API.

import { randomBytes } from "node:crypto";
import {
	type Admission,
	type AdmitSelf,
	allow,
	bool,
	type Context,
	type Ctx,
	contribute,
	deny,
	type FacetHost,
	type FollowAttachment,
	type FollowObserver,
	int,
	invalid,
	method,
	nul,
	obj,
	opt,
	type PiRoamPrincipal,
	type Reference,
	type RequestId,
	reportError,
	type SessionId,
	str,
	until,
	untilAborted,
	uuidv7,
	type Watchable,
	type WorkspaceId,
	type Writable,
	withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import { Machine, type MachineId } from "@earendil-works/pi-roam/v1/environments";
import {
	Forward,
	ForwardId,
	MachineForwards,
	Opened,
	type Opened as OpenedValue,
} from "@earendil-works/pi-roam/v1/ports";
import {
	callerKey,
	callerOfPrincipal,
	givesTo,
	Http,
	type HttpContribution,
	RequestOutcomeOf,
	raiseAsServer,
	SessionAccess,
	serveRequestTypes,
	Things,
} from "@earendil-works/pi-roam/v1/server";
import {
	type ForwardCarrier,
	ForwardCarriers,
	type ForwardOpen,
	type ForwardPublic,
} from "@earendil-works/pi-roam/v1/server/ports";
import { SessionRemoved } from "@earendil-works/pi-roam/v1/server/sessions";
import { Sandbox, type SandboxId } from "./contract.ts";
import type { Door } from "./door.ts";
import { ArchiveWatch } from "./follow-sessions.ts";
import { type ForwardRow, ForwardStore, serveForwardStore } from "./forward-store.ts";
import type { Exposure, Hub } from "./hub.ts";
import { HubError } from "./hub-client.ts";
import { messages } from "./messages.ts";
import { GONE_MESSAGE, SandboxStore } from "./own.ts";
import { sandboxesPlugin } from "./plugin.ts";
import { type PendingAsk, PreviewAsks } from "./preview-asks.ts";
import { PreviewProxy, type ProxyCarry, TunnelPool } from "./proxy.ts";
import { MakePublicRequest } from "./public-request.ts";

/** Ports the hub never exposes publicly; its own words, as vmcore's `validate_port_visibility` says them. */
const DANGEROUS_PORTS: readonly (readonly [number, string])[] = [
	[22, "SSH"],
	[3389, "RDP"],
	[5900, "VNC"],
	[5901, "VNC"],
	[6080, "noVNC"],
	[9222, "Chrome DevTools"],
	[11435, "LLM gateway"],
	[11436, "MCP server"],
];

/** The hub's refusal of a public exposure of `port`, or `undefined` when the hub allows it. */
function dangerousRefusal(port: number): string | undefined {
	const found = DANGEROUS_PORTS.find(([each]) => each === port);
	if (found === undefined) return undefined;
	return `port ${port} (${found[1]}) can't be exposed public: it gives control of the box; use a private exposure or \`rungate forward ${port} <box>\``;
}

/** The service's own operations, served as a local object so the carrier has one holder for the plugin's life. */
export const PreviewService = sandboxesPlugin.local("previews", {
	version: 1,
	params: {},
	members: {
		read: method(obj({ machine: str() }), MachineForwards),
		open: method(
			obj({
				machine: str(),
				port: int({ min: 1, max: 65535 }),
				name: opt(str()),
				public: opt(bool()),
				opened: Opened,
			}),
			Forward,
		),
		setPublic: method(obj({ machine: str(), forward: ForwardId, public: bool() }), Forward),
		close: method(obj({ machine: str(), forward: str() }), nul()),
	},
});

/** The key a machine's forward proxy and row share: its Sandbox thing id and carrier id. */
function keyOf(machine: string, forward: string): string {
	return `${machine}/${forward}`;
}

/** A forward as the ports contract gives it, with its proxy's address. */
function forwardOf(row: ForwardRow, url: string | null): Forward {
	return {
		forward: row.forward as ForwardId,
		port: row.port,
		name: row.name,
		public: row.public,
		opened: row.opened as OpenedValue | null,
		url: row.archived ? null : url,
		publicUrl: row.public ? row.publicUrl : null,
	};
}

type Op = Extract<Parameters<FollowObserver<unknown>["advance"]>[0], { readonly kind: "value" }>["ops"][number];

/** Keeps unchanged forwards and status as they were, so only what changed is told (`radius/machine-forwards.ts`). */
function keptFrom(before: MachineForwards, now: MachineForwards): MachineForwards {
	const status = sameStatus(before.status, now.status) ? before.status : now.status;
	const byId = new Map(before.forwards.map((forward) => [forward.forward, forward]));
	const forwards = now.forwards.map((forward) => {
		const was = byId.get(forward.forward);
		return was !== undefined && sameForward(was, forward) ? was : forward;
	});
	const unchanged =
		status === before.status &&
		forwards.length === before.forwards.length &&
		forwards.every((forward, at) => forward === before.forwards[at]);
	return unchanged ? before : { status, forwards };
}

/** The ops that turn `before` into `after`: the status set when it changed, and the changed forwards spliced. */
function changesOf(before: MachineForwards, after: MachineForwards): Op[] {
	const ops: Op[] = [];
	if (after.status !== before.status) ops.push(["s", ["status"], after.status]);
	const [was, now] = [before.forwards, after.forwards];
	let start = 0;
	while (start < was.length && start < now.length && was[start] === now[start]) start++;
	let end = 0;
	while (
		end < was.length - start &&
		end < now.length - start &&
		was[was.length - 1 - end] === now[now.length - 1 - end]
	)
		end++;
	if (start + end < Math.max(was.length, now.length))
		ops.push(["p", ["forwards"], start, was.length - start - end, now.slice(start, now.length - end)]);
	return ops;
}

function sameStatus(a: MachineForwards["status"], b: MachineForwards["status"]): boolean {
	if (a.kind !== "unavailable" || b.kind !== "unavailable") return a.kind === b.kind;
	return a.problem.details === b.problem.details && a.problem.message.key === b.problem.message.key;
}

function sameForward(a: Forward, b: Forward): boolean {
	return (
		a.port === b.port &&
		a.name === b.name &&
		a.public === b.public &&
		a.url === b.url &&
		a.publicUrl === b.publicUrl &&
		sameOpener(a.opened, b.opened)
	);
}

function sameOpener(a: Forward["opened"], b: Forward["opened"]): boolean {
	if (a === null || b === null) return a === b;
	if (a.kind === "person") return b.kind === "person" && b.person === a.person;
	return b.kind === "agent" && b.session === a.session && b.conversation === a.conversation;
}

/** The previews' service for one life of the server object. */
class Previews {
	readonly #hub: Hub;
	readonly #door: Door;
	readonly #store: Reference<typeof ForwardStore>;
	readonly #sandboxes: Reference<typeof SandboxStore>;
	readonly #things: Reference<typeof Things>;
	readonly #pool: TunnelPool;
	readonly #live = Promise.withResolvers<Ctx<PiRoamPrincipal>>();
	readonly #proxies = new Map<string, PreviewProxy>();
	readonly #watches = new Map<string, { value: MachineForwards; observers: Set<FollowObserver<unknown>> }>();
	readonly #locks = new Map<string, Promise<unknown>>();
	#watch: ArchiveWatch | undefined;
	#liveCtx: Ctx<PiRoamPrincipal> | undefined;
	#csp: Writable<HttpContribution> | undefined;
	// `TunnelPool` is imported lazily through the proxy module's class to keep the constructor tidy.
	constructor(deps: {
		hub: Hub;
		door: Door;
		store: Reference<typeof ForwardStore>;
		sandboxes: Reference<typeof SandboxStore>;
		things: Reference<typeof Things>;
		pool: TunnelPool;
	}) {
		this.#hub = deps.hub;
		this.#door = deps.door;
		this.#store = deps.store;
		this.#sandboxes = deps.sandboxes;
		this.#things = deps.things;
		this.#pool = deps.pool;
	}

	/** Runs `job` after any earlier job of `key`, one at a time. */
	async #locked<T>(key: string, job: () => Promise<T>): Promise<T> {
		const before = this.#locks.get(key) ?? Promise.resolve();
		let release!: () => void;
		const mine = new Promise<void>((resolve) => {
			release = resolve;
		});
		const tail = before.then(() => mine);
		this.#locks.set(key, tail);
		await before.catch(() => {});
		try {
			return await job();
		} finally {
			release();
			if (this.#locks.get(key) === tail) this.#locks.delete(key);
		}
	}

	/** The live context with `context`'s abort signal, for store and hub calls from a carrier method. */
	async #scope(context: Context): Promise<Ctx<PiRoamPrincipal>> {
		const live = await this.#live.promise;
		const signal = context.abortSignal ?? new AbortController().signal;
		return withAbortSignal(signal, live) as Ctx<PiRoamPrincipal>;
	}

	/** Lets the Pi's page frame only this plugin's running preview proxies. */
	setCsp(csp: Writable<HttpContribution>): void {
		this.#csp = csp;
		this.#updateCsp();
	}

	#updateCsp(): void {
		if (this.#csp === undefined) return;
		const sources = [...this.#proxies.values()]
			.filter((proxy) => proxy.port > 0)
			.map((proxy) => `http://127.0.0.1:${proxy.port}`);
		this.#csp.set({ csp: { "frame-src": sources } });
	}

	wentLive(ctx: Ctx<PiRoamPrincipal>): void {
		this.#liveCtx = ctx;
		this.#live.resolve(ctx);
		ctx.abortSignal?.addEventListener(
			"abort",
			() => {
				for (const proxy of this.#proxies.values()) void proxy.stop().catch(() => {});
				this.#proxies.clear();
				this.#updateCsp();
				this.#pool.closeAll();
				this.#watch?.stop();
			},
			{ once: true },
		);
		const watch = new ArchiveWatch({
			live: ctx,
			sessions: async (at) => {
				const rows = await this.#allRows(at);
				return [...new Set(rows.map((row) => row.session))];
			},
			onGone: (session, at) => this.#sessionGone(session, at),
		});
		this.#watch = watch;
		void watch.catchUp().catch((error: unknown) => {
			if (ctx.abortSignal?.aborted !== true)
				reportError("hatchway-sandboxes: catching up previews' archives", error, ctx);
		});
	}

	async #allRows(ctx: Ctx<PiRoamPrincipal>): Promise<ForwardRow[]> {
		const rows: ForwardRow[] = [];
		let after: string | undefined;
		for (;;) {
			const page = await this.#store.rows.all.page({}, 100, ctx, after === undefined ? {} : { after });
			rows.push(...page.items);
			if (page.next === undefined) return rows;
			after = page.next;
		}
	}

	/** Whether the hub is signed in and can be asked, for the ports' status. */
	async #status(ctx: Ctx<PiRoamPrincipal>): Promise<MachineForwards["status"]> {
		try {
			const account = await this.#hub.account(ctx);
			if (account === null) {
				return {
					kind: "unavailable",
					problem: { message: messages.message("signedOut"), details: "signed out" },
				};
			}
			return { kind: "ready" };
		} catch (error) {
			const details = error instanceof Error ? error.message : String(error);
			return { kind: "unavailable", problem: { message: messages.message("previewHubFailed"), details } };
		}
	}

	/** Refuses a carrier call while the hub can't be asked or is signed out, in the problem's words. */
	async #ready(ctx: Ctx<PiRoamPrincipal>): Promise<void> {
		const status = await this.#status(ctx);
		if (status.kind === "unavailable") {
			throw invalid("args", `hatchway-sandboxes: ${status.problem.details}`, { message: status.problem.message });
		}
	}

	async #sandboxRow(machine: string, ctx: Ctx<PiRoamPrincipal>) {
		const row = await this.#sandboxes.boxOfThing({ thing: machine as SandboxId }, ctx);
		if (row === null) {
			throw invalid("args", `hatchway-sandboxes: ${machine} is no sandbox`, {
				message: messages.message("previewNoSandbox"),
			});
		}
		return row;
	}

	/** The error a hub refusal becomes: its words in the problem, for a person to read. */
	#hubError(error: unknown): Error {
		if (error instanceof HubError) {
			const message =
				error.kind === "signed-out"
					? messages.message("signedOut")
					: messages.message("previewRefused", error.message);
			return invalid("args", `hatchway-sandboxes: ${error.message}`, { message });
		}
		const text = error instanceof Error ? error.message : String(error);
		return invalid("args", `hatchway-sandboxes: ${text}`);
	}

	/** The forward's proxy, started if it isn't listening yet; the row comes back with its port. */
	async #ensureProxy(row: ForwardRow, ctx: Ctx<PiRoamPrincipal>): Promise<ForwardRow> {
		if (row.archived) return row;
		const key = keyOf(row.machine, row.forward);
		const existing = this.#proxies.get(key);
		if (existing !== undefined) {
			if (row.proxyPort === existing.port) return row;
			const updated = { ...row, proxyPort: existing.port };
			await this.#store.put(updated, ctx);
			return updated;
		}
		const carry: ProxyCarry = {
			port: row.port,
			open: (events, signal) => this.#door.openPort(row.box, row.port, events, withAbortSignal(signal, ctx)),
			why: async () => {
				try {
					const found = await this.#hub.get(row.box, ctx);
					if (found === undefined || found.facts.state === "gone") return "gone";
					if (!found.facts.online) return "offline";
					return "nothing";
				} catch (error) {
					if (error instanceof HubError && error.kind === "signed-out") return "signed-out";
					if (error instanceof HubError && error.kind === "not-found") return "gone";
					return "offline";
				}
			},
		};
		const proxy = new PreviewProxy(carry, this.#pool, key);
		const port = await proxy.start();
		this.#proxies.set(key, proxy);
		this.#updateCsp();
		if (row.proxyPort === port) return row;
		const updated = { ...row, proxyPort: port };
		await this.#store.put(updated, ctx);
		return updated;
	}

	async #valueOf(machine: string, ctx: Ctx<PiRoamPrincipal>): Promise<MachineForwards> {
		const status = await this.#status(ctx);
		const rows = [...(await this.#store.ofMachine({ machine }, ctx))].sort((a, b) =>
			a.port !== b.port ? a.port - b.port : a.forward < b.forward ? -1 : a.forward > b.forward ? 1 : 0,
		);
		const forwards: Forward[] = [];
		for (const row of rows) {
			let current = row;
			if (!row.archived) {
				try {
					current = await this.#ensureProxy(row, ctx);
				} catch (error) {
					if (ctx.abortSignal?.aborted !== true) {
						reportError(`hatchway-sandboxes: starting the proxy of port ${row.port}`, error, ctx);
					}
				}
			}
			const proxy = this.#proxies.get(keyOf(current.machine, current.forward));
			const url = proxy?.url ?? (current.proxyPort > 0 ? `http://127.0.0.1:${current.proxyPort}/` : null);
			forwards.push(forwardOf(current, url));
		}
		return { status, forwards };
	}

	async #publish(machine: string, ctx: Ctx<PiRoamPrincipal>): Promise<void> {
		const entry = this.#watches.get(machine);
		if (entry === undefined) return;
		const after = keptFrom(entry.value, await this.#valueOf(machine, ctx));
		if (after === entry.value) return;
		const before = entry.value;
		entry.value = after;
		const call = { kind: "value" as const, value: after, ops: changesOf(before, after), retired: false };
		for (const observer of entry.observers) {
			try {
				observer.advance(call, ctx);
			} catch {
				// One follower's failure must not stop the others.
			}
		}
	}

	async read(machine: string, context: Context): Promise<MachineForwards> {
		const ctx = await this.#scope(context);
		const value = await this.#valueOf(machine, ctx);
		await this.#publish(machine, ctx);
		return value;
	}

	async follow(
		machine: string,
		observer: FollowObserver<unknown>,
		context: Context,
	): Promise<FollowAttachment<MachineForwards>> {
		const ctx = await this.#scope(context);
		let entry = this.#watches.get(machine);
		if (entry === undefined) {
			const value = await this.#valueOf(machine, ctx);
			entry = { value, observers: new Set() };
			this.#watches.set(machine, entry);
		}
		const kept = entry;
		kept.observers.add(observer);
		return {
			value: kept.value,
			detach: () => {
				kept.observers.delete(observer);
				if (kept.observers.size === 0 && this.#watches.get(machine) === kept) this.#watches.delete(machine);
			},
		};
	}

	/** A name for the exposure, from the session's name and the port. */
	async #baseLabel(session: SessionId, port: number, ctx: Ctx<PiRoamPrincipal>): Promise<string> {
		let name = "";
		try {
			const answer = await this.#things.answerOf(
				{ workspace: session, thing: session, callerKey: callerKey({ kind: "server" }) },
				ctx,
			);
			name = answer?.name ?? "";
		} catch {
			name = "";
		}
		return exposureLabel(name, String(port));
	}

	/**
	 * Creates a public hub exposure named `base` and random characters: whoever has the link opens the page, so nobody
	 * should come upon it by guessing. The name is drawn again when taken.
	 */
	async #createExposure(box: string, port: number, base: string, ctx: Ctx<PiRoamPrincipal>): Promise<Exposure> {
		try {
			await this.#door.sharePort(box, port, true, ctx);
		} catch (error) {
			throw this.#hubError(error);
		}
		for (let attempt = 0; ; attempt += 1) {
			const name = withSuffix(base, randomBytes(4).toString("hex"));
			try {
				return await this.#hub.createExposure({ box, port, name, visibility: "public", key: uuidv7() }, ctx);
			} catch (error) {
				const taken =
					error instanceof HubError &&
					error.kind === "refused" &&
					/(already in use|is reserved)/.test(error.message);
				if (!taken || attempt >= 5) throw this.#hubError(error);
			}
		}
	}

	/** Ends `row`'s share in a sandbox that is up; one that isn't is left asleep: without an exposure nothing reaches it. */
	async #unshare(row: Pick<ForwardRow, "box" | "port">, ctx: Ctx<PiRoamPrincipal>): Promise<void> {
		try {
			const found = await this.#hub.get(row.box, ctx);
			if (found?.facts.state === "running") await this.#door.sharePort(row.box, row.port, false, ctx);
		} catch {}
	}

	/** Deletes the hub exposure; one already gone is fine. */
	async #takeDown(exposure: string, ctx: Ctx<PiRoamPrincipal>, row: Pick<ForwardRow, "box" | "port">): Promise<void> {
		await this.#unshare(row, ctx);
		try {
			await this.#hub.removeExposure(exposure, ctx);
		} catch (error) {
			if (error instanceof HubError && error.kind === "not-found") return;
			throw this.#hubError(error);
		}
	}

	/** Asks the session's people to make `row` public: raises the request and records it on the row. */
	async #askPublic(row: ForwardRow, ctx: Ctx<PiRoamPrincipal>): Promise<ForwardRow> {
		if (row.request !== "") return row;
		try {
			const receipt = await raiseAsServer(
				this.#things,
				MakePublicRequest,
				{
					workspace: row.session,
					input: { machine: row.machine, port: row.port, name: row.name },
					why: `Port ${row.port} is a preview in this session.`,
					by: { kind: "agent", session: row.session },
					key: `public:${row.machine}:${row.port}:${uuidv7()}`,
				},
				ctx,
			);
			const updated = { ...row, request: receipt.request };
			await this.#store.put(updated, ctx);
			if (receipt.status === "open") this.#followAsk(row.machine, row.forward, receipt.request);
			else if (typeof receipt.status === "object" && receipt.status.kind === "resolved") {
				await this.#onAskSettled(row.machine, row.forward, receipt.request, "resolved", ctx);
			}
			return updated;
		} catch (error) {
			if (ctx.abortSignal?.aborted !== true) {
				reportError(`hatchway-sandboxes: asking to make port ${row.port} public`, error, ctx);
			}
			return row;
		}
	}

	/** Follows the request's outcome from the server; a yes makes the preview public. */
	#followAsk(machine: string, forward: string, request: string): void {
		void (async () => {
			const live = await this.#live.promise;
			const held = await live.get(RequestOutcomeOf, { request: request as RequestId });
			try {
				const settled = await until(held.outcome, (now) => now.kind !== "open", live);
				if (settled.kind === "resolved") {
					await this.#onAskSettled(machine, forward, request, "resolved", live);
				} else {
					await this.#onAskSettled(machine, forward, request, "closed", live);
				}
			} catch {
				// The plugin ended, or the request went.
			} finally {
				held.release();
			}
		})().catch((error: unknown) => {
			if (this.#liveCtx?.abortSignal?.aborted !== true) {
				reportError(`hatchway-sandboxes: following the public request of port ${forward}`, error, this.#liveCtx);
			}
		});
	}

	/** The ask settled: clears it from the row, and on a yes makes the preview public while it still exists. */
	async #onAskSettled(
		machine: string,
		forward: string,
		request: string,
		result: "resolved" | "closed",
		ctx: Ctx<PiRoamPrincipal>,
	): Promise<void> {
		await this.#locked(keyOf(machine, forward), async () => {
			const row = await this.#store.get({ machine, forward }, ctx);
			if (row === null || row.request !== request) return;
			let updated: ForwardRow = { ...row, request: "" };
			if (result === "resolved" && !row.archived && !row.public && row.exposure === "") {
				try {
					const exposure = await this.#createExposure(
						row.box,
						row.port,
						await this.#baseLabel(row.session, row.port, ctx),
						ctx,
					);
					updated = {
						...updated,
						public: true,
						exposure: exposure.id,
						publicUrl: exposure.url ?? `https://${exposure.hostname}/`,
					};
				} catch (error) {
					if (ctx.abortSignal?.aborted !== true) {
						reportError(`hatchway-sandboxes: making port ${row.port} public`, error, ctx);
					}
				}
			}
			await this.#store.put(updated, ctx);
			await this.#publish(machine, ctx);
		});
	}

	async open(machine: string, request: ForwardOpen, context: Context): Promise<Forward> {
		const ctx = await this.#scope(context);
		const forward = `p${request.port}`;
		return this.#locked(keyOf(machine, forward), async () => {
			const sandbox = await this.#sandboxRow(machine, ctx);
			if (sandbox.facts.state === "gone") {
				throw invalid("args", `hatchway-sandboxes: ${GONE_MESSAGE}`);
			}
			const existing = await this.#store.get({ machine, forward }, ctx);
			const wantsPublic = request.public ?? existing?.public ?? false;
			if (wantsPublic) {
				const refused = dangerousRefusal(request.port);
				if (refused !== undefined) {
					throw invalid("args", `hatchway-sandboxes: ${refused}`, {
						message: messages.message("previewRefused", refused),
					});
				}
				await this.#ready(ctx);
			}
			const name = request.name !== undefined ? request.name : (existing?.name ?? "");
			let isPublic = existing?.public ?? false;
			let exposureId = existing?.exposure ?? "";
			let publicUrl = existing?.publicUrl ?? null;
			let made: Exposure | undefined;
			if (wantsPublic && request.opened.kind === "person" && !isPublic) {
				made = await this.#createExposure(
					sandbox.box,
					request.port,
					await this.#baseLabel(sandbox.session, request.port, ctx),
					ctx,
				);
				isPublic = true;
				exposureId = made.id;
				publicUrl = made.url ?? `https://${made.hostname}/`;
			} else if (!wantsPublic && isPublic) {
				if (exposureId !== "") await this.#takeDown(exposureId, ctx, { box: sandbox.box, port: request.port });
				isPublic = false;
				exposureId = "";
				publicUrl = null;
			}
			let row: ForwardRow = {
				machine,
				box: sandbox.box,
				forward,
				session: sandbox.session,
				port: request.port,
				name,
				public: isPublic,
				publicUrl,
				exposure: exposureId,
				proxyPort: existing?.proxyPort ?? 0,
				opened: request.opened,
				request: existing?.request ?? "",
				archived: false,
			};
			try {
				await this.#store.put(row, ctx);
				this.#watch?.watch(row.session);
				row = await this.#ensureProxy(row, ctx);
			} catch (error) {
				if (made !== undefined) await this.#takeDown(made.id, ctx, row).catch(() => {});
				throw error;
			}
			if (wantsPublic && request.opened.kind === "agent" && !row.public) {
				row = await this.#askPublic(row, ctx);
			}
			await this.#publish(machine, ctx);
			return forwardOf(row, this.#proxies.get(keyOf(machine, forward))?.url ?? null);
		});
	}

	async setPublic(machine: string, request: ForwardPublic, context: Context): Promise<Forward> {
		const ctx = await this.#scope(context);
		return this.#locked(keyOf(machine, request.forward), async () => {
			const row = await this.#store.get({ machine, forward: request.forward }, ctx);
			if (row === null) {
				throw invalid("args", `hatchway-sandboxes: no forward ${request.forward} on ${machine}`, {
					message: messages.message("previewNoForward"),
				});
			}
			if (request.public) {
				const refused = dangerousRefusal(row.port);
				if (refused !== undefined) {
					throw invalid("args", `hatchway-sandboxes: ${refused}`, {
						message: messages.message("previewRefused", refused),
					});
				}
				await this.#ready(ctx);
				if (!row.public) {
					if (row.archived) {
						throw invalid("args", "hatchway-sandboxes: this session is archived", {
							message: messages.message("previewArchived"),
						});
					}
					const exposure = await this.#createExposure(
						row.box,
						row.port,
						await this.#baseLabel(row.session, row.port, ctx),
						ctx,
					);
					const updated: ForwardRow = {
						...row,
						public: true,
						exposure: exposure.id,
						publicUrl: exposure.url ?? `https://${exposure.hostname}/`,
						request: "",
					};
					await this.#store.put(updated, ctx);
					await this.#publish(machine, ctx);
					return forwardOf(updated, this.#proxies.get(keyOf(machine, updated.forward))?.url ?? null);
				}
			} else if (row.public || row.exposure !== "") {
				if (row.exposure !== "") await this.#takeDown(row.exposure, ctx, row);
				const updated: ForwardRow = { ...row, public: false, publicUrl: null, exposure: "", request: "" };
				await this.#store.put(updated, ctx);
				await this.#publish(machine, ctx);
				return forwardOf(updated, this.#proxies.get(keyOf(machine, updated.forward))?.url ?? null);
			}
			const proxy = this.#proxies.get(keyOf(machine, row.forward));
			return forwardOf(row, proxy?.url ?? (row.proxyPort > 0 ? `http://127.0.0.1:${row.proxyPort}/` : null));
		});
	}

	async close(machine: string, forward: string, context: Context): Promise<null> {
		const ctx = await this.#scope(context);
		await this.#locked(keyOf(machine, forward), async () => {
			const row = await this.#store.get({ machine, forward }, ctx);
			if (row === null) return;
			const key = keyOf(machine, forward);
			const proxy = this.#proxies.get(key);
			if (proxy !== undefined) {
				this.#proxies.delete(key);
				this.#updateCsp();
				await proxy.stop();
			} else {
				this.#pool.closeKey(key);
			}
			// The private proxy is gone; a hub that refuses to take the public link down says so.
			if (row.exposure !== "") await this.#takeDown(row.exposure, ctx, row);
			await this.#store.remove({ machine, forward }, ctx);
			await this.#publish(machine, ctx);
		});
		return null;
	}

	/** A session went away: stop its proxies, take its public links down, and keep its rows for a restore. */
	async #sessionGone(session: SessionId, ctx: Ctx<PiRoamPrincipal>): Promise<void> {
		const rows = await this.#store.ofSession({ session }, ctx);
		if (rows.length === 0) return;
		const machines = new Set<string>();
		for (const row of rows) {
			const key = keyOf(row.machine, row.forward);
			const proxy = this.#proxies.get(key);
			if (proxy !== undefined) {
				this.#proxies.delete(key);
				this.#updateCsp();
				await proxy.stop().catch(() => {});
			} else {
				this.#pool.closeKey(key);
			}
			if (row.exposure !== "") {
				try {
					await this.#takeDown(row.exposure, ctx, row);
				} catch (error) {
					if (ctx.abortSignal?.aborted !== true) {
						reportError(`hatchway-sandboxes: taking down the public link of port ${row.port}`, error, ctx);
					}
				}
			}
			const archived: ForwardRow = {
				...row,
				public: false,
				publicUrl: null,
				exposure: "",
				proxyPort: 0,
				request: "",
				archived: true,
			};
			await this.#store.put(archived, ctx);
			machines.add(row.machine);
		}
		for (const machine of machines) await this.#publish(machine, ctx);
		// Removed for good: forget the rows. Archived: wait for the session to come back.
		try {
			const things = await ctx.get(Things, {});
			let line: { readonly archived: boolean } | undefined;
			try {
				[line] = await things.archivedOf({ workspaces: [session] }, ctx);
			} finally {
				things.release();
			}
			if (line === undefined) {
				await this.#store.removeSession({ session }, ctx);
				this.#watch?.forget(session);
				return;
			}
		} catch (error) {
			if (ctx.abortSignal?.aborted !== true) {
				reportError(`hatchway-sandboxes: reading whether session ${session} was removed`, error, ctx);
			}
			return;
		}
		void this.#waitRestore(session, ctx).catch((error: unknown) => {
			if (ctx.abortSignal?.aborted !== true)
				reportError(`hatchway-sandboxes: waiting for session ${session} to be restored`, error, ctx);
		});
	}

	/** Waits for an archived session to be restored, then starts its private previews again (never the public ones). */
	async #waitRestore(session: SessionId, ctx: Ctx<PiRoamPrincipal>): Promise<void> {
		const access = await ctx.get(SessionAccess, { session, callerKey: callerKey({ kind: "server" }) });
		try {
			await until(access.answer, (answer) => answer !== undefined && answer !== null, ctx);
			const rows = await this.#store.ofSession({ session }, ctx);
			for (const row of rows) {
				if (!row.archived) continue;
				let restored: ForwardRow = { ...row, archived: false };
				try {
					restored = await this.#ensureProxy(restored, ctx);
				} catch (error) {
					reportError(`hatchway-sandboxes: starting the proxy of port ${row.port} after a restore`, error, ctx);
				}
				await this.#store.put(restored, ctx);
				await this.#publish(row.machine, ctx);
			}
		} finally {
			access.release();
		}
	}

	/** Session `session` was removed for good: take down what it had and forget its rows. */
	async forgetSession(session: SessionId, ctx: Ctx<PiRoamPrincipal>): Promise<void> {
		const rows = await this.#store.ofSession({ session }, ctx);
		if (rows.length === 0) return;
		for (const row of rows) {
			const key = keyOf(row.machine, row.forward);
			const proxy = this.#proxies.get(key);
			if (proxy !== undefined) {
				this.#proxies.delete(key);
				this.#updateCsp();
				await proxy.stop().catch(() => {});
			} else {
				this.#pool.closeKey(key);
			}
			if (row.exposure !== "") {
				try {
					await this.#takeDown(row.exposure, ctx, row);
				} catch (error) {
					if (ctx.abortSignal?.aborted !== true) {
						reportError(`hatchway-sandboxes: taking down the public link of port ${row.port}`, error, ctx);
					}
				}
			}
		}
		const machines = new Set(rows.map((row) => row.machine));
		await this.#store.removeSession({ session }, ctx);
		this.#watch?.forget(session);
		for (const machine of machines) await this.#publish(machine, ctx);
	}
}

/** The label from `name` and `suffix`: lowercase letters, digits and `-`, at most 63 characters, never reserved. */
export function exposureLabel(name: string, suffix: string): string {
	const slug = name
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "");
	const tail = `-${suffix}`;
	const room = 63 - tail.length;
	const head = (slug === "" ? "preview" : slug).slice(0, Math.max(1, room)).replace(/-+$/g, "");
	return `${head === "" ? "preview" : head}${tail}`;
}

/** `base` with `-suffix` added, cut to 63 characters at most. */
function withSuffix(base: string, suffix: string): string {
	const tail = `-${suffix}`;
	const room = 63 - tail.length;
	return `${base.slice(0, Math.max(1, room)).replace(/-+$/g, "")}${tail}`;
}

/** The holder every carrier method reaches the service through (set once the service object goes live). */
class Carried {
	#service: Previews | undefined;

	set(service: Previews): void {
		this.#service = service;
	}

	get(): Previews {
		if (this.#service === undefined) throw new Error("hatchway-sandboxes: the previews' service isn't live");
		return this.#service;
	}
}

/** Serves the previews' store, service, carrier, requests and remotes on `host`. */
export function servePreviews(
	host: FacetHost<PiRoamPrincipal>,
	deps: { readonly hub: Hub; readonly door: Door },
): void {
	serveForwardStore(host);
	contribute(host, sandboxesPlugin.id("public-request"), (self) => {
		serveRequestTypes(self, [MakePublicRequest]);
	});
	const carried = new Carried();
	const pool = new TunnelPool();
	host.serve(PreviewService, (_params, self) => {
		const store = self.get(ForwardStore, {});
		const sandboxes = self.get(SandboxStore, {});
		const things = self.get(Things, {});
		const service = new Previews({ hub: deps.hub, door: deps.door, store, sandboxes, things, pool });
		const csp = self.writable<HttpContribution>({ csp: { "frame-src": [] } });
		self.contribute(Http, csp);
		service.setCsp(csp);
		carried.set(service);
		self.onLive(async (ctx) => {
			service.wentLive(ctx);
			await untilAborted(ctx);
		});
		const impl = {
			read: async ({ machine }: { machine: string }, ctx: Ctx<PiRoamPrincipal>) => service.read(machine, ctx),
			open: async (
				{
					machine,
					port,
					name,
					public: isPublic,
					opened,
				}: { machine: string; port: number; name?: string; public?: boolean; opened: Opened },
				ctx: Ctx<PiRoamPrincipal>,
			) =>
				service.open(
					machine,
					{
						port,
						...(name === undefined ? {} : { name }),
						...(isPublic === undefined ? {} : { public: isPublic }),
						opened,
					},
					ctx,
				),
			setPublic: async (
				{ machine, forward, public: isPublic }: { machine: string; forward: ForwardId; public: boolean },
				ctx: Ctx<PiRoamPrincipal>,
			) => service.setPublic(machine, { forward, public: isPublic }, ctx),
			close: async ({ machine, forward }: { machine: string; forward: string }, ctx: Ctx<PiRoamPrincipal>) =>
				service.close(machine, forward, ctx),
		};
		return impl;
	});
	contribute(host, sandboxesPlugin.id("previews-held"), (object) => {
		void object.get(PreviewService, {});
	});
	contribute(host, sandboxesPlugin.id("forward-carrier"), (object) => {
		const carrier: ForwardCarrier = {
			kind: Sandbox.name,
			follow: (machine, observer, context) =>
				carried.get().follow(machine, observer, context) as Promise<FollowAttachment<MachineForwards>>,
			read: (machine, context) => carried.get().read(machine, context),
			open: (machine, request: ForwardOpen, context) => carried.get().open(machine, request, context),
			setPublic: (machine, request: ForwardPublic, context) => carried.get().setPublic(machine, request, context),
			close: async (machine, forward, context) => {
				await carried.get().close(machine, forward, context);
			},
		};
		object.contribute(ForwardCarriers, [carrier]);
	});
	host.serve(
		PreviewAsks,
		({ machine }, _principal, _admitted, self) => {
			const store = self.get(ForwardStore, {});
			const rows = self.liveQuery(store.rows.ofMachine, { machine }, { first: 100 });
			const asks = self.derive([rows], ([{ rows: list }]): PendingAsk[] =>
				list
					.filter((row) => row.request !== "" && !row.archived)
					.map((row) => ({
						forward: row.forward,
						request: row.request,
					})),
			);
			return { asks };
		},
		{ admit: admitPreview },
	);
	contribute(host, sandboxesPlugin.id("previews-removed"), (self) => {
		self.contribute(SessionRemoved, async (session, ctx) => {
			await carried.get().forgetSession(session, ctx);
		});
	});
}

/** The denial of a caller who may not see a machine's previews. */
const NOT_ALLOWED: Admission<never> = deny(
	"hatchway-sandboxes: no previews to see here",
	messages.message("previewNotAllowed"),
);

/** `PreviewAsks`'s admission: read on the port forwards thing where the caller is, and the machine seen there. */
function admitPreview(
	{
		workspace,
		forwards,
		machine,
	}: { readonly workspace: WorkspaceId; readonly forwards: string; readonly machine: MachineId },
	principal: PiRoamPrincipal,
	self: AdmitSelf,
): Watchable<Admission<Record<string, never>>> {
	const answers = givesTo(self, workspace, callerOfPrincipal(principal));
	let last: Admission<Record<string, never>> | undefined;
	return self.derive([answers], ([given]) => {
		const reads = Object.hasOwn(given, forwards) && given[forwards]!.ticks.includes("read");
		const seen = Object.hasOwn(given, machine) ? given[machine]! : undefined;
		if (!reads || seen === undefined || seen.implements !== Machine.name) return NOT_ALLOWED;
		if (last === undefined || last.kind !== "allow") last = allow({});
		return last;
	});
}
