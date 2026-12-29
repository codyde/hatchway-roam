// The plugin's texts people read. Plain, short, sentence case.

import { sandboxesPlugin } from "./plugin.ts";

export const messages = sandboxesPlugin.messages({
	en: {
		newKind: "New sandbox",
		sandboxKind: "Sandbox",
		tickEdit: "Manage the sandbox",
		signedOut: "This Mac isn't signed in to Hatchway. Run hatchway login, or sign in with Hatchway Desktop.",
		notAgent: "Only this session's agents use its sandbox.",

		// New sandbox's Settings.
		newAbout: "A session you start here gets a sandbox of its own at its first message.",
		newAccount: "Hatchway account",
		newSignedIn: (account: string) => `Signed in as ${account}`,
		newSignedOut: "Not signed in",
		useForNewSessions: "Use for new sessions",
		useForNewSessionsLine: "New sessions you start here work in a new sandbox.",
		useForNewSessionsOff: "New sessions you start here work where the Session defaults say.",
		sessionDefaults: "Session defaults",
		sessionDefaultsNote: "The model, folder and sharing new sessions start with are in the Session defaults.",
		sessionDefaultsByEditors: "Only someone who may edit the Session defaults can change this.",

		// Sandbox's Settings.
		sandboxState: "State",
		stateRunning: "Running",
		stateNapping: "Napping",
		stateStopped: "Stopped",
		stateStarting: "Starting",
		stateGone: "Deleted at Hatchway",
		stateUnknown: "Can't reach Hatchway",
		sandboxSize: "Size",
		sandboxSizeValue: (vcpus: number, memMib: number) =>
			`${vcpus} vCPU${vcpus === 1 ? "" : "s"} · ${memMib % 1024 === 0 ? `${memMib / 1024} GB` : `${memMib} MB`} memory`,
		sandboxRunner: "Runner",
		sandboxRunnerOffline: (runner: string) => `${runner} · offline`,
		nap: "Nap",
		wake: "Wake",
		deleteSandbox: "Delete sandbox",
		deleteSandboxLine: "Deletes it at Hatchway for good.",
		deleteSandboxTitle: "Delete this sandbox?",
		deleteSandboxText:
			"It is deleted at Hatchway, with its files, its processes and everything installed in it. This can't be undone.",
		deleteSandboxAct: "Delete",
		site: "Your sandboxes at hatchway.run",

		// The start screen's switch.
		switchOn: "Sessions you start here get their own sandbox",
		switchOff: "Start in a new Hatchway sandbox",

		// The sandbox frame around a session's message box.
		frameLabel: (name: string) => `sandbox · ${name}`,
	},
});
