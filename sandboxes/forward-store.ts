// The previews' own store: one row per forward (private preview) of a sandbox, what the hub's public exposure of it
// is, its proxy and any open request asking a person to make it public. One row per machine and port: a forward is
// identified by its machine's Sandbox thing id and a short id its carrier makes from the port (`p3000`).

import {
	and,
	arr,
	bool,
	type Ctx,
	eq,
	type FacetHost,
	int,
	json,
	method,
	nul,
	obj,
	type PiRoamPrincipal,
	queries,
	query,
	SessionId,
	str,
	union,
} from "@earendil-works/pi-roam/v1";
import { Opened } from "@earendil-works/pi-roam/v1/ports";
import { sandboxesPlugin } from "./plugin.ts";

type PiRoamPrincipalCtx = Ctx<PiRoamPrincipal>;

/** One stored forward. See the file's head. */
export const ForwardRow = obj({
	/** The Sandbox thing whose box it carries to. */
	machine: str(),
	/** The box's id at the hub. */
	box: str(),
	/** The carrier's id: `p<port>`. */
	forward: str(),
	session: SessionId,
	port: int(),
	name: str(),
	public: bool(),
	/** The public address while public, else `null`. */
	publicUrl: union([str(), nul()]),
	/** The hub exposure's id ("" while private). */
	exposure: str(),
	/** The local proxy's port (0 until it listens). */
	proxyPort: int(),
	/** How it was opened: by a person, or by a session's agents. */
	opened: union([Opened, nul()]),
	/** The request asking a person to make it public ("" while none is open). */
	request: str(),
	/** Set while its session is archived: no proxy, no public link. */
	archived: bool(),
});
export type ForwardRow = {
	readonly machine: string;
	readonly box: string;
	readonly forward: string;
	readonly session: SessionId;
	readonly port: number;
	readonly name: string;
	readonly public: boolean;
	readonly publicUrl: string | null;
	readonly exposure: string;
	readonly proxyPort: number;
	readonly opened: Opened | null;
	readonly request: string;
	readonly archived: boolean;
};

/** One row per forward of a sandbox, by machine and forward id. */
const Forwards = sandboxesPlugin.table("forwards", {
	version: 1,
	columns: {
		machine: str(),
		box: str(),
		forward: str(),
		session: SessionId,
		port: int(),
		name: str(),
		public: bool(),
		publicUrl: json(union([str(), nul()]), { version: 1 }),
		exposure: str(),
		proxyPort: int(),
		opened: json(union([Opened, nul()]), { version: 1 }),
		request: str(),
		archived: bool(),
	},
	key: ["machine", "forward"],
	indexes: { by_session: ["session", "machine", "forward"] },
});

/** The forwards: live lists by machine and session, and whole-row writes. */
export const ForwardStore = sandboxesPlugin.local("forwards", {
	version: 1,
	params: {},
	members: {
		/** Forward rows, by port within a machine. */
		rows: queries(ForwardRow, {
			all: obj({}),
			ofMachine: obj({ machine: str() }),
			ofSession: obj({ session: SessionId }),
			ofKey: obj({ machine: str(), forward: str() }),
		}),
		/** Every forward, by machine then port. */
		all: method(obj({}), arr(ForwardRow)),
		/** Sandbox thing `machine`'s forwards, by port. */
		ofMachine: method(obj({ machine: str() }), arr(ForwardRow)),
		/** Session `session`'s forwards, by machine then port. */
		ofSession: method(obj({ session: SessionId }), arr(ForwardRow)),
		/** One forward, or none. */
		get: method(obj({ machine: str(), forward: str() }), union([ForwardRow, nul()])),
		/** Writes the whole row (makes it or replaces it). */
		put: method(
			obj({
				machine: str(),
				box: str(),
				forward: str(),
				session: SessionId,
				port: int(),
				name: str(),
				public: bool(),
				publicUrl: union([str(), nul()]),
				exposure: str(),
				proxyPort: int(),
				opened: union([Opened, nul()]),
				request: str(),
				archived: bool(),
			}),
			nul(),
		),
		/** Removes one forward. */
		remove: method(obj({ machine: str(), forward: str() }), nul()),
		/** Removes every forward of session `session`. */
		removeSession: method(obj({ session: SessionId }), nul()),
	},
});

