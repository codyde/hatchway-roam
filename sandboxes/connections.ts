// A session's worker's sandbox connections (its `MachineEnvs` entries): one pi-env connection per Sandbox thing,
// through the server's relay, for its environments, its programs and the requests sent from it (`pi-env http`,
// `connectionFetch`), kept while the target the server answers stays the same and replaced when it changes (a new
// server life, a ticket issued anew). Closing latches first: a lookup still waiting when the entry's object ends opens
// nothing. A request, like a program, looks up the target first: a new server life or ticket replaces the connection
// before it.

import type { Context, WorkspaceId } from "@earendil-works/pi-roam/v1";
import type { MachineId } from "@earendil-works/pi-roam/v1/environments";
import type {
	Connection,
	ConnectionFetch,
	connectionFetch,
	ExecutionEnv,
	openProcess,
	RemoteExecutionEnv,
	RemoteInfo,
} from "@earendil-works/pi-roam/v1/worker";
import type { MachineProcess, MachineProcessOptions } from "@earendil-works/pi-roam/v1/worker/environments";
import type { HarnessLocation } from "@earendil-works/pi-roam/v1/worker/harness";
import type { Provider, WorkspaceThingId } from "./contract.ts";
import { idleConnection } from "./idle.ts";
import { type EnsureAnswer, filesOf, type RelayTarget } from "./own.ts";
import { relayed } from "./relayed.ts";

/** How a machine's target is found, what `ensure` answers, and the classes connections are made with. */
export type SandboxConnecting = {
	readonly lookup: (machine: MachineId, workspace: WorkspaceId, context: Context) => Promise<RelayTarget>;
	readonly ensure: (provider: Provider, from: WorkspaceThingId | undefined, context: Context) => Promise<EnsureAnswer>;
	readonly Connection: typeof Connection;
	readonly RemoteExecutionEnv: typeof RemoteExecutionEnv;
	readonly openProcess: typeof openProcess;
	readonly connectionFetch: typeof connectionFetch;
};

/** A sandbox's connection on this worker, the target it was made for, and its fetch. */
type Kept = { readonly target: RelayTarget; readonly connection: Connection; readonly http: ConnectionFetch };

/** The worker's machine connections, one per machine, for the entry's object's life. */
export class SandboxConnections {
	readonly #connecting: SandboxConnecting;
	readonly #kept = new Map<MachineId, Kept>();
	#closed = false;

	constructor(connecting: SandboxConnecting) {
		this.#connecting = connecting;
	}

	/**
	 * Session `session`'s one sandbox and folder (`SessionSandbox.ensure`), made at `provider` on first use, a copy of
	 * Workspace thing `from` when given.
	 */
	ensure(provider: Provider, from: WorkspaceThingId | undefined, context: Context): Promise<EnsureAnswer> {
		if (this.#closed) return Promise.reject(new Error("hatchway-sandboxes: the worker's sandbox connections closed"));
		return this.#connecting.ensure(provider, from, context);
	}

	/** The environment at `location` on Sandbox thing `machine`, held in `workspace`, on its current connection. */
	async env(
		machine: MachineId,
		workspace: WorkspaceId,
		location: HarnessLocation,
		context: Context,
	): Promise<ExecutionEnv> {
		const { connection } = await this.#connected(machine, workspace, context);
		return new this.#connecting.RemoteExecutionEnv({ connection, id: filesOf(machine), cwd: location.folder });
	}

	/** A program started at `location` on Sandbox thing `machine`, held in `workspace`, on its current connection. */
	async process(
		machine: MachineId,
		workspace: WorkspaceId,
		location: HarnessLocation,
		options: MachineProcessOptions,
		context: Context,
	): Promise<MachineProcess> {
		const { connection } = await this.#connected(machine, workspace, context);
		return this.#connecting.openProcess(connection, { ...options, cwd: location.folder });
	}

	/** An HTTP request sent from Sandbox thing `machine`, held in `workspace`, over its current connection. */
	async fetch(
		machine: MachineId,
		workspace: WorkspaceId,
		input: string | URL | Request,
		init: RequestInit | undefined,
		context: Context,
	): Promise<Response> {
		const { http } = await this.#connected(machine, workspace, context);
		return http.fetch(input, init);
	}

	/** What Sandbox thing `machine`'s daemon, held in `workspace`, said in its `hello`, on its current connection. */
	async info(machine: MachineId, workspace: WorkspaceId, context: Context): Promise<RemoteInfo> {
		const { connection } = await this.#connected(machine, workspace, context);
		return connection.info(context.abortSignal);
	}

	/** Every connection closed, latched first: an environment on one fails from then on, and none is made after. */
	close(): void {
		this.#closed = true;
		for (const kept of this.#kept.values()) closeKept(kept);
		this.#kept.clear();
	}

	/** Sandbox thing `machine`'s connection for the target the server answers now. */
	async #connected(machine: MachineId, workspace: WorkspaceId, context: Context): Promise<Kept> {
		const target = await this.#connecting.lookup(machine, workspace, context);
		// Closed while the lookup waited: a connection made now would outlive its owner.
		if (this.#closed) throw new Error("hatchway-sandboxes: the worker's sandbox connections closed");
		return this.#connectionFor(machine, target);
	}

	/** Sandbox thing `machine`'s kept connection while made for `target`, else a new one replacing it. */
	#connectionFor(machine: MachineId, target: RelayTarget): Kept {
		const kept = this.#kept.get(machine);
		if (kept !== undefined && kept.target.socket === target.socket && kept.target.ticket === target.ticket)
			return kept;
		if (kept !== undefined) closeKept(kept);
		const connection = idleConnection(this.#connecting.Connection, {
			transport: (token, events) => relayed(target, token, events),
		});
		const next = { target, connection, http: this.#connecting.connectionFetch(connection) };
		this.#kept.set(machine, next);
		return next;
	}
}

/**
 * An environment that fails every call with `error`: what a machine's entry answers when its sandbox can't be reached
 * (a gone box, a signed-out hub), so the agent reads why in the tool's error instead of the harness swallowing a
 * failed environment lookup.
 */
export function failedEnv(error: unknown): ExecutionEnv {
	const message = error instanceof Error ? error.message : String(error);
	const failure = () => ({
		ok: false as const,
		error: Object.assign(new Error(message), { code: "unknown" as const }),
	});
	const base = { id: "hatchway-sandboxes:failed", cwd: "/", why: message };
	return new Proxy(base, {
		get(target, property) {
			if (property in target) return (target as Record<PropertyKey, unknown>)[property];
			if (property === "then") return undefined;
			return async () => failure();
		},
	}) as unknown as ExecutionEnv;
}

/** Closes a kept connection, its fetch's program first. */
function closeKept({ connection, http }: Kept): void {
	http.close();
	void connection.close();
}
