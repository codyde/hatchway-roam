// The plugin's texts people read. Plain, short, sentence case.

import { sandboxesPlugin } from "./plugin.ts";

export const messages = sandboxesPlugin.messages({
	en: {
		newKind: "New sandbox",
		railwayKind: "Railway sandbox",
		workspaceKind: "Hatchway workspace",
		tickWorkspaceEdit: "Rebuild the workspace",
		machineKind: "Connected computer",
		sandboxKind: "Sandbox",
		tickEdit: "Manage the sandbox",
		signedOut: "This Mac isn't signed in to Hatchway. Run hatchway login, or sign in with Hatchway Desktop.",
		notAgent: "Only this session's agents use its sandbox.",

		// Where a session runs: the start screen's dropdown.
		thisPi: "This Pi",
		whereHatchway: "Hatchway",
		whereRailway: "Railway",
		whereConnected: "Connected",
		whereNewSandbox: "New sandbox",
		whereNewSandboxLine: "A new sandbox for this session",
		whereOffline: "Offline",
		whereRailwayNotLinked: "Railway isn't connected: connect it at hatchway.run",
		whereSignedOut: "Not signed in to Hatchway",

		// New sandbox's and Railway sandbox's Settings.
		newAbout: "A session you start here gets a sandbox of its own at its first message.",
		newAccount: "Hatchway account",
		newSignedIn: (account: string) => `Signed in as ${account}`,
		newSignedOut: "Not signed in",
		railwayAbout:
			"A session you start here gets a sandbox of its own in your Railway workspace at its first message.",
		railwayAccount: "Railway account",
		railwayLinked: (account: string) => `Linked as ${account}`,
		railwayNotLinked: "Not linked",
		railwayConnect: "Connect Railway at hatchway.run to make sandboxes in your Railway workspace.",
		useForNewSessions: "Use for new sessions",
		useForNewSessionsLine: "New sessions you start here work in a new sandbox.",
		useForNewSessionsRailwayLine: "New sessions you start here work in a new Railway sandbox.",
		useForNewSessionsOff: "New sessions you start here work where the Session defaults say.",
		sessionDefaults: "Session defaults",
		sessionDefaultsNote: "The model, folder and sharing new sessions start with are in the Session defaults.",
		sessionDefaultsByEditors: "Only someone who may edit the Session defaults can change this.",

		// Connected computer's Settings.
		machineAbout: "This computer is connected at Hatchway.",
		machinePlatform: "Platform",
		machineVersion: "Hatchway version",
		machineState: "Status",
		machineOnline: "Online",
		machineOffline: "Offline",
		machineLine: "Sessions work directly on that computer as its user.",
		useForNewMachineLine: "New sessions you start here work on this computer.",
		machineSite: "Your computers at hatchway.run",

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

		// A workspace's Settings and the dropdown's From a workspace group.
		whereFromWorkspace: "From a workspace",
		workspaceAbout:
			"A session started here gets a sandbox that is a copy of this workspace, in its repository folder.",
		workspaceRepo: "Repository",
		workspaceState: "State",
		workspaceBuilding: "Building",
		workspaceReady: "Ready",
		workspaceRebuilding: "Rebuilding",
		workspaceFailed: "Failed",
		workspaceDeleting: "Deleting",
		workspaceBuildingWhy: (step: string) => (step === "" ? "Building" : `Building · ${step}`),
		workspaceFailedWhy: (error: string) => (error === "" ? "Failed" : `Failed: ${error}`),
		workspaceDeletingWhy: "Deleting",
		workspaceNotReady: "Not ready yet",
		workspaceBuilt: "Built",
		workspaceBuiltAt: (when: string) => `Built ${when}`,
		workspaceNotBuilt: "Not built yet",
		workspaceBehind: "Commits behind",
		workspaceBehindCount: (count: number) => `${count} commit${count === 1 ? "" : "s"} behind`,
		workspaceUpToDate: "Up to date",
		workspaceBehindUnknown: "Not checked",
		workspaceChanged: "Settings changed since the last build.",
		workspaceOldServes: "The old template still serves sandboxes.",
		workspaceRebuild: "Rebuild",
		workspaceRebuildLine: "Builds a new template from the current settings.",
		workspaceRebuildTitle: "Rebuild this workspace?",
		workspaceRebuildText:
			"A new template is built from the current settings. The old template keeps serving sandboxes until the new one is ready.",
		workspaceRebuildAct: "Rebuild",
		workspaceNewProject: "New project from this workspace",
		workspaceSite: "This workspace at hatchway.run",

		// The frame around a session's message box.
		frameLabel: (name: string) => `sandbox · ${name}`,
		frameMachine: (name: string) => `machine · ${name}`,
	},
});