/** Serves `ForwardStore` on `host`. */
export function serveForwardStore(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(ForwardStore, (_params, self) => {
		const table = self.table(Forwards);
		const rows = self.queries(
			table,
			{
				map: (row): ForwardRow => ({
					machine: row.machine,
					box: row.box,
					forward: row.forward,
					session: row.session,
					port: row.port,
					name: row.name,
					public: row.public,
					publicUrl: row.publicUrl ?? null,
					exposure: row.exposure,
					proxyPort: row.proxyPort,
					opened: row.opened ?? null,
					request: row.request,
					archived: row.archived,
				}),
				reads: [
					"machine",
					"box",
					"forward",
					"session",
					"port",
					"name",
					"public",
					"publicUrl",
					"exposure",
					"proxyPort",
					"opened",
					"request",
					"archived",
				],
			},
			{
				all: (_args: Record<never, never>) => query(Forwards).orderBy((row) => row.machine),
				ofMachine: ({ machine }: { machine: string }) => query(Forwards).where((row) => eq(row.machine, machine)),
				ofSession: ({ session }: { session: SessionId }) =>
					query(Forwards).where((row) => eq(row.session, session)),
				ofKey: ({ machine, forward }: { machine: string; forward: string }) =>
					query(Forwards).where((row) => and(eq(row.machine, machine), eq(row.forward, forward))),
			},
		);
		const rowsOf = async (
			read: {
				page: (
					args: never,
					limit: number,
					ctx: PiRoamPrincipalCtx,
					options: { after?: string },
				) => Promise<{ items: ForwardRow[]; next?: string }>;
			},
			args: never,
			ctx: PiRoamPrincipalCtx,
		): Promise<ForwardRow[]> => {
			const rows: ForwardRow[] = [];
			let after: string | undefined;
			for (;;) {
				const page = await read.page(args, 200, ctx, after === undefined ? {} : { after });
				rows.push(...page.items);
				if (page.next === undefined) return rows;
				after = page.next;
			}
		};
		return {
			rows,
			all: (_args, ctx) => rowsOf(rows.all as never, {} as never, ctx),
			ofMachine: ({ machine }, ctx) => rowsOf(rows.ofMachine as never, { machine } as never, ctx),
			ofSession: ({ session }, ctx) => rowsOf(rows.ofSession as never, { session } as never, ctx),
			get: ({ machine, forward }, ctx) =>
				self.tx(async (tx) => {
					const found = await tx.get(table, { machine, forward });
					if (found === undefined) return null;
					return {
						machine: found.machine,
						box: found.box,
						forward: found.forward,
						session: found.session,
						port: found.port,
						name: found.name,
						public: found.public,
						publicUrl: found.publicUrl ?? null,
						exposure: found.exposure,
						proxyPort: found.proxyPort,
						opened: found.opened ?? null,
						request: found.request,
						archived: found.archived,
					} satisfies ForwardRow;
				}, ctx),
			put: (row, ctx) =>
				self.tx(async (tx) => {
					tx.put(table, row);
					return null;
				}, ctx),
			remove: ({ machine, forward }, ctx) =>
				self.tx(async (tx) => {
					tx.deleteWhere(table, (row) => and(eq(row.machine, machine), eq(row.forward, forward)));
					return null;
				}, ctx),
			removeSession: ({ session }, ctx) =>
				self.tx(async (tx) => {
					tx.deleteWhere(table, (row) => eq(row.session, session));
					return null;
				}, ctx),
		};
	});
}
