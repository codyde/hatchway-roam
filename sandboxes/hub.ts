// The Hatchway hub as this plugin uses it. The one module that knows its address, its token and its wire shapes; the
// token never leaves the server facet.

import type { Context } from "@earendil-works/pi-roam/v1";
import type { BoxFacts, Provider } from "./contract.ts";

/** A sandbox as the hub lists it: its id, the name people see, and how it stands. */
export type Box = { readonly id: string; readonly name: string; readonly facts: BoxFacts };

/** One of the account's connected computers, as the hub lists it. */
export type HubMachine = {
	readonly id: string;
	readonly name: string;
	readonly platform: string;
	readonly version: string;
	readonly online: boolean;
};

/** How a workspace stands at the hub: building its first template, ready, rebuilding, failed, or going. */
export type HubWorkspaceState = "provisioning" | "ready" | "refreshing" | "failed" | "deleting";

/** One of the account's Hatchway workspaces, as the hub lists it (`GET /api/workspaces`). */
export type HubWorkspace = {
	readonly id: string;
	readonly name: string;
	readonly description: string;
	/** The primary repository, `owner/name`. */
	readonly repo: string;
	/** Every repository of the workspace, the primary first. */
	readonly repos: readonly string[];
	readonly repoDir: string;
	readonly notesPath: string;
	readonly state: HubWorkspaceState;
	/** Whether a finished template exists to copy sandboxes from (the old one still serves while a rebuild runs). */
	readonly ready: boolean;
	readonly error: string;
	/** The build step under way now (`clone`, `setup`, `agent`, `finish`), or none. */
	readonly step: string;
	/** How many commits the template is behind its branch; `null` when the hub doesn't know. */
	readonly behind: number | null;
	readonly rebuildNeeded: boolean;
	readonly vcpus: number;
	readonly memMib: number;
	readonly diskMib: number;
	/** When the template was built, in Unix seconds; `null` before the first build finished. */
	readonly builtAt: number | null;
	/** The commit the template was built at. */
	readonly commit: string;
	readonly sandboxes: number;
};

/** A sandbox made as a copy of a workspace: its box, its repository folder, and how the fast-forward went. */
export type WorkspaceSandbox = {
	readonly box: Box;
	readonly repoDir: string;
	readonly commit: string | null;
	readonly synced: boolean;
	/** Why the fast-forward to the newest commit didn't happen; `null` when it did. Never an error. */
	readonly syncError: string | null;
};

export type ExecAnswer = { readonly code: number | null; readonly stdout: string; readonly stderr: string };

/** A raw byte stream to a port of a sandbox, through the hub's tunnel. */
export type Tunnel = {
	write(data: Uint8Array): void;
	close(): void;
};
export type TunnelEvents = { data(chunk: Uint8Array): void; end(reason: string): void };

export type Hub = {
	/** The login the token is of; `null` when signed out. */
	account(context: Context): Promise<string | null>;
	create(
		options: { readonly name: string; readonly key: string; readonly provider: Provider },
		context: Context,
	): Promise<Box>;
	/** `undefined`: the hub has no such sandbox. Never wakes it. */
	get(box: string, context: Context): Promise<Box | undefined>;
	nap(box: string, context: Context): Promise<void>;
	wake(box: string, context: Context): Promise<void>;
	/** Deletes it, into the trash where the hub can keep it; nothing happens for one gone. */
	remove(box: string, context: Context): Promise<void>;
	/** Runs a shell command in it as root, waking it. */
	exec(box: string, command: string, stdin: Uint8Array | undefined, context: Context): Promise<ExecAnswer>;
	/** The Railway account linked at the hub, by its name or email; `null` for none or an expired link. */
	railway(context: Context): Promise<string | null>;
	/** The account's connected computers; never the plugin's own sandboxes. */
	machines(context: Context): Promise<readonly HubMachine[]>;
	/** Runs a shell command on connected computer `machine` as its user; at most 600 s. */
	machineExec(
		machine: string,
		command: string,
		stdin: Uint8Array | undefined,
		timeoutMs: number,
		context: Context,
	): Promise<ExecAnswer>;
	/** Opens a tunnel to `port`, waking it; rejects when nothing listens there. */
	tunnel(box: string, port: number, events: TunnelEvents, context: Context): Promise<Tunnel>;
	/** The account's workspaces; none when the hub has workspaces turned off. */
	workspaces(context: Context): Promise<readonly HubWorkspace[]>;
	/** Makes a sandbox as a copy of workspace `workspace`, under `key`; the hub names it `name`. Hatchway only. */
	workspaceSandbox(
		workspace: string,
		options: { readonly name: string; readonly key: string },
		context: Context,
	): Promise<WorkspaceSandbox>;
	/** Asks the hub to rebuild `workspace`'s template; the old template keeps serving until the new one is ready. */
	workspaceRefresh(workspace: string, context: Context): Promise<HubWorkspace>;
};
