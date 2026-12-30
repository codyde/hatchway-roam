// The worker side on a fake hub: a session made on New sandbox, its agent runs a bash command that really runs in the
// fake hub's sandbox, and the session's location afterwards is the Sandbox thing. A second location on New sandbox (a
// subagent's own) reaches the same sandbox, and a sandbox deleted at the hub is refused with its sentence.

import assert from "node:assert/strict";
import { realpathSync } from "node:fs";
import { afterEach, beforeEach, it } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { builtInPlugin, ids, type TestHarness, testHarness } from "@earendil-works/pi-roam/v1/testing";
import { fauxAssistantMessage, fauxText, fauxToolCall, withChordHost } from "@earendil-works/pi-roam/v1/worker";
import { MachineEnvs } from "@earendil-works/pi-roam/v1/worker/environments";
import { NewSandbox } from "../contract.ts";
import { hubClient } from "../hub-client.ts";
import { GONE_MESSAGE } from "../own.ts";
import {
	connectedMachineId,
	eventually,
	newRailwaySandboxId,
	newSandboxId,
	ROOT,
	type Running,
	sandboxRow,
	sessionLocation,
	startRow,
	startServer,
	thingName,
	wakeMachineSync,
} from "./support.ts";

let running: Running;
beforeEach(async () => {
	running = await startServer();
});
afterEach(async () => {
	await running?.close();
});

/** A harness whose session starts on New sandbox. */
async function harnessOnNewSandbox(settings?: "fixture" | "agent thing"): Promise<{
	h: TestHarness;
	newSandbox: Awaited<ReturnType<typeof newSandboxId>>;
}> {
	const newSandbox = await newSandboxId(running.server);
	const h = await testHarness(
		running.server,
		{
			plugins: [ROOT, builtInPlugin("tools"), builtInPlugin("environments")],
			location: { machine: newSandbox, folder: ids.folder("/scratch/agent") },
			...(settings === undefined ? {} : { settings }),
		},
		context,
	);
	return { h, newSandbox };
}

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

it("runs the agent's bash command in the session's sandbox through the fake hub, then its location is the Sandbox thing", async () => {
	const { h } = await harnessOnNewSandbox();
	try {
		const result = await runBash(h, "pwd; echo hatchway-sandbox-ok");
		assert.equal(result.isError, false, result.text);
		assert.match(result.text, /hatchway-sandbox-ok/);
		const row = await sandboxRow(running.server, h.session);
		assert.ok(row !== null && row.thing !== "");
		const location = await sessionLocation(running.server, h.session);
		assert.ok(location !== null);
		assert.equal(location.machine, row.thing);
		assert.match(location.folder, /\/work$/);
		assert.equal(running.fake.counts.creates, 1);
	} finally {
		await h.close(context);
	}
});

it("resolves a second location on New sandbox (a subagent's own) to the same sandbox", async () => {
	const { h, newSandbox } = await harnessOnNewSandbox();
	try {
		await runBash(h, "true");
		const row = await sandboxRow(running.server, h.session);
		assert.ok(row !== null && row.thing !== "");
		const envs = (await h.host.registry(MachineEnvs, context)).value;
		const entry = envs.get(NewSandbox.name);
		assert.ok(entry !== undefined, "the New sandbox environment entry is on the worker");
		const workerContext = withChordHost(h.host, context);
		const env = await entry.env(
			newSandbox,
			h.workspace,
			{ machine: newSandbox, folder: ids.folder("/scratch/somewhere-else") },
			workerContext,
		);
		const output: string[] = [];
		const ran = await env.exec(
			"pwd; echo from-new-sandbox",
			{ onOutput: (text) => output.push(text) },
			workerContext,
		);
		assert.ok(ran.ok && ran.value.exitCode === 0, ran.ok ? "" : ran.error.message);
		const location = await sessionLocation(running.server, h.session);
		assert.ok(location !== null);
		assert.equal(output.join("").trim().split("\n")[0], location.folder);
		assert.match(output.join(""), /from-new-sandbox/);
		assert.equal(running.fake.counts.creates, 1);
	} finally {
		await h.close(context);
	}
});

