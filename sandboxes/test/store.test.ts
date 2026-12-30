// The store's version 2: a version 1 store (written before the start row recorded its provider) opens under the new
// code, reads its rows as Hatchway starts, and keeps the first provider when a later use asks another.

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
import { StartsV1, serveStore } from "../store.ts";

/** The start row as version 1 wrote it: no provider. */
const OldStart = obj({
	session: SessionId,
	key: str(),
	name: str(),
	box: str(),
	thing: str(),
	moved: bool(),
});

/** Version 1's store object, named and versioned as the shipped one was. */
const OldStore = sandboxesPlugin.local("store", {
	version: 1,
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

it("reads a version 1 store as Hatchway starts and keeps the first provider used", async () => {
	const dir = await mkdtemp(join(tmpdir(), "hatchway-store-"));
	const path = join(dir, "store.db");
	const session = "session-1" as SessionId;
	const other = "session-2" as SessionId;
	try {
		const oldFacet = defineFacet((host) => {
			host.serve(OldStore, (_params, self) => {
				const starts = self.table(StartsV1);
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
			const old = await host.get(OldStore, {}, context);
			await old.putStart(
				{ session, key: "key-1", name: "pi-aaaaaa", box: "bx-1", thing: "", moved: false },
				context,
			);
			await old.putStart(
				{ session: other, key: "key-2", name: "pi-bbbbbb", box: "", thing: "", moved: false },
				context,
			);
		});
		await on(
			path,
			defineFacet((host) => serveStore(host)),
			async (host) => {
				const store = await host.get(SandboxStore, {}, context);
				assert.deepEqual(await store.startOf({ session }, context), {
					session,
					key: "key-1",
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
				// A later use asks Railway: the stored start keeps its first provider and key.
				const again = await store.start({ session, key: "key-3", name: "pi-cccccc", provider: "railway" }, context);
				assert.equal(again.provider, "hatchway");
				assert.equal(again.key, "key-1");
				// A start with no row yet records the provider it was asked for.
				const fresh = await store.start(
					{ session: other, key: "key-4", name: "pi-dddddd", provider: "railway" },
					context,
				);
				assert.equal(fresh.key, "key-2");
				assert.equal(fresh.provider, "hatchway");
				const third = "session-3" as SessionId;
				const made = await store.start(
					{ session: third, key: "key-5", name: "pi-eeeeee", provider: "railway" },
					context,
				);
				assert.equal(made.provider, "railway");
			},
		);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});
