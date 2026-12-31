// The server side on a fake hub: one sandbox per session (under concurrent calls, a lost answer and a restart), the
// move onto it, a caller leaving the shared job, a gone sandbox refused, and archiving and its catch-up at start.

import assert from "node:assert/strict";
import { realpathSync } from "node:fs";
import { afterEach, beforeEach, it } from "node:test";
import { BACKGROUND_CONTEXT as context, type SessionId, until, withAbortSignal } from "@earendil-works/pi-roam/v1";
import { OneThing, Things } from "@earendil-works/pi-roam/v1/server";
import { NewRailwaySandbox, NewSandbox, Sandbox } from "../contract.ts";
import { hubClient } from "../hub-client.ts";
import { GONE_MESSAGE, SandboxService, SandboxStore } from "../own.ts";
import {
	archiveSession,
	eventually,
	newRailwaySandboxId,
	newSandboxId,
	type Running,
	removeSession,
	renameThing,
	sandboxRow,
	sessionLocation,
	sessionOnNewRailwaySandbox,
	sessionOnNewSandbox,
	startRow,
	startServer,
	thingName,
} from "./support.ts";

let running: Running;
beforeEach(async () => {
	running = await startServer();
});
afterEach(async () => {
	await running?.close();
});

/** Calls the server's ensure for session `session` as the server itself would. */
async function ensure(session: SessionId, provider: "hatchway" | "railway" = "hatchway") {
	return running.server.host.root(async (ctx) => {
		const service = await ctx.get(SandboxService, {});
		return service.ensure({ session, provider }, ctx);
	}, context);
}

it("ensure makes one sandbox and moves the session's main conversation and default onto it", async () => {
	const { session } = await sessionOnNewSandbox(running.server);
	const made = await ensure(session);
	assert.equal(running.fake.counts.creates, 1);
	const row = await sandboxRow(running.server, session);
	assert.ok(row !== null);
	assert.equal(row.thing, made.sandbox);
	const home = running.fake.home(row.box);
	assert.ok(home !== undefined);
	assert.equal(made.folder, `${realpathSync(home)}/work`);
	const location = await sessionLocation(running.server, session);
	assert.deepEqual(location, { machine: made.sandbox, folder: made.folder });
	// The start row keeps the key and name stored before asking the hub.
	const start = await startRow(running.server, session);
	assert.ok(start !== null);
	assert.match(start.key, /^[0-9a-f-]{36}$/);
	assert.match(start.name, /^pi-[0-9a-f]{6}$/);
	assert.equal(start.box, row.box);
	assert.equal(start.moved, true);
});

it("makes one sandbox under concurrent calls", async () => {
	const { session } = await sessionOnNewSandbox(running.server);
	const answers = await Promise.all([ensure(session), ensure(session), ensure(session), ensure(session)]);
	assert.equal(running.fake.counts.creates, 1);
	for (const answer of answers) assert.deepEqual(answer, answers[0]);
	const row = await sandboxRow(running.server, session);
	assert.ok(row !== null && row.thing === answers[0]?.sandbox);
});

it("keeps one box when the hub's answer to create is lost after it made the box", async () => {
	const { session } = await sessionOnNewSandbox(running.server);
	running.fake.faults.createDrops = 1;
	const made = await ensure(session);
	assert.equal(running.fake.counts.creates, 1);
	const row = await sandboxRow(running.server, session);
	assert.ok(row !== null);
	assert.equal(row.box, [...running.fake.boxes.keys()][0]);
	assert.equal(row.thing, made.sandbox);
});

it("resumes from the store after a server restart without making another sandbox", async () => {
	const { session } = await sessionOnNewSandbox(running.server);
	const first = await ensure(session);
	const row = await sandboxRow(running.server, session);
	await running.restart();
	const second = await ensure(session);
	assert.equal(running.fake.counts.creates, 1);
	assert.deepEqual(second, first);
	const after = await sandboxRow(running.server, session);
	assert.equal(after?.box, row?.box);
	assert.deepEqual(await sessionLocation(running.server, session), {
		machine: first.sandbox,
		folder: first.folder,
	});
});

