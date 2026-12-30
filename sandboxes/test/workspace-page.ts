// The page tests' steps for workspaces (run in the test process, beside the page's own server): adding and changing a
// workspace at the fake hub and syncing it, a project made from it through Project's own make as the person, a
// session's defaults and location there, and ensuring a session's sandbox from the workspace.

import { BACKGROUND_CONTEXT as context, type SessionId, until, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import type { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { SessionAccess, Things, thingIdFor } from "@earendil-works/pi-roam/v1/server";
import { nearestDefaults } from "@earendil-works/pi-roam/v1/server/sessions";
import { AgentKind, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { caseServer, thingsStore } from "@earendil-works/pi-roam/v1/testing";
import { Workspace, type WorkspaceFacts, type WorkspaceThingId } from "../contract.ts";
import { SandboxService, SandboxStore } from "../own.ts";
import { WorkspaceStore } from "../workspace-store.ts";
import { WorkspaceSync } from "../workspace-sync.ts";
import type { FakeWorkspaceOptions } from "./fake-hub.ts";
import { pageHub } from "./page-server.ts";

/** The workspace thing id of hub workspace `id` in Pi (made or not). */
export async function workspaceThing(id: string): Promise<WorkspaceThingId> {
	return caseServer().host.root(async (ctx) => {
		const things = await ctx.get(Things, {});
		const pi = await things.pi({}, ctx);
		return thingIdFor(pi, Workspace, id);
	}, context);
}

/** Pi's id (Global). */
export async function piId(): Promise<WorkspaceId> {
	return caseServer().host.root(async (ctx) => (await ctx.get(Things, {})).pi({}, ctx), context);
}

/** Workspace thing `thing`'s stored facts, or none. */
export async function workspaceFacts(thing: WorkspaceThingId): Promise<WorkspaceFacts | null> {
	return caseServer().host.root(async (ctx) => (await ctx.get(WorkspaceStore, {})).get({ thing }, ctx), context);
}

/** Runs a workspaces' sync pass now. */
export async function wakeWorkspaceSync(): Promise<void> {
	await caseServer().host.root(async (ctx) => {
		await (await ctx.get(WorkspaceSync, {})).wake({}, ctx);
	}, context);
}

/** Adds a workspace at the fake hub, runs a sync pass and answers its thing in Pi, facts in. */
export async function addWorkspace(options: FakeWorkspaceOptions): Promise<WorkspaceThingId> {
	const workspace = pageHub().addWorkspace(options);
	await wakeWorkspaceSync();
	const thing = await workspaceThing(workspace.id);
	for (let i = 0; i < 100_000; i++) {
		if ((await workspaceFacts(thing)) !== null) return thing;
		await new Promise((resolve) => setImmediate(resolve));
	}
	throw new Error(`addWorkspace: ${workspace.id} never reached Pi`);
}

/** Changes a workspace at the fake hub, runs a sync pass and waits until its facts in Pi show `done`. */
export async function changeWorkspace(
	id: string,
	patch: Partial<{
		name: string;
		state: "provisioning" | "ready" | "refreshing" | "error" | "deleting";
		error: string | null;
		step: string | null;
		behind: number | null;
		rebuildNeeded: boolean;
		builtAt: number | null;
	}>,
	done: (facts: WorkspaceFacts) => boolean = () => true,
): Promise<void> {
	const workspace = pageHub().workspaces.get(id);
	if (workspace === undefined) throw new Error(`changeWorkspace: no workspace ${id}`);
	Object.assign(workspace, patch);
	await wakeWorkspaceSync();
	const thing = await workspaceThing(id);
	for (let i = 0; i < 100_000; i++) {
		const facts = await workspaceFacts(thing);
		if (facts !== null && done(facts)) return;
		await new Promise((resolve) => setImmediate(resolve));
	}
	throw new Error(`changeWorkspace: ${id}'s facts never showed the change`);
}

/** Makes project `name` from workspace thing `thing` through Project's own make as the owner, answering its id. */
export async function makeProject(name: string, thing: WorkspaceThingId): Promise<WorkspaceId> {
	const store = await thingsStore(caseServer().host, context);
	const person = await caseServer().host.root(async (ctx) => (await ctx.get(Things, {})).owner({}, ctx), context);
	const facts = await workspaceFacts(thing);
	if (facts === null) throw new Error("makeProject: no workspace facts");
	return await store.makeWorkspace(
		{
			kind: Project.name,
			workspace: await piId(),
			name,
			input: { machine: thing as unknown as MachineId, folder: facts.repoDir },
			by: { kind: "person", person },
		},
		context,
	);
}

/** Project `name`'s workspace id in Pi. */
export async function projectId(name: string): Promise<WorkspaceId | undefined> {
	const store = await thingsStore(caseServer().host, context);
	const children = await store.children(await piId(), context);
	const found = children.find((row) => row.kind === Project.name && row.name === name);
	return found?.workspace;
}

/** Project `project`'s Session defaults location, as its sessions start. */
export async function projectLocation(project: WorkspaceId) {
	let location: unknown;
	await caseServer().host.root(async (ctx) => {
		location = (await nearestDefaults(project, ctx)).location;
	}, context);
	return location as {
		readonly kind: "folder";
		readonly location: { readonly machine: MachineId; readonly folder: string };
	};
}

/** Makes session `name` in project `project`, starting where its Session defaults say, answering its id. */
export async function sessionInProject(project: WorkspaceId, name: string): Promise<SessionId> {
	const store = await thingsStore(caseServer().host, context);
	const person = await caseServer().host.root(async (ctx) => (await ctx.get(Things, {})).owner({}, ctx), context);
	const location = await projectLocation(project);
	const workspace = await store.makeWorkspace(
		{
			kind: SessionWorkspace.name,
			workspace: project,
			name,
			input: { model: null, location },
			by: { kind: "person", person },
		},
		context,
	);
	return workspace as SessionId;
}

/** Session `session`'s default location, read on the server. */
export async function sessionLocation(session: SessionId) {
	return caseServer().host.root(async (ctx) => {
		const access = await ctx.get(SessionAccess, { session, callerKey: { kind: "server" } as never });
		const answer = await until(access.answer, (value) => value !== undefined && value !== null, ctx);
		if (answer === null) throw new Error("sessionLocation: the session is not reachable");
		const agent = await ctx.get(AgentKind.contract, { workspace: session, thing: answer.agentThing });
		try {
			return await until(agent.location, (value) => value !== undefined, ctx);
		} finally {
			agent.release();
			access.release();
		}
	}, context);
}

/** Calls the server's ensure for session `session` from workspace thing `thing`, answering the sandbox and folder. */
export async function ensureFrom(session: SessionId, thing: WorkspaceThingId) {
	return caseServer().host.root(async (ctx) => {
		const service = await ctx.get(SandboxService, {});
		return service.ensure({ session, provider: "hatchway", from: thing }, ctx);
	}, context);
}

/** Session `session`'s sandbox row (box id, Sandbox thing, facts), or none. */
export async function sandboxRow(session: SessionId) {
	return caseServer().host.root(
		async (ctx) => (await ctx.get(SandboxStore, {})).boxOfSession({ session }, ctx),
		context,
	);
}

/** The fake hub's box id of workspace `workspace`'d sandbox, if any (its counter of workspace sandboxes). */
export async function workspaceSandboxes(): Promise<number> {
	return pageHub().counts.workspaceSandboxes;
}

/** A workspace at the fake hub as it stands now: its state, why it failed and whether a template is ready. */
export async function hubWorkspace(
	id: string,
): Promise<{ state: string; error: string | null; ready: boolean } | null> {
	const workspace = pageHub().workspaces.get(id);
	if (workspace === undefined) return null;
	return { state: workspace.state, error: workspace.error, ready: workspace.builtAt !== null };
}
