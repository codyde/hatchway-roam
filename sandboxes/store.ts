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

/** One row per session starting a sandbox: its provider, idempotency key and name, its box and Sandbox thing once known. */
const Starts = evolveTable(StartsV1, (t) => t.add("provider", str({ default: "hatchway" })));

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
			start: ({ session, key, name, provider }, ctx) =>
				self.tx(async (tx) => {
					const found = await tx.get(starts, { session });
					if (found !== undefined) return rowOf(found);
					const row = { session, key, name, provider, box: "", thing: "", moved: false };
					tx.put(starts, row);
					return row;
				}, ctx),
			startOf: ({ session }, ctx) =>
				self.tx(async (tx) => {
					const found = await tx.get(starts, { session });
					return found === undefined ? null : rowOf(found);
				}, ctx),
			setBox: ({ session, box, name, facts }, ctx) =>
				self.tx(async (tx) => {
					const start = await tx.get(starts, { session });
					if (start === undefined) return null;
					if (start.box !== box || start.name !== name) tx.update(starts, { session }, { box, name });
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
	};
}
