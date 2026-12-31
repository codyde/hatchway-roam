// What code each session's sandbox starts with, asked for before the sandbox is made and settled once it is. A table of
// its own beside the starts, so stores of earlier versions stay as they are. It checks no caller: the service writes it.

import {
	bool,
	eq,
	type FacetHost,
	method,
	nul,
	obj,
	type PiRoamPrincipal,
	SessionId,
	type Static,
	str,
	union,
} from "@earendil-works/pi-roam/v1";
import { sandboxesPlugin } from "./plugin.ts";

/** `branch` of `repo`, worked on in `path` of it; an empty `repo`: none. `done` once it came, or `error` says why not. */
export const Code = obj({
	session: SessionId,
	repo: str(),
	branch: str(),
	path: str(),
	folder: str(),
	commit: str(),
	error: str(),
	done: bool(),
});
export type Code = Static<typeof Code>;

const Codes = sandboxesPlugin.table("codes", {
	version: 1,
	columns: {
		session: SessionId,
		repo: str(),
		branch: str(),
		path: str(),
		folder: str(),
		commit: str(),
		error: str(),
		done: bool(),
	},
	key: ["session"],
});

export const CodeStore = sandboxesPlugin.local("codes-store", {
	version: 1,
	params: {},
	members: {
		get: method(obj({ session: SessionId }), union([Code, nul()])),
		set: method(Code, nul()),
		forget: method(obj({ session: SessionId }), nul()),
	},
});

export function serveCodeStore(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(CodeStore, (_params, self) => {
		const codes = self.table(Codes);
		return {
			get: ({ session }, ctx) =>
				self.tx(async (tx): Promise<Code | null> => (await tx.get(codes, { session })) ?? null, ctx),
			set: (code, ctx) =>
				self.tx(async (tx) => {
					tx.put(codes, code);
					return null;
				}, ctx),
			forget: ({ session }, ctx) =>
				self.tx(async (tx) => {
					tx.deleteWhere(codes, (row) => eq(row.session, session));
					return null;
				}, ctx),
		};
	});
}
