// The Workspace kind on the server: its stored facts over the store, its `rebuild` method (the hub's refresh, asking
// the person first in the Settings part), and its connector (`MachineHosts`), a pretend file system that knows the
// repository folder and its parents so a project and a session can start there. Nothing is made at the hub until the
// session's first use (the worker's entry answers `ensure` from the workspace).

import type { Context, FacetHost, FolderPath, PiRoamPrincipal, Reference } from "@earendil-works/pi-roam/v1";
import { thingServer } from "@earendil-works/pi-roam/v1/server";
import {
	type MachineConnection,
	type MachineConnector,
	type MachineHost,
	machineGone,
} from "@earendil-works/pi-roam/v1/server/environments";
import { Workspace, type WorkspaceFacts, type WorkspaceThingId } from "./contract.ts";
import type { Hub } from "./hub.ts";
import { WorkspaceEnv } from "./workspace-files.ts";
import { emptyWorkspaceFacts, factsOf, serveWorkspaceStore, WorkspaceStore } from "./workspace-store.ts";
import { WorkspaceSync } from "./workspace-sync.ts";

export { serveWorkspaceStore };

/** Serves the Workspace kind on `host`; `hub` is asked for a rebuild. */
export function serveWorkspace(host: FacetHost<PiRoamPrincipal>, hub: Hub): void {
	thingServer(host, Workspace, {
		implement: ({ thing, self }) => {
			const store = self.get(WorkspaceStore, {});
			const facts = store.workspaces.at(thing);
			const read = <K extends keyof WorkspaceFacts>(key: K) => self.derive([facts], ([now]) => now[key]);
			return {
				workspace: read("workspace"),
				description: read("description"),
				repo: read("repo"),
				repos: read("repos"),
				repoDir: read("repoDir"),
				notesPath: read("notesPath"),
				phase: read("phase"),
				ready: read("ready"),
				error: read("error"),
				step: read("step"),
				behind: read("behind"),
				rebuildNeeded: read("rebuildNeeded"),
				vcpus: read("vcpus"),
				memMib: read("memMib"),
				diskMib: read("diskMib"),
				builtAt: read("builtAt"),
				commit: read("commit"),
				status: self.derive([facts], ([now]) => (now.ready && now.phase !== "deleting" ? "ready" : "unavailable")),
				rebuild: async (_args, ctx) => {
					const current = await store.get({ thing }, ctx);
					if (current === null) throw new Error("hatchway-sandboxes: this workspace isn't known here");
					const updated = await hub.workspaceRefresh(current.workspace, ctx);
					await store.set({ thing, facts: factsOf(updated) }, ctx);
					return null;
				},
			};
		},
		making: async ({ thing, input }, ctx) => {
			await (await ctx.get(WorkspaceStore, {})).set({ thing, facts: emptyWorkspaceFacts(input.workspace) }, ctx);
		},
		made: async ({ thing, input }, ctx) => {
			await (await ctx.get(WorkspaceSync, {})).made({ thing, workspace: input.workspace }, ctx);
		},
		deleted: async (thing, ctx) => {
			await machineGone(thing, ctx);
			const store = await ctx.get(WorkspaceStore, {});
			const facts = await store.get({ thing }, ctx);
			if (facts !== null) await (await ctx.get(WorkspaceSync, {})).gone({ thing, workspace: facts.workspace }, ctx);
			await store.clear({ thing }, ctx);
		},
	});
}

/** Where a workspace's host starts: the whole machine (files are the sandbox's once a session starts). */
const ROOT = "/root" as FolderPath;

/** Why a request from a workspace's pretend file system fails: nothing at the hub exists yet. */
const NO_NETWORK = "A workspace has no network until a session starts.";

/** The Workspace kind's connector: a pretend file system of its repository folder and its parents. */
export function workspaceConnector(store: Reference<typeof WorkspaceStore>): MachineConnector {
	return {
		kind: Workspace.name,
		connect: (machine, context) => connectWorkspace(store, machine as WorkspaceThingId, context),
	};
}

/** Workspace thing `machine`'s host: its repository folder and parents, ready to place a folder against. */
async function connectWorkspace(
	store: Reference<typeof WorkspaceStore>,
	machine: WorkspaceThingId,
	context: Context,
): Promise<MachineConnection> {
	const facts = await store.get({ thing: machine }, context);
	if (facts === null || facts.repoDir === "") throw new Error("hatchway-sandboxes: this workspace isn't known here");
	const env = new WorkspaceEnv(facts.repoDir);
	const host: MachineHost = {
		env,
		home: ROOT,
		hidden: [],
		platform: "posix",
		uploads: "/uploads",
		fetch: async () => {
			throw new Error(NO_NETWORK);
		},
	};
	return { host, close: () => {} };
}
