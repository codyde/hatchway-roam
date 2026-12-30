// The store's version 3: a version 2 store (written before a start row kept the workspace it started from) opens under
// the new code with empty workspace fields, and a start from a workspace keeps its repository folder, commit and
// fast-forward result.

import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import {
	bool,
	BACKGROUND_CONTEXT as context,
	createHost,
	defineFacet,
	type Facet,
	type Host,
	method,
	nul,
	obj,
	openStore,
	type PiRoamPrincipal,
	Server,
	SessionId,
	sqliteBackend,
	str,
} from "@earendil-works/pi-roam/v1";
import { callerKey, openNodeSqliteDatabase } from "@earendil-works/pi-roam/v1/server";
import { SandboxStore } from "../own.ts";
import { sandboxesPlugin } from "../plugin.ts";
import { StartsV2, serveStore } from "../store.ts";

/** Version 2's start row: the provider was recorded, not yet the workspace. */
const OldStart = obj({
	session: SessionId,
	key: str(),
	name: str(),
	provider: str(),
	box: str(),
	thing: str(),
	moved: bool(),
});

/** Version 2's store object, named and versioned as the shipped one was. */
const OldStore = sandboxesPlugin.local("store", {
	version: 2,
	params: {},
	members: { putStart: method(OldStart, nul()) },
});

/** A host on the store file at `path` with `facet` loaded, for `work`; closed after it. */
async function on(path: string, facet: Facet<PiRoamPrincipal>, work: (host: Host<PiRoamPrincipal>) => Promise<void>) {
	const store = await openStore(sqliteBackend(await openNodeSqliteDatabase(path)), context);
	const host = createHost<PiRoamPrincipal>({
		address: Server(),
		principal: { kind: "server" },
		principalKey: callerKey,
		store,
		onError: (error) => assert.fail(String(error.kind)),
	});
	try {
		await host.load([{ name: sandboxesPlugin.name, facet }], context);
		await work(host);
	} finally {
		await host.close(context);
		await store.close(context);
	}
}

it("reads a version 2 store with empty workspace fields, and keeps a workspace start's folder, commit and sync result", async () => {
	const dir = await mkdtemp(join(tmpdir(), "hatchway-store-"));
	const path = join(dir, "store.db");
	const old = "session-old" as SessionId;
	const fresh = "session-ws" as SessionId;
	try {
		const oldFacet = defineFacet((host) => {
			host.serve(OldStore, (_params, self) => {
				const starts = self.table(StartsV2);
				return {
					putStart: (row, ctx) =>
						self.tx(async (tx) => {
							tx.put(starts, row);
							return null;
						}, ctx),
				};
			});
		});
		await on(path, oldFacet, async (host) => {
			const previous = await host.get(OldStore, {}, context);
			await previous.putStart(
				{
					session: old,
					key: "key-old",
					name: "pi-aaaaaa",
					provider: "hatchway",
					box: "bx-1",
					thing: "",
					moved: false,
				},
				context,
			);
		});
		await on(
			path,
			defineFacet((host) => serveStore(host)),
			async (host) => {
				const store = await host.get(SandboxStore, {}, context);
				const read = await store.startOf({ session: old }, context);
				assert.deepEqual(read, {
					session: old,
					key: "key-old",
					name: "pi-aaaaaa",
					provider: "hatchway",
					box: "bx-1",
					thing: "",
					moved: false,
					workspace: "",
					repoDir: "",
					commit: "",
					syncError: "",
				});
				const made = await store.start(
					{
						session: fresh,
						key: "key-ws",
						name: "pi-bbbbbb",
						provider: "hatchway",
						workspace: "ws-1",
					},
					context,
				);
				assert.equal(made.workspace, "ws-1");
				await store.setBox(
					{
						session: fresh,
						box: "bx-2",
						name: "pi-bbbbbb",
						facts: { state: "running", vcpus: 4, memMib: 8192, runner: "r", online: true },
						repoDir: "/root/work/railgate",
						commit: "deadbeef",
						syncError: "the branch has diverged",
					},
					context,
				);
				const after = await store.startOf({ session: fresh }, context);
				assert.ok(after !== null);
				assert.equal(after.box, "bx-2");
				assert.equal(after.workspace, "ws-1");
				assert.equal(after.repoDir, "/root/work/railgate");
				assert.equal(after.commit, "deadbeef");
				assert.equal(after.syncError, "the branch has diverged");
				const boxRow = await store.boxOfSession({ session: fresh }, context);
				assert.equal(boxRow?.box, "bx-2");
			},
		);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});
