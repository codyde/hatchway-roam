// New sandbox on the server: its kind's object (the Hatchway login and so its status, unavailable while signed out)
// and its connector (`MachineHosts`), which answers a pretend file system of folders only so a session can start here.
// NewRailwaySandbox is served by the same code with `provider: "railway"` and the Railway account as its login.

import type { Context, FacetHost, FolderPath, KindName, PiRoamPrincipal } from "@earendil-works/pi-roam/v1";
import { thingServer } from "@earendil-works/pi-roam/v1/server";
import type { MachineConnection, MachineConnector, MachineHost } from "@earendil-works/pi-roam/v1/server/environments";
import { type NewRailwaySandbox, NewSandbox } from "./contract.ts";
import type { Hub } from "./hub.ts";
import { PretendEnv } from "./pretend-files.ts";

/** How often a New sandbox thing asks the hub which login this Mac is signed in as. */
const ACCOUNT_POLL_MS = 30_000;

/** A New sandbox kind: the Hatchway one, or the Railway one. */
export type NewSandboxKind = typeof NewSandbox | typeof NewRailwaySandbox;

/** What `serveNewSandbox` serves: the kind and how to ask the hub for its account (`null`: signed out). */
export type NewSandboxOptions = {
	readonly kind: NewSandboxKind;
	readonly account: (context: Context) => Promise<string | null>;
};

/** Serves the New sandbox kind on `host`: its `account` and Machine `status`, read from `hub`. */
export function serveNewSandbox(
	host: FacetHost<PiRoamPrincipal>,
	hub: Hub,
	options: NewSandboxOptions = { kind: NewSandbox, account: (ctx) => hub.account(ctx) },
): void {
	// The two kinds have the same shape; the contract carries its own name at runtime.
	thingServer(host, options.kind as typeof NewSandbox, {
		implement: ({ self }) => {
			const login = self.writable<string | null>(null);
			// The hub has no sign-in event: ask again while anyone holds the thing.
			self.open(
				async (ctx) => {
					let stopped = false;
					let timer: ReturnType<typeof setTimeout> | undefined;
					const tick = async (): Promise<void> => {
						if (stopped) return;
						try {
							const next = await options.account(ctx);
							if (!stopped && login.value !== next) login.set(next);
						} catch {
							// The hub couldn't be asked: keep the last login it gave.
						}
						if (!stopped) timer = setTimeout(() => void tick(), ACCOUNT_POLL_MS);
					};
					void tick();
					return {
						stop: () => {
							stopped = true;
							if (timer !== undefined) clearTimeout(timer);
						},
					};
				},
				(opened) => opened.stop(),
			);
			const account = self.derive([login], ([value]) => value);
			return {
				account,
				status: self.derive([login], ([value]) => (value === null ? "unavailable" : "ready")),
			};
		},
	});
}

/** Where New sandbox's pretend home is: a full path of a machine that has no disk until the session's sandbox exists. */
const PRETEND_HOME = "/root" as FolderPath;

/** Why a request from New sandbox fails: nothing at the hub exists yet. */
const NO_NETWORK = "New sandbox has no network until a session starts.";

/** A New sandbox kind's connector: a pretend file system of folders only, nothing made at the hub. */
export function newSandboxConnector(kind: KindName = NewSandbox.name): MachineConnector {
	// One pretend file system for the connector's life: folders a session make created are known to later reaches.
	const env = new PretendEnv();
	const fetch: MachineHost["fetch"] = async () => {
		throw new Error(NO_NETWORK);
	};
	const host: MachineHost = {
		env,
		home: PRETEND_HOME,
		hidden: [],
		platform: "posix",
		// `scratchRootOf` puts scratch folders beside this: `/scratch`, as a session's start folder here.
		uploads: "/uploads",
		fetch,
	};
	const connection: MachineConnection = { host, close: () => {} };
	return { kind, connect: async () => connection };
}