it("keeps the shared job when its first caller leaves, and the next caller gets its answer", async () => {
	const { session } = await sessionOnNewSandbox(running.server);
	running.fake.faults.createDelayMs = 300;
	const answer = await running.server.host.root(async (ctx) => {
		const service = await ctx.get(SandboxService, {});
		const store = await ctx.get(SandboxStore, {});
		const left = new AbortController();
		const first = service.ensure({ session, provider: "hatchway" }, withAbortSignal(left.signal, ctx));
		await eventually(async () => (await store.startOf({ session }, ctx)) !== null);
		left.abort(new Error("the caller left"));
		await assert.rejects(first);
		return service.ensure({ session, provider: "hatchway" }, ctx);
	}, context);
	assert.equal(running.fake.counts.creates, 1);
	const row = await sandboxRow(running.server, session);
	assert.equal(row?.thing, answer.sandbox);
});

it("refuses a sandbox deleted at the hub with the agent's sentence, marks it unavailable and never makes a new one", async () => {
	const { session, owner } = await sessionOnNewSandbox(running.server);
	const made = await ensure(session);
	const row = await sandboxRow(running.server, session);
	assert.ok(row !== null);
	await hubClient({ config: running.fake.config }).remove(row.box, context);
	await assert.rejects(ensure(session), (error: Error) => error.message === GONE_MESSAGE);
	assert.equal(running.fake.counts.creates, 1);
	const after = await sandboxRow(running.server, session);
	assert.equal(after?.facts.state, "gone");
	const client = await running.server.client(owner, context);
	const thing = await client.get(Sandbox.contract, { workspace: session, thing: made.sandbox }, context);
	try {
		const status = await until(thing.status, (value) => value === "unavailable", context);
		assert.equal(status, "unavailable");
		const facts = await until(thing.facts!, (value) => value.state === "gone", context);
		assert.equal(facts.state, "gone");
	} finally {
		thing.release();
	}
});

it("archiving closes the channels and naps the box; restoring does nothing; a server restarted later catches up", async () => {
	const { session } = await sessionOnNewSandbox(running.server);
	await ensure(session);
	const row = await sandboxRow(running.server, session);
	assert.ok(row !== null);
	await eventually(() => running.fake.tunnels() > 0);
	const box = running.fake.boxes.get(row.box);
	assert.ok(box !== undefined);
	assert.equal(box.state, "running");
	await archiveSession(running.server, session, true);
	await eventually(() => box.state === "suspended" && running.fake.counts.naps >= 1);
	await eventually(() => running.fake.tunnels() === 0);
	await eventually(async () => (await sandboxRow(running.server, session))?.facts.state === "napping");
	assert.ok((await sandboxRow(running.server, session)) !== null, "archiving keeps the rows");
	const naps = running.fake.counts.naps;
	await archiveSession(running.server, session, false);
	// Restoring reaches the session again but does not wake its box.
	await sessionLocation(running.server, session);
	assert.equal(running.fake.counts.naps, naps);
	assert.equal(box.state, "suspended");
	// A server that was down at the archive catches up at its start: archive again, then let the box run behind the
	// server's back and restart it while the session is still archived.
	await archiveSession(running.server, session, true);
	// Asleep already, so this archive asks the hub for no nap.
	await new Promise((resolve) => setTimeout(resolve, 500));
	assert.equal(running.fake.counts.naps, naps);
	box.state = "running";
	await running.restart();
	await eventually(() => box.state === "suspended" && running.fake.counts.naps === naps + 1);
});

it("removing a session leaves its box napping and forgets its rows", async () => {
	const { session } = await sessionOnNewSandbox(running.server);
	await ensure(session);
	const row = await sandboxRow(running.server, session);
	assert.ok(row !== null);
	const box = running.fake.boxes.get(row.box);
	assert.ok(box !== undefined);
	await removeSession(running.server, session);
	await eventually(async () => (await sandboxRow(running.server, session)) === null);
	assert.equal(await startRow(running.server, session), null);
	await eventually(() => box.state === "suspended");
});

