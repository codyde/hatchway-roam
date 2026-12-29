// The names the plugin's own facets share: its store, its server service, the holder's Work follow and the worker's
// remote. Not its public API: its contract files are contract.ts and hub.ts.

import {
	arr,
	bool,
	FolderPath,
	lit,
	method,
	nul,
	obj,
	queries,
	Server,
	SessionId,
	str,
	union,
	WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { BoxFacts, SandboxId } from "./contract.ts";
import { sandboxesPlugin } from "./plugin.ts";

/** What the agent reads when its session's sandbox was deleted at the hub: no new one is made for it. */
export const GONE_MESSAGE = "This session's sandbox was deleted at Hatchway";

/** The hub cannot be asked about a sandbox: its state is unknown until it answers again. */
export const UNKNOWN_FACTS: BoxFacts = {
	state: "unknown",
	vcpus: 0,
	memMib: 0,
	runner: "",
	online: false,
};

/** What a sandbox's facts become once the hub says it is gone. */
export function goneFacts(previous: BoxFacts | undefined): BoxFacts {
	return previous === undefined
		? { state: "gone", vcpus: 0, memMib: 0, runner: "", online: false }
		: { ...previous, state: "gone", online: false };
}

/** What the worker's connection and the server's own connection need to reach a sandbox: the relay's socket and ticket. */
export const RelayTarget = obj({ socket: str(), ticket: str() });
export type RelayTarget = { readonly socket: string; readonly ticket: string };

/** Who holds a sandbox's target: the server itself, or a session's agent working in its session. */
export const RelayHolder = union([
	obj({ kind: lit("server") }),
	obj({ kind: lit("agent"), workspace: WorkspaceId, session: SessionId }),
]);
export type RelayHolder =
	| { readonly kind: "server" }
	| { readonly kind: "agent"; readonly workspace: WorkspaceId; readonly session: SessionId };

/** What `ensure` answers the worker: the Sandbox thing and the folder the session works in there. */
export const EnsureAnswer = obj({ sandbox: SandboxId, folder: FolderPath });
export type EnsureAnswer = { readonly sandbox: SandboxId; readonly folder: FolderPath };

/** One sandbox row of the store. `thing` is empty until its Sandbox thing is made. */
export const SandboxRow = obj({
	box: str(),
	name: str(),
	session: SessionId,
	thing: str(),
	facts: BoxFacts,
});
export type SandboxRow = {
	readonly box: string;
	readonly name: string;
	readonly session: SessionId;
	readonly thing: string;
	readonly facts: BoxFacts;
};

/** One session's start row: its idempotency key and name (stored before asking), its box and thing once known. */
export const StartRow = obj({
	session: SessionId,
	key: str(),
	name: str(),
	box: str(),
	thing: str(),
	moved: bool(),
});
export type StartRow = {
	readonly session: SessionId;
	readonly key: string;
	readonly name: string;
	readonly box: string;
	readonly thing: string;
	readonly moved: boolean;
};

/** The plugin's store: one table per sandbox and per session's start, and every read and write on them. */
export const SandboxStore = sandboxesPlugin.local("store", {
	version: 1,
	params: {},
	members: {
		/** Sandbox rows by the Sandbox thing or by the session it belongs to. */
		boxes: queries(SandboxRow, {
			ofThing: obj({ thing: SandboxId }),
			ofSession: obj({ session: SessionId }),
			all: obj({}),
		}),
		/** Session `session`'s start row, made new with `key` and `name` when it has none. */
		start: method(obj({ session: SessionId, key: str(), name: str() }), StartRow),
		/** Session `session`'s start row, or none yet. */
		startOf: method(obj({ session: SessionId }), union([StartRow, nul()])),
		/** Records the hub's box for session `session`, adding the sandbox row (its thing empty until made). */
		setBox: method(obj({ session: SessionId, box: str(), name: str(), facts: BoxFacts }), nul()),
		/** Records the Sandbox thing made for session `session`. */
		setThing: method(obj({ session: SessionId, thing: SandboxId }), nul()),
		/** Records that the session's main conversation and default moved onto its sandbox. */
		setMoved: method(obj({ session: SessionId }), nul()),
		/** Replaces box `box`'s facts, when its row exists. */
		setFacts: method(obj({ box: str(), facts: BoxFacts }), nul()),
		/** The sandbox row of Sandbox thing `thing`, or none. */
		boxOfThing: method(obj({ thing: SandboxId }), union([SandboxRow, nul()])),
		/** The sandbox row of session `session`, or none. */
		boxOfSession: method(obj({ session: SessionId }), union([SandboxRow, nul()])),
		/** Every sandbox row, in box id order. */
		all: method(undefined, arr(SandboxRow)),
		/** Removes session `session`'s start row and sandbox rows: its session is gone for good. */
		forgetSession: method(obj({ session: SessionId }), nul()),
	},
});

/** The server's one object for its sandboxes: ensure, targets, reaching, and the hub's actions on a box. */
export const SandboxService = sandboxesPlugin.local("service", {
	version: 1,
	params: {},
	members: {
		/** Session `session`'s sandbox, made once; `folder` is where the session works in it. */
		ensure: method(obj({ session: SessionId }), EnsureAnswer),
		/** The relay target of Sandbox thing `machine` for `holder`. */
		target: method(obj({ machine: SandboxId, holder: RelayHolder }), RelayTarget),
		/** Checks Sandbox thing `thing`'s box at the hub (refusing a gone one) and answers its id and name. */
		reach: method(obj({ thing: SandboxId }), obj({ box: str(), name: str() })),
		/** Reads Sandbox thing `thing`'s box at the hub and keeps its facts. */
		refresh: method(obj({ thing: SandboxId })),
		/** Suspends the sandbox now, memory and processes kept. */
		nap: method(obj({ thing: SandboxId })),
		/** Wakes the sandbox without waiting for the next use. */
		wake: method(obj({ thing: SandboxId })),
		/** Deletes the sandbox at the hub. */
		remove: method(obj({ thing: SandboxId })),
		/** The Sandbox thing `thing` was deleted: close its connections and leave its box napping. */
		thingGone: method(obj({ thing: SandboxId })),
		/** Session `session` is gone for good: leave its box napping and forget its rows and tickets. */
		forgetSession: method(obj({ session: SessionId })),
	},
});

/**
 * `SandboxHolder { workspace, machine, session }`: whether the session's agents hold Work on its Sandbox thing `machine`
 * now, live. What the relay checks at each channel it opens, and follows to close them when Work goes.
 */
export const SandboxHolder = sandboxesPlugin.local("holder", {
	version: 1,
	params: { workspace: WorkspaceId, machine: SandboxId, session: SessionId },
	members: { works: bool() },
});

/**
 * `SessionSandbox { session }`: a session's worker's way to its sandbox: `ensure` makes or finds the session's one
 * sandbox and its folder, `target` answers the relay target of a Sandbox thing of the session.
 */
export const SessionSandbox = sandboxesPlugin.remote("session-sandbox", {
	version: 1,
	params: { session: SessionId },
	hostAddress: () => Server(),
	admission: obj({}),
	methods: {
		ensure: method(undefined, EnsureAnswer),
		target: method(obj({ machine: SandboxId }), RelayTarget),
	},
});

/** The file namespace of Sandbox thing `machine`'s environments (`FileSystem.id`): the same on the server and workers. */
export function filesOf(machine: SandboxId): string {
	return `hatchway-sandboxes:${machine}`;
}
