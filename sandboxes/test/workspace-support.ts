// Shared steps for the workspace tests: the workspace thing a hub workspace is in Pi, its facts, a workspace sync pass
// now, and ensuring a session's sandbox from a workspace.

import { BACKGROUND_CONTEXT as context, type KindName, type SessionId, until } from "@earendil-works/pi-roam/v1";
import { OneThing, Things, thingIdFor } from "@earendil-works/pi-roam/v1/server";
import type { TestServer } from "@earendil-works/pi-roam/v1/testing";
import { Workspace, type WorkspaceFacts, type WorkspaceThingId } from "../contract.ts";
import { SandboxService, SandboxStore } from "../own.ts";
import { WorkspaceStore } from "../workspace-store.ts";
import { WorkspaceSync } from "../workspace-sync.ts";

/** The Workspace thing of hub workspace `workspace` in Pi (made or not): its id is derived from the hub's id. */
export async function workspaceThingId(server: TestServer, workspace: string): Promise<WorkspaceThingId> {
	return server.host.root(async (ctx) => {
		const things = await ctx.get(Things, {});
		const pi = await things.pi({}, ctx);
		return thingIdFor(pi, Workspace, workspace);
	}, context);
}

/** Workspace thing `thing`'s stored facts, or none. */
export async function workspaceFacts(server: TestServer, thing: WorkspaceThingId): Promise<WorkspaceFacts | null> {
	return server.host.root(async (ctx) => {
		const store = await ctx.get(WorkspaceStore, {});
		return store.get({ thing }, ctx);
	}, context);
}

/** Runs a workspaces' sync pass now, answering once it ran. */
export async function wakeWorkspaceSync(server: TestServer): Promise<void> {
	await server.host.root(async (ctx) => {
		await (await ctx.get(WorkspaceSync, {})).wake({}, ctx);
	}, context);
}

/** Calls the server's ensure for session `session` from Workspace thing `from` (none: a plain sandbox). */
export async function ensureFrom(
	server: TestServer,
	session: SessionId,
	from?: WorkspaceThingId,
	provider: "hatchway" | "railway" = "hatchway",
) {
	return server.host.root(async (ctx) => {
		const service = await ctx.get(SandboxService, {});
		return service.ensure({ session, provider, ...(from === undefined ? {} : { from }) }, ctx);
	}, context);
}

/** Waits until the workspace thing of hub workspace `id` is made in Pi, answering its id. */
export async function awaitWorkspaceThing(server: TestServer, id: string): Promise<WorkspaceThingId> {
	const thing = await workspaceThingId(server, id);
	await eventually(async () => (await workspaceFacts(server, thing)) !== null);
	return thing;
}

/** A server-side read of the seeded thing of kind `kind` in Pi (`""` until it is made). */
export async function seeded(server: TestServer, kind: KindName): Promise<string> {
	return server.host.root(async (ctx) => {
		const one = await ctx.get(OneThing, { kind });
		return until(one.thing, (value) => value !== "", ctx);
	}, context);
}

/** Session `session`'s start row. */
export async function startRowOf(server: TestServer, session: SessionId) {
	return server.host.root(async (ctx) => {
		const store = await ctx.get(SandboxStore, {});
		return store.startOf({ session }, ctx);
	}, context);
}

async function eventually(done: () => boolean | Promise<boolean>): Promise<void> {
	for (let i = 0; i < 100_000; i++) {
		if (await done()) return;
		await new Promise((resolve) => setImmediate(resolve));
	}
	throw new Error("test: the condition never held");
}
