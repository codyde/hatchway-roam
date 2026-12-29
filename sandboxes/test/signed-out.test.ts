// New sandbox while this Mac isn't signed in to Hatchway: its status is unavailable and ensure makes nothing.

import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, it } from "node:test";
import { BACKGROUND_CONTEXT as context, until } from "@earendil-works/pi-roam/v1";
import { OneThing, Things } from "@earendil-works/pi-roam/v1/server";
import { TEST_MODEL_PROVIDER, type TestServer, testServer } from "@earendil-works/pi-roam/v1/testing";
import { NewSandbox } from "../contract.ts";
import { SandboxService } from "../own.ts";
import { ROOT, sessionOnNewSandbox } from "./support.ts";

let server: TestServer | undefined;
let dir: string | undefined;

afterEach(async () => {
	const before = process.env.HATCHWAY_ROAM_CONFIG;
	try {
		await server?.close(context);
	} finally {
		server = undefined;
		if (before === undefined) delete process.env.HATCHWAY_ROAM_CONFIG;
		else process.env.HATCHWAY_ROAM_CONFIG = before;
		if (dir !== undefined) await rm(dir, { recursive: true, force: true });
		dir = undefined;
	}
});

it("answers New sandbox unavailable while signed out, and ensure makes no sandbox", async () => {
	dir = await mkdtemp(join(tmpdir(), "hatchway-signed-out-"));
	process.env.HATCHWAY_ROAM_CONFIG = join(dir, "no-hub.json");
	server = await testServer({ plugins: [ROOT, TEST_MODEL_PROVIDER] }, context);
	const out = await server.host.root(async (ctx) => {
		const things = await ctx.get(Things, {});
		const pi = await things.pi({}, ctx);
		const one = await ctx.get(OneThing, { kind: NewSandbox.name });
		const id = await until(one.thing, (value) => value !== "", ctx);
		const thing = await ctx.get(NewSandbox.contract, { workspace: pi, thing: id as never });
		const status = await until(thing.status, (value) => value !== undefined, ctx);
		const account = await until(thing.account, (value) => value !== undefined, ctx);
		return { status, account };
	}, context);
	assert.equal(out.status, "unavailable");
	assert.equal(out.account, null);
	const { session } = await sessionOnNewSandbox(server);
	await assert.rejects(
		server.host.root(async (ctx) => {
			const service = await ctx.get(SandboxService, {});
			return service.ensure({ session }, ctx);
		}, context),
		/isn't signed in to Hatchway/,
	);
});
