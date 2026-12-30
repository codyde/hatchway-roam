// Connected computers on the server, on a fake hub: the sync makes, renames (unless renamed in Pi) and deletes
// ConnectedMachine things in Pi from the hub's listing, keeps their system, version and online state, and signed out or
// unreachable changes only `online`.

import assert from "node:assert/strict";
import { existsSync, realpathSync, renameSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, it } from "node:test";
import { BACKGROUND_CONTEXT as context, until } from "@earendil-works/pi-roam/v1";
import { Things } from "@earendil-works/pi-roam/v1/server";
import { machineScratch } from "@earendil-works/pi-roam/v1/server/environments";
import { owner as machineOwner } from "@earendil-works/pi-roam/v1/testing";
import { ConnectedMachine } from "../contract.ts";
import { connectedMachineConnector } from "../machine.ts";
import { SandboxService } from "../own.ts";
import type { FakeMachine } from "./fake-hub.ts";
import {
	connectedMachineId,
	eventually,
	machineFacts,
	type Running,
	renameThing,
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

/** The thing's state and status as a person holding it sees them. */
async function shown(machine: string) {
	const owner = await machineOwner(running.server, context);
	const pi = await running.server.host.root(async (ctx) => {
		const things = await ctx.get(Things, {});
		return things.pi({}, ctx);
	}, context);
	const id = await connectedMachineId(running.server, machine);
	const client = await running.server.client(owner, context);
	const thing = await client.get(ConnectedMachine.contract, { workspace: pi, thing: id }, context);
	try {
		return {
			name: await until(thing.name, (value) => value !== undefined, context),
			status: await until(thing.status, (value) => value !== undefined, context),
			platform: await until(thing.platform!, (value) => value !== undefined, context),
			version: await until(thing.version!, (value) => value !== undefined, context),
			online: await until(thing.online!, (value) => value !== undefined, context),
		};
	} finally {
		thing.release();
	}
}

/** Waits until hub machine `machine`'s ConnectedMachine thing is in Pi, answering its id. */
async function synced(machine: string) {
	const id = await connectedMachineId(running.server, machine);
	await eventually(async () => (await thingName(running.server, id)) !== null);
	return id;
}

it("makes, renames (unless renamed in Pi) and deletes ConnectedMachine things from the hub's listing", async () => {
	const hubMachine = running.fake.addMachine({
		id: "m-1",
		name: "m1-pro",
		platform: "linux",
		version: "1.2.3",
		status: "ready",
	});
	await wakeMachineSync(running.server);
	const id = await synced("m-1");
	assert.equal(await thingName(running.server, id), "m1-pro");
	assert.deepEqual(await machineFacts(running.server, id), {
		machine: "m-1",
		platform: "linux",
		version: "1.2.3",
		online: true,
	});
	assert.deepEqual(await shown("m-1"), {
		name: "m1-pro",
		status: "ready",
		platform: "linux",
		version: "1.2.3",
		online: true,
	});
	// Renamed at the hub: the thing follows.
	(hubMachine as { name: string }).name = "m1-renamed";
	await wakeMachineSync(running.server);
	assert.equal(await thingName(running.server, id), "m1-renamed");
	// Renamed in Pi: a later name at the hub leaves it alone.
	await renameThing(running.server, id, "My mac");
	(hubMachine as { name: string }).name = "hub-two";
	await wakeMachineSync(running.server);
	assert.equal(await thingName(running.server, id), "My mac");
	(hubMachine as { name: string }).name = "hub-three";
	await wakeMachineSync(running.server);
	assert.equal(await thingName(running.server, id), "My mac");
	// Gone from the hub: the thing goes too.
	(running.fake.machines as Map<string, FakeMachine>).delete("m-1");
	await wakeMachineSync(running.server);
	await eventually(async () => (await thingName(running.server, id)) === null);
	await eventually(async () => (await machineFacts(running.server, id)) === null);
});

it("marks an offline computer unavailable with online false, and back again ready without a restart", async () => {
	const hubMachine = running.fake.addMachine({ id: "m-2", name: "studio", platform: "darwin", version: "2.0.0" });
	await wakeMachineSync(running.server);
	const id = await synced("m-2");
	assert.equal((await shown("m-2")).status, "ready");
	hubMachine.status = "offline";
	await wakeMachineSync(running.server);
	await eventually(async () => (await machineFacts(running.server, id))?.online === false);
	assert.deepEqual(await machineFacts(running.server, id), {
		machine: "m-2",
		platform: "darwin",
		version: "2.0.0",
		online: false,
	});
	const offline = await shown("m-2");
	assert.equal(offline.status, "unavailable");
	assert.equal(offline.online, false);
	assert.equal(offline.platform, "darwin");
	// Back online at the hub: usable again with no server or keeper restart.
	hubMachine.status = "ready";
	await wakeMachineSync(running.server);
	await eventually(async () => (await machineFacts(running.server, id))?.online === true);
	const back = await shown("m-2");
	assert.equal(back.status, "ready");
	assert.equal(back.online, true);
	assert.equal(await thingName(running.server, id), "studio");
});

it("signed out or unreachable changes only online, and the same thing is usable when signed in again", async () => {
	const hubMachine = running.fake.addMachine({ id: "m-3", name: "desk", platform: "linux", version: "3.1.0" });
	await wakeMachineSync(running.server);
	const id = await synced("m-3");
	assert.equal(hubMachine.status, "ready");
	// Signed out: the hub config is gone, so no hub answer arrives.
	renameSync(running.fake.config, `${running.fake.config}.off`);
	try {
		await wakeMachineSync(running.server);
		await eventually(async () => (await machineFacts(running.server, id))?.online === false);
		assert.deepEqual(await machineFacts(running.server, id), {
			machine: "m-3",
			platform: "linux",
			version: "3.1.0",
			online: false,
		});
		assert.equal(await thingName(running.server, id), "desk");
		const offline = await shown("m-3");
		assert.equal(offline.status, "unavailable");
		assert.equal(offline.online, false);
	} finally {
		renameSync(`${running.fake.config}.off`, running.fake.config);
	}
	await wakeMachineSync(running.server);
	await eventually(async () => (await machineFacts(running.server, id))?.online === true);
	assert.equal(await connectedMachineId(running.server, "m-3"), id);
	assert.equal((await shown("m-3")).status, "ready");
});

it("reaches a connected computer's home, uploads, scratch folders, terminals and fetch", async () => {
	const hubMachine = running.fake.addMachine({ id: "m-4", name: "workhorse", platform: "linux", version: "4.0.0" });
	await wakeMachineSync(running.server);
	const id = await synced("m-4");
	const home = realpathSync(hubMachine.home);
	const server = createServer((_req, res) => res.end("hello from the machine"));
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
	const port = (server.address() as AddressInfo).port;
	try {
		await running.server.host.root(async (ctx) => {
			const things = await ctx.get(Things, {});
			const pi = await things.pi({}, ctx);
			const scratch = await machineScratch(pi, id, "session-scratch", ctx);
			assert.ok(scratch !== null);
			assert.ok(existsSync(scratch), `scratch folder ${scratch}`);
			assert.ok(scratch.startsWith(home), scratch);
			const service = await ctx.get(SandboxService, {});
			const connection = await connectedMachineConnector(service).connect(id, ctx);
			try {
				const host = connection.host;
				assert.equal(host.platform, "posix");
				assert.equal(host.home, home);
				assert.ok(host.uploads.startsWith("/"), host.uploads);
				assert.ok(host.terminals !== undefined, "kept terminals are wired");
				const listed = await host.terminals!.list("hatchway-test");
				assert.ok(Array.isArray(listed));
				const response = await host.fetch(`http://127.0.0.1:${port}/`);
				assert.equal(await response.text(), "hello from the machine");
			} finally {
				connection.close();
			}
		}, context);
	} finally {
		await new Promise<void>((resolve) => server.close(() => resolve()));
	}
});
