// New sandbox while this Mac isn't signed in to Hatchway: its status is unavailable and ensure makes nothing.

import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, it } from "node:test";
import { BACKGROUND_CONTEXT as context, until } from "@earendil-works/pi-roam/v1";
import { OneThing, Things } from "@earendil-works/pi-roam/v1/server";
import { TEST_MODEL_PROVIDER, type TestServer, testServer } from "@earendil-works/pi-roam/v1/testing";
import { NewRailwaySandbox, NewSandbox } from "../contract.ts";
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

it("answers New sandbox and Railway sandbox unavailable while signed out, and ensure makes no sandbox", async () => {
	dir = await mkdtemp(join(tmpdir(), "hatchway-signed-out-"));
	process.env.HATCHWAY_ROAM_CONFIG = join(dir, "no-hub.json");
	server = await testServer({ plugins: [ROOT, TEST_MODEL_PROVIDER] }, context);
	const out = await server.host.root(async (ctx) => {
		const things = await ctx.get(Things, {});
		const pi = await things.pi({}, ctx);
		const read = async (
			kind: typeof NewSandbox.name | typeof NewRailwaySandbox.name,
			contract: typeof NewSandbox.contract | typeof NewRailwaySandbox.contract,
		) => {
			const one = await ctx.get(OneThing, { kind });
			const id = await until(one.thing, (value) => value !== "", ctx);
			const thing = await ctx.get(contract, { workspace: pi, thing: id as never });
			try {
				return {
					status: await until(thing.status, (value) => value !== undefined, ctx),
					account: await until(thing.account, (value) => value !== undefined, ctx),
				};
			} finally {
				thing.release();
			}
		};
		return {
			hatchway: await read(NewSandbox.name, NewSandbox.contract),
			railway: await read(NewRailwaySandbox.name, NewRailwaySandbox.contract),
		};
	}, context);
	assert.deepEqual(out.hatchway, { status: "unavailable", account: null });
	assert.deepEqual(out.railway, { status: "unavailable", account: null });
	const { session } = await sessionOnNewSandbox(server);
	for (const provider of ["hatchway", "railway"] as const) {
		await assert.rejects(
			server.host.root(async (ctx) => {
				const service = await ctx.get(SandboxService, {});
				return service.ensure({ session, provider }, ctx);
			}, context),
			provider === "railway" ? /Railway|signed in/ : /isn't signed in to Hatchway/,
		);
	}
});
