// Workspaces on a session's worker, on a fake hub: a session started from a workspace gets a sandbox that is a copy of
// its template and runs its agent's commands in the repository folder; the agents read the workspace's notes at
// /root/work/AGENTS.md and the repository's own AGENTS.md through Pi's prompt plugin; a failed fast-forward reaches
// the agents as a note, never an error; and a session started where a project made from the workspace starts it does
// the same.

import assert from "node:assert/strict";
import { realpathSync } from "node:fs";
import { after, it } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import type { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { nearestDefaults } from "@earendil-works/pi-roam/v1/server/sessions";
import {
	builtInPlugin,
	ids,
	owner as machineOwner,
	type TestHarness,
	testHarness,
} from "@earendil-works/pi-roam/v1/testing";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";
import type { WorkspaceThingId } from "../contract.ts";
import type { FakeHub } from "./fake-hub.ts";
import { ROOT, type Running, sandboxRow, sessionLocation, startServer } from "./support.ts";
import { awaitWorkspaceThing, wakeWorkspaceSync } from "./workspace-support.ts";

/** One bash tool turn, answering what the model received back. */
async function runBash(h: TestHarness, command: string) {
	h.respond([
		fauxAssistantMessage([fauxToolCall("bash", { command })], { stopReason: "toolUse" }),
		fauxAssistantMessage([fauxText("Done.")]),
	]);
	const settled = await h.ask("Run the check.", context);
	assert.equal(settled.status, "done");
	const result = h.results().at(-1);
	assert.ok(result !== undefined, "a tool result reached the model");
	return result;
}

/** A harness whose session starts on Workspace thing `machine` at `folder`. */
async function harnessOnWorkspace(machine: WorkspaceThingId, folder: string): Promise<TestHarness> {
	return testHarness(
		server().server,
		{
			plugins: [ROOT, builtInPlugin("tools"), builtInPlugin("environments"), builtInPlugin("prompt")],
			settings: "agent thing",
			location: { machine: machine as unknown as MachineId, folder: ids.folder(folder) },
		},
		context,
	);
}

/** Every prompt section's text, joined (to look for a note or a file the agent was given). */
function promptText(h: TestHarness): string {
	return [...h.sections().values()].join("\n");
}

let running: Running | undefined;
let fake: FakeHub;

after(async () => {
	await running?.close();
});

async function startWith(options: Parameters<FakeHub["addWorkspace"]>[0] = {}): Promise<WorkspaceThingId> {
	await running?.close();
	running = await startServer({}, (hub) => {
		fake = hub;
		hub.addWorkspace(options);
	});
	await wakeWorkspaceSync(server().server);
	return awaitWorkspaceThing(server().server, options.id ?? "ws-1");
}

/** The running server (each case closed the last one with its start). */
function server(): Running {
	if (running === undefined) throw new Error("test: no server started");
	return running;
}

it("runs the agent's command in a copy of the workspace's repository folder, and the agents read both AGENTS.md files", async () => {
	const thing = await startWith({
		id: "ws-1",
		name: "railgate",
		repo: "codyde/railgate",
		commit: "deadbeef",
		notes: "Run pnpm test before you push.",
		agents: "Use pnpm, not npm.",
	});
	const h = await harnessOnWorkspace(thing, "/root/work/railgate");
	try {
		const result = await runBash(h, "pwd; cat AGENTS.md; echo workspace-ok");
		assert.equal(result.isError, false, result.text);
		assert.match(result.text, /workspace-ok/);
		const row = await sandboxRow(server().server, h.session);
		assert.ok(row !== null && row.thing !== "");
		const home = realpathSync(fake.home(row.box) ?? "");
		assert.ok(result.text.includes(`${home}/work/railgate`), result.text);
		assert.match(result.text, /Use pnpm, not npm\./);
		assert.equal(fake.counts.workspaceSandboxes, 1);
		assert.equal(fake.boxes.get(row.box)?.workspace, "ws-1");
		// The session moved onto its own Sandbox thing at the repository folder.
		const location = await sessionLocation(server().server, h.session);
		assert.deepEqual(location, { machine: row.thing, folder: `${home}/work/railgate` });
		// The agents read the workspace's notes at /root/work/AGENTS.md and the repository's own AGENTS.md (Pi's
		// prompt plugin reads every folder from the root down to the working folder on the session's machine).
		const again = await runBash(h, "true");
		assert.equal(again.isError, false, again.text);
		const text = promptText(h);
		assert.match(text, /Run pnpm test before you push\./);
		assert.match(text, /Use pnpm, not npm\./);
		// Later requests use the Sandbox thing on the same box.
		const second = await runBash(h, "pwd");
		assert.equal(second.isError, false, second.text);
		assert.ok(second.text.includes(`${home}/work/railgate`), second.text);
		assert.equal(fake.counts.workspaceSandboxes, 1);
	} finally {
		await h.close(context);
	}
});

it("gives a failed fast-forward to the agents as a note, and the session still works", async () => {
	const thing = await startWith({
		id: "ws-1",
		name: "railgate",
		repo: "codyde/railgate",
		syncError: "the branch has diverged",
	});
	const h = await harnessOnWorkspace(thing, "/root/work/railgate");
	try {
		const result = await runBash(h, "echo still-works");
		assert.equal(result.isError, false, result.text);
		assert.match(result.text, /still-works/);
		const notes = h.sections().get("workspace_instructions") ?? "";
		assert.match(notes, /couldn't be pulled in: the branch has diverged/);
	} finally {
		await h.close(context);
	}
});

it("a session started where a project made from the workspace starts it works in the repository folder", async () => {
	const thing = await startWith({ id: "ws-1", name: "railgate", repo: "codyde/railgate" });
	const owner = await machineOwner(server().server, context);
	const location = await server().server.host.root(async (ctx) => {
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
		return (await nearestDefaults(project, ctx)).location;
	}, context);
	assert.ok(location !== null && location.kind === "folder");
	const h = await testHarness(
		server().server,
		{
			plugins: [ROOT, builtInPlugin("tools"), builtInPlugin("environments"), builtInPlugin("prompt")],
			settings: "agent thing",
			location: location.location,
		},
		context,
	);
	try {
		const result = await runBash(h, "pwd; echo from-project");
		assert.equal(result.isError, false, result.text);
		assert.match(result.text, /from-project/);
		const row = await sandboxRow(server().server, h.session);
		assert.ok(row !== null);
		const home = realpathSync(fake.home(row.box) ?? "");
		assert.ok(result.text.includes(`${home}/work/railgate`), result.text);
		assert.equal(fake.counts.workspaceSandboxes, 1);
	} finally {
		await h.close(context);
	}
});
