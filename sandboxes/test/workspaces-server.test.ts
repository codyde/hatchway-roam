// Workspaces on the server: the sync makes, follows, renames (unless renamed in Pi) and deletes Workspace things in
// Global, and a failing pass changes nothing; a session started from a workspace gets a copy of its template at the
// hub, working in its repository folder, resumable under the same key, with a failed fast-forward as a note and never
// an error; a project made through Project's own make starts its sessions there.

import assert from "node:assert/strict";
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { afterEach, it } from "node:test";
import { BACKGROUND_CONTEXT as context, type SessionId } from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import type { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { nearestDefaults } from "@earendil-works/pi-roam/v1/server/sessions";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { owner as machineOwner, thingsStore } from "@earendil-works/pi-roam/v1/testing";
import { SandboxStore } from "../own.ts";
import type { FakeWorkspace } from "./fake-hub.ts";
import { eventually, removeSession, renameThing, sessionLocation, startServer, thingName } from "./support.ts";
import { awaitWorkspaceThing, ensureFrom, wakeWorkspaceSync, workspaceFacts } from "./workspace-support.ts";

let running: Awaited<ReturnType<typeof startServer>>;
afterEach(async () => {
	await running?.close();
});

/** Starts a server whose hub has the given workspaces, and runs a sync pass. */
async function withWorkspaces(
	workspaces: Parameters<Awaited<ReturnType<typeof startServer>>["fake"]["addWorkspace"]>[0][],
): Promise<void> {
	running = await startServer({}, (fake) => {
		for (const options of workspaces) fake.addWorkspace(options);
	});
	await wakeWorkspaceSync(running.server);
}

it("syncs workspaces into Pi: makes them, follows renames and facts, keeps a person's rename, and deletes what the hub dropped", async () => {
	await withWorkspaces([{ id: "ws-1", name: "railgate", repo: "codyde/railgate", behind: 2, rebuildNeeded: true }]);
	const thing = await awaitWorkspaceThing(running.server, "ws-1");
	assert.equal(await thingName(running.server, thing), "railgate");
	const facts = await workspaceFacts(running.server, thing);
	assert.ok(facts !== null);
	assert.equal(facts.workspace, "ws-1");
	assert.equal(facts.repo, "codyde/railgate");
	assert.deepEqual(facts.repos, ["codyde/railgate"]);
	assert.equal(facts.repoDir, "/root/work/railgate");
	assert.equal(facts.notesPath, "/root/work/AGENTS.md");
	assert.equal(facts.phase, "ready");
	assert.equal(facts.ready, true);
	assert.equal(facts.behind, 2);
	assert.equal(facts.rebuildNeeded, true);
	assert.equal(facts.builtAt, 1_700_000_000);
	assert.equal(facts.commit, "abc1234");
	assert.equal(facts.vcpus, 4);
	assert.equal(facts.memMib, 8192);

	// The hub renames it and its commits fall behind: the thing follows.
	const hub = running.fake.workspaces.get("ws-1") as FakeWorkspace;
	hub.name = "rails";
	hub.behind = 7;
	hub.rebuildNeeded = false;
	await wakeWorkspaceSync(running.server);
	assert.equal(await thingName(running.server, thing), "rails");
	await eventually(async () => (await workspaceFacts(running.server, thing))?.behind === 7);
	assert.equal((await workspaceFacts(running.server, thing))?.rebuildNeeded, false);

	// A person renames it in Pi: a later hub name doesn't overwrite it.
	await renameThing(running.server, thing, "My rails");
	hub.name = "railgate-2";
	await wakeWorkspaceSync(running.server);
	assert.equal(await thingName(running.server, thing), "My rails");
	// Even a later hub name keeps the person's name.
	hub.name = "railgate-3";
	await wakeWorkspaceSync(running.server);
	assert.equal(await thingName(running.server, thing), "My rails");

	// A building or failed workspace is kept with its state and why.
	running.fake.addWorkspace({ id: "ws-2", name: "fresh", repo: "codyde/fresh", state: "provisioning", builtAt: null });
	await wakeWorkspaceSync(running.server);
	const fresh = await awaitWorkspaceThing(running.server, "ws-2");
	const freshFacts = await workspaceFacts(running.server, fresh);
	assert.equal(freshFacts?.phase, "provisioning");
	assert.equal(freshFacts?.ready, false);
	assert.equal(freshFacts?.step, "clone");

	// Removed at the hub: the thing goes.
	(running.fake.workspaces as Map<string, FakeWorkspace>).delete("ws-2");
	await wakeWorkspaceSync(running.server);
	assert.equal(await thingName(running.server, fresh), null);
	assert.equal(await workspaceFacts(running.server, fresh), null);
});

it("a failing pass changes nothing: signed out, the hub refusing, or a workspace deleted in Pi stays deleted", async () => {
	await withWorkspaces([{ id: "ws-1", name: "railgate" }]);
	const thing = await awaitWorkspaceThing(running.server, "ws-1");
	const before = await workspaceFacts(running.server, thing);

	// The hub can't be asked (its workspaces turned off): the things and their facts stay as they were.
	running.fake.faults.workspacesDisabled = true;
	await wakeWorkspaceSync(running.server);
	assert.deepEqual(await workspaceFacts(running.server, thing), before);
	assert.equal(await thingName(running.server, thing), "railgate");

	// Signed out: nothing changes either.
	running.fake.faults.workspacesDisabled = false;
	const saved = running.fake.config;
	const login = readFileSync(saved, "utf8");
	writeFileSync(saved, JSON.stringify({}), { mode: 0o600 });
	await wakeWorkspaceSync(running.server);
	assert.deepEqual(await workspaceFacts(running.server, thing), before);
	assert.equal(await thingName(running.server, thing), "railgate");

	// A second workspace added and deleted in Pi by a person is never brought back.
	writeFileSync(saved, login, { mode: 0o600 });
	running.fake.addWorkspace({ id: "ws-2", name: "gone" });
	await wakeWorkspaceSync(running.server);
	const gone = await awaitWorkspaceThing(running.server, "ws-2");
	await deleteThing(running.server, gone);
	await wakeWorkspaceSync(running.server);
	assert.equal(await thingName(running.server, gone), null);
	await wakeWorkspaceSync(running.server);
	assert.equal(await thingName(running.server, gone), null);
});

/** Deletes thing `thing` in Pi, as a person with Move at its place does. */
async function deleteThing(server: Awaited<ReturnType<typeof startServer>>["server"], thing: string): Promise<void> {
	await server.host.root(async (ctx) => {
		const things = await ctx.get(Things, {});
		await things.remove({ thing: thing as never }, ctx);
	}, context);
}

it("a project made from a workspace starts its session from the workspace, in the repository folder", async () => {
	await withWorkspaces([
		{ id: "ws-1", name: "railgate", repo: "codyde/railgate", commit: "deadbeef", notes: "Run pnpm test." },
	]);
	const thing = await awaitWorkspaceThing(running.server, "ws-1");
	const owner = await machineOwner(running.server, context);
	// The project, made through Project's own make as the person, with the workspace as its machine and its repo folder.
	const { project, location } = await running.server.host.root(async (ctx) => {
		const things = await ctx.get(Things, {});
		const pi = await things.pi({}, ctx);
		const { workspace: project } = await makeWorkspace(
			things,
			Project,
			{
				workspace: pi,
				name: "railgate",
				input: { machine: thing as unknown as MachineId, folder: "/root/work/railgate" },
				by: { kind: "person", person: owner.person },
			},
			ctx,
		);
		const defaults = await nearestDefaults(project, ctx);
		return { project, location: defaults.location };
	}, context);
	assert.deepEqual(location, {
		kind: "folder",
		location: { machine: thing as unknown as MachineId, folder: "/root/work/railgate" },
	});

	// A session made in the project starts at the project's defaults: the workspace, at its repository folder.
	const session = await running.server.host.root(async (ctx) => {
		const things = await ctx.get(Things, {});
		const { workspace: session } = await makeWorkspace(
			things,
			SessionWorkspace,
			{
				workspace: project,
				name: "Add a flag",
				input: { model: null, location },
				by: { kind: "person", person: owner.person },
			},
			ctx,
		);
		return session as SessionId;
	}, context);
	assert.deepEqual(await sessionLocation(running.server, session), {
		machine: thing as unknown as MachineId,
		folder: "/root/work/railgate",
	});

	const made = await ensureFrom(running.server, session, thing);
	assert.equal(running.fake.counts.workspaceSandboxes, 1);
	assert.equal(running.fake.boxes.size, 1);
	const box = [...running.fake.boxes.values()][0];
	assert.equal(box?.provider, "hatchway");
	assert.equal(box?.workspace, "ws-1");
	const home = realpathSync(running.fake.home(box?.id ?? "") ?? "");
	assert.equal(made.folder, `${home}/work/railgate`);
	const start = await startRow(running.server, session);
	assert.ok(start !== null);
	assert.equal(start.workspace, "ws-1");
	assert.equal(start.repoDir, "/root/work/railgate");
	assert.equal(start.commit, "deadbeef");
	assert.equal(start.syncError, "");
	assert.equal(start.box, box?.id ?? "");
	assert.equal(start.moved, true);
	// The session moved onto its own Sandbox thing, at the repository folder.
	assert.deepEqual(await sessionLocation(running.server, session), {
		machine: made.sandbox,
		folder: `${home}/work/railgate`,
	});

	// A second use (and a second location on the workspace) answers the same sandbox; no second box.
	const again = await ensureFrom(running.server, session, thing);
	assert.deepEqual(again, made);
	assert.equal(running.fake.counts.workspaceSandboxes, 1);
});

/** Session `session`'s start row. */
async function startRow(server: Awaited<ReturnType<typeof startServer>>["server"], session: SessionId) {
	return server.host.root(async (ctx) => (await ctx.get(SandboxStore, {})).startOf({ session }, ctx), context);
}

it("resumes a workspace start under the same key after a restart, and waits out pending and dropped answers", async () => {
	await withWorkspaces([{ id: "ws-1", name: "railgate" }]);
	const thing = await awaitWorkspaceThing(running.server, "ws-1");
	const owner = await machineOwner(running.server, context);
	const makeSession = async (name: string): Promise<SessionId> =>
		running.server.host.root(async (ctx) => {
			const things = await ctx.get(Things, {});
			const pi = await things.pi({}, ctx);
			const { workspace } = await makeWorkspace(
				things,
				SessionWorkspace,
				{
					workspace: pi,
					name,
					input: { model: null, location: { kind: "scratch", machine: thing as unknown as MachineId } },
					by: { kind: "person", person: owner.person },
				},
				ctx,
			);
			return workspace as SessionId;
		}, context);

	// A pending answer: the hub is still making the box, then answers once.
	const first = await makeSession("Pending");
	running.fake.faults.createPending = 2;
	const made = await ensureFrom(running.server, first, thing);
	assert.equal(running.fake.counts.workspaceSandboxes, 1);
	assert.ok(made.sandbox !== undefined);

	// A restart while the hub is making the box: the stored key asks again and puts the one box on the session.
	const second = await makeSession("Restarted");
	running.fake.faults.createPending = 0;
	running.fake.faults.createDelayMs = 400;
	const before = running.fake.counts.requests;
	const pending = ensureFrom(running.server, second, thing).catch((error: unknown) => error);
	await eventually(() => running.fake.counts.requests > before);
	await running.restart();
	await pending;
	running.fake.faults.createDelayMs = 0;
	const answer = await ensureFrom(running.server, second, thing);
	assert.equal(running.fake.counts.workspaceSandboxes, 2, "one box per session, none made twice");
	const row = await startRow(running.server, second);
	assert.equal(row?.thing, answer.sandbox);
	assert.equal(row?.workspace, "ws-1");
	assert.match(row?.repoDir ?? "", /^\/root\/work\/railgate$/);

	// A dropped answer is recovered with the same key.
	const third = await makeSession("Dropped");
	running.fake.faults.createDrops = 1;
	await ensureFrom(running.server, third, thing);
	assert.equal(running.fake.counts.workspaceSandboxes, 3);
	const boxes = [...running.fake.boxes.values()].filter((box) => box.workspace === "ws-1");
	assert.equal(boxes.length, 3);
});

it("keeps no failed start: a workspace not ready is refused with the hub's words and the next use makes it once ready", async () => {
	await withWorkspaces([{ id: "ws-1", name: "fresh", repo: "codyde/fresh", state: "provisioning", builtAt: null }]);
	const thing = await awaitWorkspaceThing(running.server, "ws-1");
	const owner = await machineOwner(running.server, context);
	const session = await running.server.host.root(async (ctx) => {
		const things = await ctx.get(Things, {});
		const pi = await things.pi({}, ctx);
		const { workspace } = await makeWorkspace(
			things,
			SessionWorkspace,
			{
				workspace: pi,
				name: "Early",
				input: { model: null, location: { kind: "scratch", machine: thing as unknown as MachineId } },
				by: { kind: "person", person: owner.person },
			},
			ctx,
		);
		return workspace as SessionId;
	}, context);
	await assert.rejects(ensureFrom(running.server, session, thing), (error: Error) =>
		/no finished template yet/.test(error.message),
	);
	assert.equal(running.fake.counts.workspaceSandboxes, 0);
	assert.equal(running.fake.boxes.size, 0);
	const failed = await startRow(running.server, session);
	assert.ok(failed !== null);
	assert.equal(failed.box, "");
	assert.equal(failed.workspace, "ws-1");
	// The build finishes: the next use makes the box under the same key and name.
	const ws = running.fake.workspaces.get("ws-1") as FakeWorkspace;
	ws.state = "ready";
	ws.builtAt = 1_700_000_000;
	await wakeWorkspaceSync(running.server);
	await ensureFrom(running.server, session, thing);
	const done = await startRow(running.server, session);
	assert.equal(done?.key, failed.key);
	assert.equal(done?.name, failed.name);
	assert.equal(running.fake.counts.workspaceSandboxes, 1);
});

it("a failed fast-forward is a note the session's agents read, never an error", async () => {
	await withWorkspaces([{ id: "ws-1", name: "railgate", syncError: "the branch has diverged" }]);
	const thing = await awaitWorkspaceThing(running.server, "ws-1");
	const owner = await machineOwner(running.server, context);
	const session = await running.server.host.root(async (ctx) => {
		const things = await ctx.get(Things, {});
		const pi = await things.pi({}, ctx);
		const { workspace } = await makeWorkspace(
			things,
			SessionWorkspace,
			{
				workspace: pi,
				name: "Diverged",
				input: { model: null, location: { kind: "scratch", machine: thing as unknown as MachineId } },
				by: { kind: "person", person: owner.person },
			},
			ctx,
		);
		return workspace as SessionId;
	}, context);
	const made = await ensureFrom(running.server, session, thing);
	assert.ok(made.sandbox !== undefined, "the start succeeded");
	const start = await startRow(running.server, session);
	assert.equal(start?.syncError, "the branch has diverged");
	// The note is an instructions thing in the session, made once (a retry keeps one).
	await ensureFrom(running.server, session, thing);
	const store = await thingsStore(running.server.host, context);
	const places = await store.placesIn(session, context);
	const notes = places.filter((row) => row.kind === "pi.prompt.instructions");
	assert.equal(notes.length, 1, "one note in the session");
});

it("a session with no workspace is unchanged, and a workspace start keeps working after the session is removed", async () => {
	await withWorkspaces([{ id: "ws-1", name: "railgate" }]);
	const thing = await awaitWorkspaceThing(running.server, "ws-1");
	const owner = await machineOwner(running.server, context);
	const session = await running.server.host.root(async (ctx) => {
		const things = await ctx.get(Things, {});
		const pi = await things.pi({}, ctx);
		const { workspace } = await makeWorkspace(
			things,
			SessionWorkspace,
			{
				workspace: pi,
				name: "Removed",
				input: { model: null, location: { kind: "scratch", machine: thing as unknown as MachineId } },
				by: { kind: "person", person: owner.person },
			},
			ctx,
		);
		return workspace as SessionId;
	}, context);
	// A plain ensure on the same session keeps the stored workspace start (one box).
	const made = await ensureFrom(running.server, session, thing);
	await ensureFrom(running.server, session);
	assert.equal(running.fake.counts.workspaceSandboxes, 1);
	const row = await startRow(running.server, session);
	const box = running.fake.boxes.get(row?.box ?? "");
	await removeSession(running.server, session);
	await eventually(() => box?.state === "suspended");
	await eventually(async () => (await startRow(running.server, session)) === null);
	const rowAfter = await running.server.host.root(async (ctx) => {
		const store = await ctx.get(SandboxStore, {});
		return store.boxOfSession({ session }, ctx);
	}, context);
	assert.equal(rowAfter, null);
	void made;
});
