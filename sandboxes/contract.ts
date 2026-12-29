// The plugin's kinds: `NewSandbox`, the machine a session is started on to get a sandbox of its own, and `Sandbox`, that
// sandbox, a machine living in its session. See docs/design.md. Data only: every facet imports it.

import {
	bool,
	editor,
	type IdOf,
	int,
	method,
	nul,
	obj,
	oneOf,
	type Static,
	str,
	union,
} from "@earendil-works/pi-roam/v1";
import { Machine } from "@earendil-works/pi-roam/v1/environments";
import { messages } from "./messages.ts";
import { sandboxesPlugin } from "./plugin.ts";

/**
 * "New sandbox": one per Pi, in Global. It is no computer: a session started on it gets a new sandbox at its agents'
 * first use, and moves onto it. `account` is the Hatchway login this Mac is signed in as (`null`: none).
 */
export const NewSandbox = sandboxesPlugin.thing("new", {
	implements: Machine,
	version: 1,
	seed: { name: "New sandbox", input: {} },
	input: obj({}),
	state: { account: union([str(), nul()]) },
	ticks: {},
});
export type NewSandboxId = IdOf<typeof NewSandbox>;
export const NewSandboxId = str<NewSandboxId>();

/** How a sandbox stands at the hub: `gone` once deleted there, `unknown` while the hub can't be asked. */
export const BoxState = oneOf("running", "napping", "stopped", "starting", "gone", "unknown");
export type BoxState = Static<typeof BoxState>;

/** What the hub says of a sandbox: its size, the runner it lives on, and whether that runner is online. */
export const BoxFacts = obj({
	state: BoxState,
	vcpus: int(),
	memMib: int(),
	runner: str(),
	online: bool(),
});
export type BoxFacts = Static<typeof BoxFacts>;

/**
 * A session's own sandbox. Made by this plugin only, in the session, so sharing the session shares this sandbox and
 * nothing else of the account. Deleting the thing (or its session) leaves the sandbox at the hub, napping: `remove`
 * deletes it there.
 */
export const Sandbox = sandboxesPlugin.thing("sandbox", {
	implements: Machine,
	version: 1,
	input: obj({ box: str({ min: 1, max: 100 }) }),
	state: { box: str(), facts: BoxFacts },
	methods: {
		/** Suspends it now, memory and processes kept. */
		nap: method(obj({}), nul()),
		/** Wakes it without waiting for the next use. */
		wake: method(obj({}), nul()),
		/** Deletes it at the hub, into the hub's trash where it has one. */
		remove: method(obj({}), nul()),
	},
	ticks: {
		edit: {
			label: messages.message("tickEdit"),
			for: "people",
			gives: ["box", "facts", "nap", "wake", "remove"],
			atLeast: editor,
		},
	},
});
export type SandboxId = IdOf<typeof Sandbox>;
export const SandboxId = str<SandboxId>();
