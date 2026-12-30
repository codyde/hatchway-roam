// Shared setup for the plugin's own tests: a real Pi server on a fake hub, and sessions started on New sandbox.

import { fileURLToPath } from "node:url";
import {
	BACKGROUND_CONTEXT as context,
	type SessionId,
	until,
	Workspace,
	type WorkspaceId,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import {
	callerKey,
	makeWorkspace,
	OneThing,
	SessionAccess,
	Things,
	thingIdFor,
} from "@earendil-works/pi-roam/v1/server";
import { AgentKind, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	owner as machineOwner,
	type PagePerson,
	TEST_MODEL_PROVIDER,
	type TestServer,
	type TestServerOptions,
	testServer,
} from "@earendil-works/pi-roam/v1/testing";
import {
	ConnectedMachine,
	type ConnectedMachineId,
	NewRailwaySandbox,
	type NewRailwaySandboxId,
	NewSandbox,
	type NewSandboxId,
} from "../contract.ts";
import { MachineStore, MachineSync, SandboxStore } from "../own.ts";
import type { FakeHub } from "./fake-hub.ts";
import { fakeHub } from "./fake-hub.ts";

/** The plugin's folder, for `testServer` and `testHarness`. */
export const ROOT = fileURLToPath(new URL("../", import.meta.url));

/** A fake hub the server's config names, and the server. */
export type Running = {
	readonly fake: FakeHub;
	server: TestServer;
	/** Stops the server and starts a new one on the same data directory (the fake hub stays). */
	restart(): Promise<void>;
	close(): Promise<void>;
};

/** Starts a fake hub and a Pi server whose hub config is the fake's; `setup` sees the fake before the server starts. */
export async function startServer(
	extra: Partial<TestServerOptions> = {},
	setup?: (fake: FakeHub) => void,
): Promise<Running> {
	const fake = await fakeHub();
	fake.execEnv.HATCHWAY_DOOR_BIND = "127.0.0.1";
	setup?.(fake);
	const before = process.env.HATCHWAY_ROAM_CONFIG;
	process.env.HATCHWAY_ROAM_CONFIG = fake.config;
	let server: TestServer;
	try {
		server = await testServer({ plugins: [ROOT, TEST_MODEL_PROVIDER], ...extra }, context);
	} catch (error) {
		if (before === undefined) delete process.env.HATCHWAY_ROAM_CONFIG;
		else process.env.HATCHWAY_ROAM_CONFIG = before;
		await fake.close();
		throw error;
	}
	const running: Running = {
		fake,
		server,
		restart: async () => {
			running.server = await running.server.restart(context);
		},
		close: async () => {
			try {
				await running.server.close(context);
			} finally {
				if (before === undefined) delete process.env.HATCHWAY_ROAM_CONFIG;
				else process.env.HATCHWAY_ROAM_CONFIG = before;
				await fake.close();
			}
		},
	};
	return running;
}

/** The New sandbox thing's id, seeded in Pi. */
export async function newSandboxId(server: TestServer): Promise<NewSandboxId> {
	return server.host.root(async (ctx) => {
		const one = await ctx.get(OneThing, { kind: NewSandbox.name });
		return (await until(one.thing, (value) => value !== "", ctx)) as NewSandboxId;
	}, context);
}

/** The Railway sandbox thing's id, seeded in Pi. */
export async function newRailwaySandboxId(server: TestServer): Promise<NewRailwaySandboxId> {
	return server.host.root(async (ctx) => {
		const one = await ctx.get(OneThing, { kind: NewRailwaySandbox.name });
		return (await until(one.thing, (value) => value !== "", ctx)) as NewRailwaySandboxId;
	}, context);
}

/** Starts a session right below Pi on machine `machine` (a scratch folder there), made by the machine's owner. */
async function sessionOnMachine(
	server: TestServer,
	machine: NewSandboxId | NewRailwaySandboxId,
	options: { readonly name?: string; readonly owner?: PagePerson } = {},
): Promise<{
	readonly owner: PagePerson;
	readonly pi: WorkspaceId;
	readonly workspace: WorkspaceId;
	readonly session: SessionId;
}> {
	const owner = options.owner ?? (await machineOwner(server, context));
	return server.host.root(async (ctx) => {
		const things = await ctx.get(Things, {});
		const pi = await things.pi({}, ctx);
		const { workspace } = await makeWorkspace(
			things,
			SessionWorkspace,
			{
				workspace: pi,
				name: options.name ?? "Sandbox session",
				input: { model: null, location: { kind: "scratch", machine } },
				by: { kind: "person", person: owner.person },
			},
			ctx,
		);
		return { owner, pi, workspace, session: workspace as SessionId };
	}, context);
}

/** Starts a session right below Pi on New sandbox (a scratch folder there), made by the machine's owner. */
export async function sessionOnNewSandbox(
	server: TestServer,
	options: { readonly name?: string; readonly owner?: PagePerson } = {},
): Promise<{
	readonly owner: PagePerson;
	readonly pi: WorkspaceId;
	readonly workspace: WorkspaceId;
	readonly session: SessionId;
	readonly newSandbox: NewSandboxId;
}> {
	const newSandbox = await newSandboxId(server);
	const made = await sessionOnMachine(server, newSandbox, options);
	return { ...made, newSandbox };
}

/** Starts a session right below Pi on Railway sandbox (a scratch folder there), made by the machine's owner. */
export async function sessionOnNewRailwaySandbox(
	server: TestServer,
	options: { readonly name?: string; readonly owner?: PagePerson } = {},
): Promise<{
	readonly owner: PagePerson;
	readonly pi: WorkspaceId;
	readonly workspace: WorkspaceId;
	readonly session: SessionId;
	readonly newRailway: NewRailwaySandboxId;
}> {
	const newRailway = await newRailwaySandboxId(server);
	const made = await sessionOnMachine(server, newRailway, options);
	return { ...made, newRailway };
}

/** Session `session`'s start row in the store. */
export async function startRow(server: TestServer, session: SessionId) {
	return server.host.root(async (ctx) => {
		const store = await ctx.get(SandboxStore, {});
		return store.startOf({ session }, ctx);
	}, context);
}

/** The store's sandbox row for session `session` (its box, Sandbox thing, facts). */
export async function sandboxRow(server: TestServer, session: SessionId) {
	return server.host.root(async (ctx) => {
		const store = await ctx.get(SandboxStore, {});
		return store.boxOfSession({ session }, ctx);
	}, context);
}

/** Archives (`archived: true`) or restores session `session` through its parent, as the server. */
export async function archiveSession(server: TestServer, session: SessionId, archived: boolean): Promise<void> {
	await server.host.root(async (ctx) => {
		const things = await ctx.get(Things, {});
		const pi = await things.pi({}, ctx);
		const parent = await ctx.get(Workspace, { workspace: pi });
		const above = withTicks(parent, "move");
		try {
			if (above === undefined) throw new Error("test: the server has no Move at Pi");
			await above.archiveWorkspace({ workspace: session, archived }, ctx);
		} finally {
			parent.release();
		}
	}, context);
}

/** Removes session `session` for good through its parent, as the server. */
export async function removeSession(server: TestServer, session: SessionId): Promise<void> {
	await server.host.root(async (ctx) => {
		const things = await ctx.get(Things, {});
		const pi = await things.pi({}, ctx);
		const parent = await ctx.get(Workspace, { workspace: pi });
		const above = withTicks(parent, "move");
		try {
			if (above === undefined) throw new Error("test: the server has no Move at Pi");
			await above.removeWorkspace({ workspace: session }, ctx);
		} finally {
			parent.release();
		}
	}, context);
}

/** The session's default location, read on the server. */
export async function sessionLocation(server: TestServer, session: SessionId) {
	return server.host.root(async (ctx) => {
		const access = await ctx.get(SessionAccess, { session, callerKey: callerKey({ kind: "server" }) });
		const answer = await until(access.answer, (value) => value !== undefined && value !== null, ctx);
		if (answer === null) throw new Error("test: the session is not reachable");
		const agent = await ctx.get(AgentKind.contract, { workspace: session, thing: answer.agentThing });
		try {
			return await until(agent.location, (value) => value !== undefined, ctx);
		} finally {
			agent.release();
			access.release();
		}
	}, context);
}

/** Waits (without a deadline) until `done` holds, asking again on each turn. */
export async function eventually(done: () => boolean | Promise<boolean>): Promise<void> {
	for (let i = 0; i < 100_000; i++) {
		if (await done()) return;
		await new Promise((resolve) => setImmediate(resolve));
	}
	throw new Error("test: the condition never held");
}

/** The ConnectedMachine thing of hub computer `machine` in Pi, made or not (keyed by the hub's id). */
export async function connectedMachineId(server: TestServer, machine: string): Promise<ConnectedMachineId> {
	return server.host.root(async (ctx) => {
		const things = await ctx.get(Things, {});
		const pi = await things.pi({}, ctx);
		return thingIdFor(pi, ConnectedMachine, machine);
	}, context);
}

/** ConnectedMachine thing `thing`'s stored facts. */
export async function machineFacts(server: TestServer, thing: ConnectedMachineId) {
	return server.host.root(async (ctx) => {
		const store = await ctx.get(MachineStore, {});
		return store.get({ thing }, ctx);
	}, context);
}

/** Runs a connected computers' sync pass now, answering once it ran. */
export async function wakeMachineSync(server: TestServer): Promise<void> {
	await server.host.root(async (ctx) => {
		await (await ctx.get(MachineSync, {})).wake({}, ctx);
	}, context);
}

/** The name of thing `thing` in Pi, or none. */
export async function thingName(server: TestServer, thing: string): Promise<string | null> {
	return server.host.root(async (ctx) => {
		const things = await ctx.get(Things, {});
		return things.nameOf({ thing: thing as never }, ctx);
	}, context);
}

/** Renames thing `thing` in Pi, as server code. */
export async function renameThing(server: TestServer, thing: string, name: string): Promise<void> {
	await server.host.root(async (ctx) => {
		const things = await ctx.get(Things, {});
		await things.rename({ thing: thing as never, name }, ctx);
	}, context);
}
