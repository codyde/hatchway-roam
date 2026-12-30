// A real agent run through testHarness using Pi Roam's own port forward tools on a Sandbox: open gives a private
// address that reaches a real loopback app through the hub's tunnel, list shows it and close closes it; open with
// public: true opens private and asks the session's people, and after a person's yes list shows the public link.

import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, it } from "node:test";
import type { JsonObject } from "@earendil-works/pi-roam/v1";
import { BACKGROUND_CONTEXT as context, Request } from "@earendil-works/pi-roam/v1";
import { builtInPlugin, ids, type PagePerson, type TestHarness, testHarness } from "@earendil-works/pi-roam/v1/testing";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";
import { ForwardStore } from "../forward-store.ts";
import { newSandboxId, ROOT, type Running, sessionOnNewSandbox, startServer } from "./support.ts";

let running: Running;
beforeEach(async () => {
	running = await startServer();
});
afterEach(async () => {
	await running?.close();
});

/** A harness whose session starts on New sandbox, with Pi Roam's port forward tools, and the session's owner. */
async function harnessOnNewSandbox(): Promise<{ h: TestHarness; owner: PagePerson }> {
	const { owner } = await sessionOnNewSandbox(running.server);
	const newSandbox = await newSandboxId(running.server);
	const h = await testHarness(
		running.server,
		{
			plugins: [ROOT, builtInPlugin("tools"), builtInPlugin("ports"), builtInPlugin("environments")],
			location: { machine: newSandbox, folder: ids.folder("/scratch/agent") },
			settings: "agent thing",
		},
		context,
	);
	return { h, owner };
}

/** One model turn calling `tool` with `args`, answering the tool's text. */
async function callTool(h: TestHarness, tool: string, args: JsonObject): Promise<{ isError: boolean; text: string }> {
	h.respond([
		fauxAssistantMessage([fauxToolCall(tool, args)], { stopReason: "toolUse" }),
		fauxAssistantMessage([fauxText("Done.")]),
	]);
	const settled = await h.ask("Go on.", context);
	assert.equal(settled.status, "done");
	const result = h.results().at(-1);
	assert.ok(result !== undefined, "a tool result reached the model");
	return result;
}

/** One model turn running a code mode script over the port forward tools, answering what it returned. */
async function script(h: TestHarness, code: string): Promise<{ isError: boolean; text: string }> {
	return callTool(h, "codemode", { code });
}

/** A real loopback app, as a dev server inside the sandbox would be. */
async function startApp(): Promise<{ port: number; close(): Promise<void> }> {
	const server = createServer((_req, res) => res.end("dev server ok"));
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
	const port = (server.address() as AddressInfo).port;
	return {
		port,
		close: async () => {
			server.closeAllConnections();
			await new Promise<void>((resolve) => server.close(() => resolve()));
		},
	};
}

/** The stored row of port `port` in session `session`. */
async function rowOfPort(session: string, port: number) {
	return running.server.host.root(async (ctx) => {
		const store = await ctx.get(ForwardStore, {});
		const rows = await store.ofSession({ session: session as never }, ctx);
		return rows.find((each) => each.port === port) ?? null;
	}, context);
}

/** Answers request `request` as `owner` through the Request contract. */
async function answerAsOwner(owner: PagePerson, request: string): Promise<void> {
	const client = await running.server.client(owner, context);
	const held = await client.get(Request, { request: request as never }, context);
	try {
		const view = await held.read!({}, context);
		assert.equal(
			view.description,
			`Make port ${view.input && typeof view.input === "object" && "port" in view.input ? view.input.port : 0} public? Anyone with the link can open it.`,
		);
		await held.answer!({ answer: {} }, context);
	} finally {
		held.release();
	}
}

async function eventually(done: () => boolean | Promise<boolean>): Promise<void> {
	for (let i = 0; i < 4_000; i += 1) {
		if (await done()) return;
		await new Promise((resolve) => setTimeout(resolve, 5));
	}
	assert.ok(await done(), "the condition held");
}

