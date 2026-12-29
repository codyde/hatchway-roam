// Follows each session that has a sandbox: when the session is archived (or removed) the server closes its channels and
// naps its sandbox. A session archived while the server was down is caught up at the server's start; a restore does
// nothing (the next use wakes it), and the watch goes on for the next archive.

import {
	type Context,
	type Ctx,
	type PiRoamPrincipal,
	reportError,
	type SessionId,
	until,
	withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import { callerKey, SessionAccess, Things } from "@earendil-works/pi-roam/v1/server";
import { pause } from "./pause.ts";

/** What the watchers read and do: the store's sessions, the live context, and closing a session's sandbox. */
export type FollowDeps = {
	/** The service's live context: its abort ends every watch. */
	readonly live: Ctx<PiRoamPrincipal>;
	/** The sessions of the store's sandbox rows. */
	readonly sessions: (ctx: Ctx<PiRoamPrincipal>) => Promise<readonly SessionId[]>;
	/** Session `session` is archived or gone: close its channels and nap its sandbox. */
	readonly onGone: (session: SessionId, ctx: Ctx<PiRoamPrincipal>) => Promise<void>;
};

/** The longest pause between tries while the hub can't be asked. */
const LONGEST_WAIT_MS = 10 * 60 * 1000;

/** One watch per session with a sandbox; a session is watched once however often `watch` is called. */
export class ArchiveWatch {
	readonly #deps: FollowDeps;
	readonly #watches = new Map<SessionId, AbortController>();

	constructor(deps: FollowDeps) {
		this.#deps = deps;
	}

	/** Watches `session` until the plugin ends; already watched is no change. */
	watch(session: SessionId): void {
		if (this.#deps.live.abortSignal?.aborted === true || this.#watches.has(session)) return;
		const stop = new AbortController();
		this.#watches.set(session, stop);
		const live = this.#deps.live.abortSignal;
		const end = () => stop.abort();
		live?.addEventListener("abort", end, { once: true });
		void this.#run(session, stop)
			.catch((error: unknown) => {
				if (!stop.signal.aborted)
					reportError(`hatchway-sandboxes: watching session ${session}`, error, this.#deps.live);
			})
			.finally(() => {
				live?.removeEventListener("abort", end);
				if (this.#watches.get(session) === stop) this.#watches.delete(session);
			});
	}

	/** Starts watching every session the store has a sandbox row for (a server's catch-up at its start). */
	async catchUp(): Promise<void> {
		const sessions = await this.#deps.sessions(this.#deps.live);
		for (const session of sessions) this.watch(session);
	}

	/** Stops watching `session` (removed for good). */
	forget(session: SessionId): void {
		const stop = this.#watches.get(session);
		if (stop === undefined) return;
		this.#watches.delete(session);
		stop.abort();
	}

	/** Stops every watch. */
	stop(): void {
		for (const stop of this.#watches.values()) stop.abort();
		this.#watches.clear();
	}

	async #run(session: SessionId, stop: AbortController): Promise<void> {
		const live = this.#deps.live;
		const scope = withAbortSignal(stop.signal, live);
		const access = await live.get(SessionAccess, { session, callerKey: callerKey({ kind: "server" }) });
		const things = await live.get(Things, {});
		try {
			for (;;) {
				// Reachable until the server is told null: archived, removed, or an answer not yet read.
				await until(access.answer, (answer) => answer === null, scope);
				await until(access.state, (state) => state.kind === "live", scope);
				if (access.answer.value !== null) continue;
				const [line] = await things.archivedOf({ workspaces: [session] }, live);
				if (line === undefined || line.archived) {
					await this.#gone(session, live, scope, stop.signal);
					// Removed for good: nothing restores it, so nothing waits for a restore.
					if (line === undefined) return;
				}
				// Wait until the session is reachable again (restored, or live after all), then watch again.
				await until(access.answer, (answer) => answer !== undefined && answer !== null, scope);
			}
		} finally {
			things.release();
			access.release();
		}
	}

	/** Tells the service the session went, retrying after a failed nap until the watch ends. */
	async #gone(session: SessionId, live: Ctx<PiRoamPrincipal>, scope: Context, signal: AbortSignal): Promise<void> {
		for (let wait = 5000; ; wait = Math.min(wait * 2, LONGEST_WAIT_MS)) {
			if (signal.aborted) return;
			try {
				await this.#deps.onGone(session, live);
				return;
			} catch (error) {
				if (signal.aborted) return;
				reportError(`hatchway-sandboxes: closing session ${session}'s sandbox`, error, live);
				await pause(wait, scope);
			}
		}
	}
}
