// The plugin's store: one table per sandbox and one per session's start, and the reads and writes on them. It checks
// no caller: the service and the kinds are its only writers.

import {
	bool,
	eq,
	evolveTable,
	type FacetHost,
	json,
	type PiRoamPrincipal,
	query,
	SessionId,
	str,
} from "@earendil-works/pi-roam/v1";
import { BoxFacts, type Provider, type SandboxId } from "./contract.ts";
import { type SandboxRow, SandboxStore, type StartRow } from "./own.ts";
import { sandboxesPlugin } from "./plugin.ts";

/** Version 1's start row: no provider was recorded, so every resumed start asked Hatchway. */
export const StartsV1 = sandboxesPlugin.table("starts", {
	version: 1,
	columns: {
		session: SessionId,
		key: str(),
		name: str(),
		box: str(),
		thing: str(),
		moved: bool(),
	},
	key: ["session"],
});

/** Version 2's start row: the provider was recorded, not yet the workspace a session started from. */
export const StartsV2 = evolveTable(StartsV1, (t) => t.add("provider", str({ default: "hatchway" })));

/**
 * One row per session starting a sandbox: its provider, idempotency key and name, its box and Sandbox thing once known,
 * and, for a start from a workspace, the hub workspace's id and what its sandbox make answered about the repository.
 */
const Starts = evolveTable(StartsV2, (t) =>
	t
		.add("workspace", str({ default: "" }))
		.add("repo_dir", str({ default: "" }))
		.add("commit", str({ default: "" }))
		.add("sync_error", str({ default: "" })),
);

/** One row per sandbox: its hub box id and name, the session it serves, its Sandbox thing once made, its facts. */
const Boxes = sandboxesPlugin.table("sandboxes", {
	version: 1,
	columns: {
		box: str(),
		name: str(),
		session: SessionId,
		thing: str(),
		facts: json(BoxFacts, { version: 1 }),
	},
	key: ["box"],
	indexes: { by_thing: ["thing", "box"], by_session: ["session", "box"] },
});

/** Serves `SandboxStore` on `host`. */
export function serveStore(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(SandboxStore, (_params, self) => {
		const starts = self.table(Starts);
		const boxes = self.table(Boxes);
		const queries = self.queries(
			boxes,
			{
				map: (row): SandboxRow => ({
					box: row.box,
					name: row.name,
					session: row.session,
					thing: row.thing,
					facts: row.facts,
				}),
				reads: ["box", "name", "session", "thing", "facts"],
			},
			{
				ofThing: ({ thing }: { thing: SandboxId }) => query(Boxes).where((row) => eq(row.thing, thing)),
				ofSession: ({ session }: { session: SessionId }) => query(Boxes).where((row) => eq(row.session, session)),
				all: (_args: Record<never, never>) => query(Boxes).orderBy((row) => row.box),
			},
		);
		return {
			boxes: queries,
			start: ({ session, key, name, provider, workspace }, ctx) =>
				self.tx(async (tx) => {
					const found = await tx.get(starts, { session });
					if (found !== undefined) return rowOf(found);
					const row = {
						session,
						key,
						name,
						provider,
						box: "",
						thing: "",
						moved: false,
						workspace: workspace ?? "",
						repo_dir: "",
						commit: "",
						sync_error: "",
					};
					tx.put(starts, row);
					return rowOf(row);
				}, ctx),
			startOf: ({ session }, ctx) =>
				self.tx(async (tx) => {
					const found = await tx.get(starts, { session });
					return found === undefined ? null : rowOf(found);
				}, ctx),
			setBox: ({ session, box, name, facts, repoDir, commit, syncError }, ctx) =>
				self.tx(async (tx) => {
					const start = await tx.get(starts, { session });
					if (start === undefined) return null;
					const patch: {
						box?: string;
						name?: string;
						repo_dir?: string;
						commit?: string;
						sync_error?: string;
					} = {};
					if (start.box !== box) patch.box = box;
					if (start.name !== name) patch.name = name;
					if (repoDir !== undefined && start.repo_dir !== repoDir) patch.repo_dir = repoDir;
					if (commit !== undefined && start.commit !== commit) patch.commit = commit;
					if (syncError !== undefined && start.sync_error !== syncError) patch.sync_error = syncError;
					if (Object.keys(patch).length > 0) tx.update(starts, { session }, patch);
					const existing = await tx.get(boxes, { box });
					if (existing === undefined) tx.put(boxes, { box, name, session, thing: start.thing, facts });
					else tx.update(boxes, { box }, { name, session, facts, thing: start.thing });
					return null;
				}, ctx),
			setThing: ({ session, thing }, ctx) =>
				self.tx(async (tx) => {
					const start = await tx.get(starts, { session });
					if (start === undefined) return null;
					if (start.thing !== thing) tx.update(starts, { session }, { thing });
					if (start.box !== "") {
						const existing = await tx.get(boxes, { box: start.box });
						if (existing !== undefined && existing.thing !== thing)
							tx.update(boxes, { box: start.box }, { thing });
					}
					return null;
				}, ctx),
			setMoved: ({ session }, ctx) =>
				self.tx(async (tx) => {
					const start = await tx.get(starts, { session });
					if (start !== undefined && !start.moved) tx.update(starts, { session }, { moved: true });
					return null;
				}, ctx),
			setFacts: ({ box, facts }, ctx) =>
				self.tx(async (tx) => {
					const existing = await tx.get(boxes, { box });
					if (existing !== undefined) tx.update(boxes, { box }, { facts });
					return null;
				}, ctx),
			boxOfThing: async ({ thing }, ctx) => (await queries.ofThing.page({ thing }, 1, ctx)).items[0] ?? null,
			boxOfSession: async ({ session }, ctx) => (await queries.ofSession.page({ session }, 1, ctx)).items[0] ?? null,
			all: async (ctx) => {
				const rows: SandboxRow[] = [];
				let after: string | undefined;
				for (;;) {
					const page = await queries.all.page({}, 100, ctx, after === undefined ? {} : { after });
					rows.push(...page.items);
					if (page.next === undefined) return rows;
					after = page.next;
				}
			},
			forgetSession: ({ session }, ctx) =>
				self.tx(async (tx) => {
					tx.deleteWhere(boxes, (row) => eq(row.session, session));
					tx.deleteWhere(starts, (row) => eq(row.session, session));
					return null;
				}, ctx),
		};
	});
}

/** A stored start row as the table holds it: its provider is a string until it is read back as a `Provider`. */
type StoredStart = {
	readonly session: SessionId;
	readonly key: string;
	readonly name: string;
	readonly provider: string;
	readonly box: string;
	readonly thing: string;
	readonly moved: boolean;
	readonly workspace: string;
	readonly repo_dir: string;
	readonly commit: string;
	readonly sync_error: string;
};

/** A stored start row as `SandboxStore` gives it: its provider was checked when it was written. */
function rowOf(row: StoredStart): StartRow {
	return {
		session: row.session,
		key: row.key,
		name: row.name,
		provider: row.provider as Provider,
		box: row.box,
		thing: row.thing,
		moved: row.moved,
		workspace: row.workspace,
		repoDir: row.repo_dir,
		commit: row.commit,
		syncError: row.sync_error,
	};
}