it("keeps no failure: the next use tries again with the same key and name", async () => {
	const { session } = await sessionOnNewSandbox(running.server);
	running.fake.faults.offline = true;
	await assert.rejects(ensure(session), /offline/);
	const failed = await startRow(running.server, session);
	assert.ok(failed !== null);
	assert.equal(failed.box, "");
	assert.equal(running.fake.counts.creates, 0);
	running.fake.faults.offline = false;
	await ensure(session);
	const done = await startRow(running.server, session);
	assert.ok(done !== null);
	assert.equal(done.key, failed.key);
	assert.equal(done.name, failed.name);
	assert.equal(running.fake.counts.creates, 1);
});

it("resumes from the stored key when the server restarts while the hub is creating the box", async () => {
	const { session } = await sessionOnNewSandbox(running.server);
	running.fake.faults.createDelayMs = 400;
	const before = running.fake.counts.requests;
	const first = ensure(session).catch((error: unknown) => error);
	await eventually(() => running.fake.counts.requests > before);
	await running.restart();
	await first;
	running.fake.faults.createDelayMs = 0;
	const answer = await ensure(session);
	assert.equal(running.fake.counts.creates, 1);
	const row = await sandboxRow(running.server, session);
	assert.equal(row?.thing, answer.sandbox);
	assert.equal(row?.box, [...running.fake.boxes.keys()][0]);
});

it("shows the hub login and is ready when signed in", async () => {
	const out = await running.server.host.root(async (ctx) => {
		const things = await ctx.get(Things, {});
		const pi = await things.pi({}, ctx);
		const one = await ctx.get(OneThing, { kind: NewSandbox.name });
		const id = await until(one.thing, (value) => value !== "", ctx);
		const thing = await ctx.get(NewSandbox.contract, { workspace: pi, thing: id as never });
		try {
			return {
				account: await until(thing.account, (value) => value === "cody", ctx),
				status: await until(thing.status, (value) => value === "ready", ctx),
			};
		} finally {
			thing.release();
		}
	}, context);
	assert.deepEqual(out, { account: "cody", status: "ready" });
});

it("nap, wake and remove act on the box at the hub and keep its facts", async () => {
	const { session } = await sessionOnNewSandbox(running.server);
	const made = await ensure(session);
	const row = await sandboxRow(running.server, session);
	assert.ok(row !== null);
	const box = running.fake.boxes.get(row.box);
	assert.ok(box !== undefined);
	await running.server.host.root(async (ctx) => {
		const service = await ctx.get(SandboxService, {});
		await service.nap({ thing: made.sandbox }, ctx);
	}, context);
	assert.equal(box.state, "suspended");
	assert.equal((await sandboxRow(running.server, session))?.facts.state, "napping");
	await running.server.host.root(async (ctx) => {
		const service = await ctx.get(SandboxService, {});
		await service.wake({ thing: made.sandbox }, ctx);
	}, context);
	assert.equal(box.state, "running");
	assert.equal((await sandboxRow(running.server, session))?.facts.state, "running");
	await running.server.host.root(async (ctx) => {
		const service = await ctx.get(SandboxService, {});
		await service.remove({ thing: made.sandbox }, ctx);
	}, context);
	assert.equal(running.fake.boxes.has(row.box), false);
	assert.equal((await sandboxRow(running.server, session))?.facts.state, "gone");
});

it("serves Railway sandbox as New sandbox with the Railway account and provider", async () => {
	// Not linked yet: unavailable, with no account.
	const before = await railwayState("unavailable");
	assert.deepEqual(before, { account: null, status: "unavailable" });
	await running.close();
	running = await startServer({}, (fake) => {
		fake.railway.connected = true;
	});
	assert.deepEqual(await railwayState("ready"), { account: "Cody", status: "ready" });
});

