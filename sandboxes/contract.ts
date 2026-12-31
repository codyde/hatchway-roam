// The plugin's kinds: `NewSandbox` and `NewRailwaySandbox`, the machines a session is started on to get a sandbox of its own; `Sandbox`, that
// sandbox, a machine living in its session; and `ConnectedMachine`, one of the account's own computers. See docs/design.md. Data only: every facet imports it.

import {
	arr,
	bool,
	editor,
	type IdOf,
	int,
	method,
	nul,
	obj,
	oneOf,
	Server,
	type Static,
	str,
	union,
	WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { Machine } from "@earendil-works/pi-roam/v1/environments";
import { ModelProvider } from "@earendil-works/pi-roam/v1/providers";
import { ModelChoiceOrNull } from "@earendil-works/pi-roam/v1/sessions";
import { messages } from "./messages.ts";
import { sandboxesPlugin } from "./plugin.ts";

/**
 * "Hatchway" among the machines: one per Pi, in Global. It is no computer: a session started on it gets a new sandbox at its agents'
 * first use, and moves onto it. `account` is the Hatchway login this Mac is signed in as (`null`: none).
 */
export const NewSandbox = sandboxesPlugin.thing("new", {
	implements: Machine,
	version: 1,
	seed: { name: "Hatchway", input: {} },
	input: obj({}),
	state: { account: union([str(), nul()]) },
	ticks: {},
});
export type NewSandboxId = IdOf<typeof NewSandbox>;
export const NewSandboxId = str<NewSandboxId>();

/**
 * As `NewSandbox`, for a sandbox in the person's own Railway workspace. `account` is the Railway account linked at the
 * hub (`null`: none, or signed out of Hatchway).
 */
export const NewRailwaySandbox = sandboxesPlugin.thing("new-railway", {
	implements: Machine,
	version: 1,
	seed: { name: "Hatchway on Railway", input: {} },
	input: obj({}),
	state: { account: union([str(), nul()]) },
	ticks: {},
});
export type NewRailwaySandboxId = IdOf<typeof NewRailwaySandbox>;
export const NewRailwaySandboxId = str<NewRailwaySandboxId>();

/** Where a new sandbox is made. */
export const Provider = oneOf("hatchway", "railway");
export type Provider = Static<typeof Provider>;

/**
 * One of the account's connected computers (`hatchway add`), reached through the hub. Made by this plugin's sync only, in
 * Global, keyed by the hub's id; it goes when the computer is disconnected at Hatchway. Sessions work on the computer
 * itself: nothing is made for them and nothing naps.
 */
export const ConnectedMachine = sandboxesPlugin.thing("machine", {
	implements: Machine,
	version: 1,
	input: obj({ machine: str({ min: 1, max: 100 }) }),
	state: { platform: str(), version: str(), online: bool() },
	ticks: {},
});
export type ConnectedMachineId = IdOf<typeof ConnectedMachine>;
export const ConnectedMachineId = str<ConnectedMachineId>();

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

/** How a workspace stands at the hub, as this plugin keeps it: building its first template, ready, rebuilding, failed, or going. */
export const WorkspaceState = oneOf("provisioning", "ready", "refreshing", "failed", "deleting");
export type WorkspaceState = Static<typeof WorkspaceState>;

/** The fields of a workspace's facts: what it is and how its template stands. */
export const WorkspaceFactsFields = {
	/** The hub's id of the workspace. */
	workspace: str(),
	description: str(),
	/** The primary repository (`owner/name`). */
	repo: str(),
	/** Every repository of the workspace, the primary first. */
	repos: arr(str()),
	/** Where the repository is in a sandbox (`/root/work/<repo name>`). */
	repoDir: str(),
	/** Where the build wrote its notes for agents (`/root/work/AGENTS.md`). */
	notesPath: str(),
	phase: WorkspaceState,
	/** Whether a finished template exists to copy sandboxes from (the old one still serves while a rebuild runs). */
	ready: bool(),
	/** Why the last build failed; empty when it didn't. */
	error: str(),
	/** The build step under way now, or empty. */
	step: str(),
	/** How many commits the template is behind its branch; -1 when the hub doesn't know. */
	behind: int(),
	/** Whether the settings changed since the last build, so a rebuild would apply them. */
	rebuildNeeded: bool(),
	vcpus: int(),
	memMib: int(),
	diskMib: int(),
	/** When the template was built, in Unix seconds; 0 before a finished build. */
	builtAt: int(),
	/** The commit the template holds. */
	commit: str(),
};

/** What a workspace is and how its template stands: the hub's list row for it, kept by the sync. */
export const WorkspaceFacts = obj(WorkspaceFactsFields);
export type WorkspaceFacts = Static<typeof WorkspaceFacts>;

/**
 * A Hatchway workspace of the account: a project prepared once at Hatchway (cloned, installed, built), kept as a thing
 * in Global by this plugin's sync only, keyed by the hub's id. A session started on it gets a sandbox that is a copy of
 * its template, working in its repository folder. The old template keeps serving while a rebuild runs.
 */
export const Workspace = sandboxesPlugin.thing("workspace", {
	implements: Machine,
	version: 1,
	input: obj({ workspace: str({ min: 1, max: 100 }) }),
	state: WorkspaceFactsFields,
	methods: {
		/** Asks the hub to rebuild the template; the old one keeps serving until the new one is ready. */
		rebuild: method(obj({}), nul()),
	},
	ticks: {
		edit: {
			label: messages.message("tickWorkspaceEdit"),
			for: "people",
			gives: ["rebuild"],
			atLeast: editor,
		},
	},
});
export type WorkspaceThingId = IdOf<typeof Workspace>;
export const WorkspaceThingId = str<WorkspaceThingId>();

/** The Hatchway machine's one view: the start screen of a session at one of Hatchway's places. */
export const DraftId = sandboxesPlugin.view("new-session");

/** What of a Pi project's folder can start in a sandbox, and what stays behind. */
export const ProjectCode = obj({
	name: str(),
	/**
	 * Why its code can't come along: its folder can't be reached, it is no git repository, its repository isn't on
	 * GitHub, or this Mac's GitHub login can't read it.
	 */
	problem: oneOf("none", "folder", "git", "github", "access"),
	repo: str(),
	/** The branch the sandbox starts on. */
	branch: str(),
	/** The branch the folder is on; another than `branch` when GitHub doesn't have it. */
	here: str(),
	/** Where in the repository the folder is; empty at its top. */
	path: str(),
	uncommitted: int(),
	unpushed: int(),
});
export type ProjectCode = Static<typeof ProjectCode>;

/** Starting in a sandbox from a Pi project, for Pi's owners. */
export const Starts = sandboxesPlugin.remote("starts", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	methods: {
		look: method(obj({ workspace: WorkspaceId }), ProjectCode),
		/** Starts a session in the project at `provider`, with its code or empty; the session's workspace. */
		startFrom: method(
			obj({ workspace: WorkspaceId, provider: Provider, code: bool(), model: ModelChoiceOrNull }),
			WorkspaceId,
		),
	},
});

