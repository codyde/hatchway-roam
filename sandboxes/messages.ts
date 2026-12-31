// The plugin's texts people read. Plain, short, sentence case.

import { sandboxesPlugin } from "./plugin.ts";

export const messages = sandboxesPlugin.messages({
	en: {
		newKind: "Hatchway",
		gatewayKind: "Hatchway",
		gatewayAbout:
			"Use the models of your Hatchway account here: the managed ones, your ChatGPT plan's, and those your own computers run.",
		gatewayWho:
			"Every session here can use them on your account, and so can guests in a session you share. A model on your own computer never switches to a paid one.",
		gatewaySignedIn: "Uses this Mac's Hatchway sign-in",
		gatewayUnlisted: "Hatchway's models can't be listed right now.",
		gatewayOwnerOnly: "Only this Pi's owner can add their Hatchway models.",
		railwayKind: "Hatchway on Railway",
		workspaceKind: "Hatchway workspace",
		tickWorkspaceEdit: "Rebuild the workspace",
		machineKind: "Connected computer",
		sandboxKind: "Sandbox",
		tickEdit: "Manage the sandbox",
		signedOut: "This Mac isn't signed in to Hatchway. Run hatchway login, or sign in with Hatchway Desktop.",
		notAgent: "Only this session's agents use its sandbox.",

		// The sidebar's group, and starting from a Pi project.
		railTitle: "Hatchway",
		railNew: "New sandbox session",
		railNewOnRailway: "New session on Railway",
		railWorkspaces: "Start from a workspace",
		railStartFrom: (name: string) => `New session on a copy of ${name}`,
		fleetTitle: "Fleet",
		fleetSandboxes: "Sandboxes",
		fleetAsleep: "Napping and stopped",
		fleetComputers: "Computers",
		fleetWaiting: "Asking Hatchway",
		fleetFailed: (why: string) => why,
		fleetStale: "Hatchway can't be reached right now",
		fleetEmpty: "No sandboxes",
		fleetNoSession: "No session",
		fleetElsewhere: "Not from Pi",
		fleetTemplateShort: "Template",
		fleetTemplateOf: (workspace: string) => `Template of ${workspace}`,
		fleetTemplate: (workspace: string) =>
			`This sandbox is the template of the workspace ${workspace}: new sandboxes are copies of it. Manage it at hatchway.run.`,
		fleetGone: "That sandbox isn't there anymore.",
		fleetMore: (name: string) => `More for ${name}`,
		fleetOpenSession: "Open its session",
		fleetSettings: "Settings",
		fleetStart: "New session here",
		fleetWake: "Wake",
		fleetNap: "Nap",
		fleetDelete: "Delete…",
		fleetDeleteTitle: (name: string) => `Delete ${name}?`,
		fleetDeleteText: (session: string, ours: boolean, recoverable: boolean) =>
			[
				session !== ""
					? `The session ${session} works on it.`
					: ours
						? ""
						: "It wasn't made from this Pi: Hatchway Desktop, the command line or an app you host may still use it.",
				"Its files, its processes and everything installed in it go with it.",
				recoverable ? "Hatchway keeps it in the trash for a while." : "This can't be undone.",
			]
				.filter((each) => each !== "")
				.join(" "),
		railSignedOut: "Not signed in to Hatchway",
		newSession: "New session",
		// The start screen of a session here.
		draftQuestion: "What do you want to do?",
		draftClosed: "The start screen closed before this message was sent.",
		draftOwners: "Only this Pi's owners start a project's session here.",
		draftNoModel: "Choose a model first.",
		draftNew: (project: string) =>
			project === "" ? "Work in a new Hatchway sandbox" : `Work on ${project} in a new Hatchway sandbox`,
		draftRailway: (project: string) =>
			project === ""
				? "Work in a new Hatchway sandbox on your Railway account"
				: `Work on ${project} in a new Hatchway sandbox on your Railway account`,
		draftWorkspace: (name: string) => `Work on a copy of ${name}`,
		draftComputer: (name: string) => `Work on ${name}, in a new folder`,
		startFrom: "New session on Hatchway",
		startTitle: (name: string) => `Work on ${name} in a Hatchway sandbox`,
		startLooking: "Looking at the project's code",
		startRepo: "Repository",
		startBranch: "Branch",
		startFolder: "Folder",
		startCode: "Start with this code",
		startCodeLine: "Off: the sandbox starts empty.",
		startOn: "Run on",
		startOnHatchway: "Hatchway",
		startOnRailway: "Your Railway account",
		startBranchElsewhere: (here: string, branch: string) =>
			`${here} isn't on GitHub yet, so the sandbox starts from ${branch}. Push it first to work on it there.`,
		startStays: (uncommitted: number, unpushed: number) => {
			const files = uncommitted === 0 ? "" : `${uncommitted} changed ${uncommitted === 1 ? "file" : "files"}`;
			const commits = unpushed === 0 ? "" : `${unpushed} unpushed ${unpushed === 1 ? "commit" : "commits"}`;
			const both = [files, commits].filter((each) => each !== "").join(" and ");
			return `${both} will stay on this computer. ${uncommitted === 0 ? "Push" : "Commit and push"} first to work on that there.`;
		},
		startNoFolder: "Its folder can't be reached now, so the sandbox starts empty.",
		startNoGit: "Its folder isn't a git repository, so the sandbox starts empty.",
		startNoGitHub: "Its repository isn't on GitHub, so the sandbox starts empty.",
		startNoAccess: (repo: string) =>
			`This Mac's GitHub login can't read ${repo}, so the sandbox starts empty. Run \`gh auth login\` in a terminal to change that.`,
		startAct: "Continue",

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
			`${vcpus} vCPU${vcpus === 1 ? "" : "s"}, ${memMib % 1024 === 0 ? `${memMib / 1024} GB` : `${memMib} MB`} memory`,
		sandboxRunner: "Runner",
		sandboxRunnerOffline: (runner: string) => `${runner} (offline)`,
		nap: "Nap",
		wake: "Wake",
		deleteSandbox: "Delete sandbox",
		deleteSandboxLine: "Deletes it at Hatchway for good.",
		deleteSandboxTitle: "Delete this sandbox?",
		deleteSandboxText:
			"It is deleted at Hatchway, with its files, its processes and everything installed in it. This can't be undone.",
		deleteSandboxAct: "Delete",
		site: "Your sandboxes at hatchway.run",

		// A workspace's Settings and its row in the sidebar.
		workspaceAbout:
			"A session started here gets a sandbox that is a copy of this workspace, in its repository folder.",
		workspaceRepo: "Repository",
		workspaceState: "State",
		workspaceBuilding: "Building",
		workspaceReady: "Ready",
		workspaceRebuilding: "Rebuilding",
		workspaceFailed: "Failed",
		workspaceDeleting: "Deleting",
		workspaceBuildingWhy: (step: string) => (step === "" ? "Building" : `Building: ${step}`),
		workspaceFailedWhy: (error: string) => (error === "" ? "Failed" : `Failed: ${error}`),
		workspaceDeletingWhy: "Deleting",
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
		frameSandbox: (name: string) => `${name} on Hatchway`,
		frameStarting: (place: string) => `Starting on ${place}`,

		// Previews and public links.
		previewTitle: "Preview",
		previewPort: (port: number) => `Port ${port}`,
		previewNone: "No preview yet",
		previewNoneLine: "When the agent starts a server and forwards its port, the page shows here.",
		previewReload: "Reload",
		previewOpen: "Open in browser",
		previewCopy: "Copy link",
		previewCopied: "Copied",
		previewCopyFailed: (address: string) => `Couldn't copy. Copy it by hand: ${address}`,
		previewMakePublic: "Make public link",
		previewMakePrivate: "Make private",
		previewPublicNote: "Anyone with the link can open it.",
		previewPrivateNote: "Only you can open it, on this Mac.",
		previewDesktop: "Desktop",
		previewPhone: "Phone",
		previewFrameRefused: "This page won't show in a frame.",
		previewFrameRefusedLine: "Open it in your browser instead.",
		previewOtherDevice: "Opened from another device",
		previewOtherDeviceLine:
			"This address only works on the Mac that runs this Pi. Make a public link to open it from another device.",
		previewPending: (port: number) => `Asked to make port ${port} public.`,
		previewSignedOut: "This Mac isn't signed in to Hatchway. Sign in to make a public link.",
		previewRefused: (reason: string) => reason,
		previewHubFailed: "Hatchway can't be reached right now.",
		previewNoSandbox: "This session has no sandbox yet.",
		previewNoForward: "That preview doesn't exist.",
		previewArchived: "This session is archived.",
		previewNotAllowed: "You can't see this session's previews.",
		publicRequestTitle: "Make a preview public",
	},
});