it("tells the agent its sandbox was deleted at Hatchway, and makes no new one", async () => {
	const { h } = await harnessOnNewSandbox();
	try {
		await runBash(h, "true");
		const row = await sandboxRow(running.server, h.session);
		assert.ok(row !== null);
		await hubClient({ config: running.fake.config }).remove(row.box, context);
		const result = await runBash(h, "echo should-not-run");
		assert.equal(result.isError, true);
		assert.ok(result.text.includes(GONE_MESSAGE), result.text);
		assert.equal(running.fake.counts.creates, 1);
	} finally {
		await h.close(context);
	}
});

it("follows the session's move: later requests use the Sandbox thing", async () => {
	const { h } = await harnessOnNewSandbox("agent thing");
	try {
		const first = await runBash(h, "echo first");
		assert.equal(first.isError, false, first.text);
		const row = await sandboxRow(running.server, h.session);
		assert.ok(row !== null && row.thing !== "");
		const second = await runBash(h, "pwd");
		assert.equal(second.isError, false, second.text);
		const location = await sessionLocation(running.server, h.session);
		assert.ok(location !== null);
		assert.ok(second.text.includes(location.folder), second.text);
		assert.match(h.sections().get("machine") ?? "", new RegExp(`Tools run on ${row.name}, in `));
		assert.equal(running.fake.counts.creates, 1);
	} finally {
		await h.close(context);
	}
});

/** A harness whose session starts on Railway sandbox. */
async function harnessOnNewRailwaySandbox(): Promise<TestHarness> {
	const newRailway = await newRailwaySandboxId(running.server);
	return testHarness(
		running.server,
		{
			plugins: [ROOT, builtInPlugin("tools"), builtInPlugin("environments")],
			location: { machine: newRailway, folder: ids.folder("/scratch/agent") },
		},
		context,
	);
}

it("runs the agent's bash command in a Railway sandbox, asked with provider railway", async () => {
	await running.close();
	running = await startServer({}, (fake) => {
		fake.railway.connected = true;
	});
	const h = await harnessOnNewRailwaySandbox();
	try {
		const result = await runBash(h, "pwd; echo hatchway-railway-ok");
		assert.equal(result.isError, false, result.text);
		assert.match(result.text, /hatchway-railway-ok/);
		const row = await sandboxRow(running.server, h.session);
		assert.ok(row !== null && row.thing !== "");
		assert.equal(running.fake.boxes.get(row.box)?.provider, "railway");
		assert.equal((await startRow(running.server, h.session))?.provider, "railway");
		assert.equal(running.fake.counts.creates, 1);
		const location = await sessionLocation(running.server, h.session);
		assert.ok(location !== null);
		assert.equal(location.machine, row.thing);
		assert.match(location.folder, /\/work$/);
	} finally {
		await h.close(context);
	}
});

it("runs the agent's bash command on a connected computer's fake home, and again after it goes offline and back", async () => {
	const hubMachine = running.fake.addMachine({
		id: "m-1",
		name: "m1-pro",
		platform: "linux",
		version: "1.0.0",
		status: "ready",
	});
	await wakeMachineSync(running.server);
	const machine = await connectedMachineId(running.server, "m-1");
	await eventually(async () => (await thingName(running.server, machine)) !== null);
	const home = realpathSync(hubMachine.home);
	const h = await testHarness(
		running.server,
		{
			plugins: [ROOT, builtInPlugin("tools"), builtInPlugin("environments")],
			location: { machine, folder: ids.folder(home) },
		},
		context,
	);
	try {
		const first = await runBash(h, "pwd; echo hatchway-machine-ok; echo HOME=$HOME");
		assert.equal(first.isError, false, first.text);
		assert.match(first.text, /hatchway-machine-ok/);
		assert.ok(first.text.includes(home), first.text);
		assert.ok(running.fake.counts.machineExecs > 0, "the command went through the hub's machine exec");
		assert.equal(running.fake.counts.creates, 0, "no sandbox is made for a connected computer");
		const location = await sessionLocation(running.server, h.session);
		assert.ok(location !== null);
		assert.equal(location.machine, machine);
		// The computer goes offline: the hub refuses, the agent reads an error.
		hubMachine.status = "offline";
		await wakeMachineSync(running.server);
		const failed = await runBash(h, "echo should-not-run");
		assert.equal(failed.isError, true, failed.text);
		// Back online: the same session works again without a server or worker restart.
		hubMachine.status = "ready";
		await wakeMachineSync(running.server);
		const back = await runBash(h, "echo hatchway-back-ok");
		assert.equal(back.isError, false, back.text);
		assert.match(back.text, /hatchway-back-ok/);
	} finally {
		await h.close(context);
	}
});