/** One sandbox of the account in Fleet. */
export const FleetItem = obj({
	box: str(),
	name: str(),
	facts: BoxFacts,
	provider: Provider,
	/** Whether a delete puts it in Hatchway's trash; else it is gone for good. */
	recoverable: bool(),
	/** The workspace whose template it is, or empty: its new sandboxes are copies of this one. */
	template: str(),
	/** Made from this plugin, here or in another Pi. */
	ours: bool(),
	/** Its Sandbox thing here, or empty. */
	thing: str<SandboxId>(),
	/** The session of this Pi that works on it. */
	session: union([WorkspaceId, nul()]),
	sessionName: str(),
});
export type FleetItem = Static<typeof FleetItem>;

/** How the last ask for the list went. */
export const FleetState = oneOf("waiting", "ok", "signed-out", "failed");
export type FleetState = Static<typeof FleetState>;

/** Every sandbox of the account, for Pi's owners only. */
export const Fleet = sandboxesPlugin.remote("fleet", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	state: { items: arr(FleetItem), asked: FleetState },
	methods: {
		nap: method(obj({ box: str() }), nul()),
		wake: method(obj({ box: str() }), nul()),
		remove: method(obj({ box: str() }), nul()),
	},
});

/**
 * The models of the account's Hatchway gateway, as a model provider: the managed ones, those of the account's ChatGPT
 * plan, and those its own computers run. Added by this Pi's owner where they should serve; every session below may
 * use them, guests' messages there included.
 */
export const HatchwayModels = sandboxesPlugin.thing("models", {
	implements: ModelProvider,
	version: 2,
	make: { atLeast: editor, for: "people" },
	ticks: {},
	input: obj({}),
});
export type HatchwayModelsId = IdOf<typeof HatchwayModels>;