it("the agent forwards a port with the port forward tools, reaches the app and closes it", async () => {
	const app = await startApp();
	const { h } = await harnessOnNewSandbox();
	try {
		// The first command ensures the session's sandbox and moves it there.
		const ensured = await callTool(h, "bash", { command: "true" });
		assert.equal(ensured.isError, false, ensured.text);

		const opened = await script(
			h,
			`return await tools.pi__ports__forwards__open({ port: ${app.port}, name: "Shop" });`,
		);
		assert.equal(opened.isError, false, opened.text);
		const forward = JSON.parse(opened.text.slice(opened.text.indexOf("{"))) as {
			port: number;
			url: string;
			public: boolean;
			publicUrl: string | null;
		};
		assert.equal(forward.port, app.port);
		assert.equal(forward.public, false);
		assert.equal(forward.publicUrl, null);
		const url = forward.url;
		const answer = await fetch(url);
		assert.equal(answer.status, 200);
		assert.equal(await answer.text(), "dev server ok");

		const listed = await script(h, "return await tools.pi__ports__forwards__list({});");
		assert.equal(listed.isError, false, listed.text);
		const list = JSON.parse(listed.text.slice(listed.text.indexOf("{"))) as {
			status: { kind: string };
			forwards: {
				port: number;
				name: string;
				url: string;
				public: boolean;
				publicUrl: string | null;
				opened: { kind: string };
			}[];
		};
		assert.equal(list.status.kind, "ready");
		assert.deepEqual(
			list.forwards.map((each) => [each.port, each.name, each.url, each.public, each.publicUrl, each.opened.kind]),
			[[app.port, "Shop", url, false, null, "agent"]],
		);

		const closed = await script(h, `return await tools.pi__ports__forwards__close({ port: ${app.port} });`);
		assert.equal(closed.isError, false, closed.text);
		const shut = JSON.parse(closed.text.slice(closed.text.indexOf("{"))) as { closed: { port: number } | null };
		assert.equal(shut.closed?.port, app.port);
		await assert.rejects(fetch(url));
	} finally {
		await h.close(context);
		await app.close();
	}
});

it("public: true opens private, asks the session's people, and a person's yes makes the public link appear", async () => {
	const app = await startApp();
	const { h, owner } = await harnessOnNewSandbox();
	try {
		await callTool(h, "bash", { command: "true" });
		const opened = await script(
			h,
			`return await tools.pi__ports__forwards__open({ port: ${app.port}, public: true });`,
		);
		assert.equal(opened.isError, false, opened.text);
		const forward = JSON.parse(opened.text.slice(opened.text.indexOf("{"))) as {
			public: boolean;
			publicUrl: string | null;
		};
		assert.equal(forward.public, false, "the agent's public ask opens private first");
		assert.equal(forward.publicUrl, null);
		const row = await rowOfPort(h.session, app.port);
		assert.ok(row !== null && row.request !== "", "a request was raised for the session's people");
		assert.equal(row.public, false);
		assert.equal(running.fake.exposures.size, 0);

		await answerAsOwner(owner, row.request);
		await eventually(() => running.fake.exposures.size === 1);
		await eventually(async () => (await rowOfPort(h.session, app.port))?.public === true);
		const listed = await script(h, "return await tools.pi__ports__forwards__list({});");
		assert.equal(listed.isError, false, listed.text);
		const list = JSON.parse(listed.text.slice(listed.text.indexOf("{"))) as {
			forwards: { port: number; public: boolean; publicUrl: string | null }[];
		};
		const nowPublic = list.forwards.find((each) => each.port === app.port);
		assert.equal(nowPublic?.public, true);
		assert.match(nowPublic?.publicUrl ?? "", /^https:\/\/[a-z0-9-]+\.hatchway\.run\/$/);
	} finally {
		await h.close(context);
		await app.close();
	}
});