/** The seeded Railway sandbox thing's account and status once its status is `want`. */
async function railwayState(want: string): Promise<{ account: string | null; status: string }> {
	return running.server.host.root(async (ctx) => {
		const things = await ctx.get(Things, {});
		const pi = await things.pi({}, ctx);
		const one = await ctx.get(OneThing, { kind: NewRailwaySandbox.name });
		const id = await until(one.thing, (value) => value !== "", ctx);
		const thing = await ctx.get(NewRailwaySandbox.contract, { workspace: pi, thing: id as never });
		try {
			const status = await until(thing.status, (value) => value === want, ctx);
			return { account: await until(thing.account, (value) => value !== undefined, ctx), status };
		} finally {
			thing.release();
		}
	}, context);
}

it("makes a Railway sandbox at the provider first used, and a later Hatchway use keeps it", async () => {
	await running.close();
	running = await startServer({}, (fake) => {
		fake.railway.connected = true;
	});
	const { session } = await sessionOnNewRailwaySandbox(running.server);
	const made = await ensure(session, "railway");
	assert.equal(running.fake.counts.creates, 1);
	const row = await sandboxRow(running.server, session);
	assert.ok(row !== null);
	assert.equal(running.fake.boxes.get(row.box)?.provider, "railway");
	assert.equal(running.fake.createBodies[0]?.provider, "railway");
	const start = await startRow(running.server, session);
	assert.equal(start?.provider, "railway");
	// A second location on New sandbox asks Hatchway: the session keeps its one Railway sandbox.
	const again = await ensure(session, "hatchway");
	assert.deepEqual(again, made);
	assert.equal(running.fake.counts.creates, 1);
});

it("resumes a Railway start with the same provider and key after a restart", async () => {
	await running.close();
	running = await startServer({}, (fake) => {
		fake.railway.connected = true;
	});
	const { session } = await sessionOnNewRailwaySandbox(running.server);
	running.fake.faults.createDelayMs = 400;
	const before = running.fake.counts.requests;
	const first = ensure(session, "railway").catch((error: unknown) => error);
	await eventually(() => running.fake.counts.requests > before);
	await running.restart();
	await first;
	running.fake.faults.createDelayMs = 0;
	const answer = await ensure(session, "hatchway");
	assert.equal(running.fake.counts.creates, 1);
	const row = await sandboxRow(running.server, session);
	assert.equal(row?.thing, answer.sandbox);
	assert.equal(running.fake.boxes.get(row?.box ?? "")?.provider, "railway");
	assert.ok(running.fake.createBodies.length > 0);
	assert.equal(
		running.fake.createBodies.every((body) => body.provider === "railway"),
		true,
	);
	assert.equal((await startRow(running.server, session))?.provider, "railway");
});

it("renames the seeded New sandbox thing once, only while it still has the old name", async () => {
	const id = await newSandboxId(running.server);
	assert.equal(await thingName(running.server, id), "Hatchway");
	await renameThing(running.server, id, "New sandbox");
	await running.restart();
	const railway = await newRailwaySandboxId(running.server);
	await eventually(async () => (await thingName(running.server, id)) === "Hatchway");
	assert.equal(await thingName(running.server, railway), "Hatchway on Railway");
	await renameThing(running.server, railway, "Railway sandbox");
	await running.restart();
	await eventually(async () => (await thingName(running.server, railway)) === "Hatchway on Railway");
	await renameThing(running.server, id, "My sandbox");
	await running.restart();
	// A name someone chose is left alone.
	await new Promise((resolve) => setTimeout(resolve, 300));
	assert.equal(await thingName(running.server, id), "My sandbox");
});

it("fails to make a Railway sandbox while Railway isn't linked, keeping no box", async () => {
	// A session on Railway sandbox whose hub has no Railway link fails with the hub's words and makes no box.
	const { session } = await sessionOnNewRailwaySandbox(running.server);
	await assert.rejects(ensure(session, "railway"), /Railway|signed in/);
	assert.equal(running.fake.counts.creates, 0);
});
