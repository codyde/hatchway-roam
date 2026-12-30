// A workspace's stored facts, by Workspace thing id: the hub's list row for it, kept by the sync and read by the kind,
// its connector and the Settings part. One document, keyed, persisted.

import type { FacetHost, PiRoamPrincipal } from "@earendil-works/pi-roam/v1";
import { keyed, method, nul, obj, union } from "@earendil-works/pi-roam/v1";
import { WorkspaceFacts, WorkspaceThingId } from "./contract.ts";
import type { HubWorkspace } from "./hub.ts";
import { sandboxesPlugin } from "./plugin.ts";

/** What a workspace's facts say before the sync has its first row for it. */
export function emptyWorkspaceFacts(workspace: string): WorkspaceFacts {
	return {
		workspace,
		description: "",
		repo: "",
		repos: [],
		repoDir: "",
		notesPath: "/root/work/AGENTS.md",
		phase: "provisioning",
		ready: false,
		error: "",
		step: "",
		behind: -1,
		rebuildNeeded: false,
		vcpus: 0,
		memMib: 0,
		diskMib: 0,
		builtAt: 0,
		commit: "",
	};
}

/** A hub workspace row as the facts this plugin stores. */
export function factsOf(hub: HubWorkspace): WorkspaceFacts {
	return {
		workspace: hub.id,
		description: hub.description,
		repo: hub.repo,
		repos: [...hub.repos],
		repoDir: hub.repoDir,
		notesPath: hub.notesPath,
		phase: hub.state,
		ready: hub.ready,
		error: hub.error,
		step: hub.step,
		behind: hub.behind === null ? -1 : hub.behind,
		rebuildNeeded: hub.rebuildNeeded,
		vcpus: hub.vcpus,
		memMib: hub.memMib,
		diskMib: hub.diskMib,
		builtAt: hub.builtAt ?? 0,
		commit: hub.commit,
	};
}

/** Whether two facts say the same thing: an unchanged pass writes nothing. */
export function sameFacts(a: WorkspaceFacts, b: WorkspaceFacts): boolean {
	if (a.repos.length !== b.repos.length) return false;
	for (let i = 0; i < a.repos.length; i += 1) if (a.repos[i] !== b.repos[i]) return false;
	return (
		a.workspace === b.workspace &&
		a.description === b.description &&
		a.repo === b.repo &&
		a.repoDir === b.repoDir &&
		a.notesPath === b.notesPath &&
		a.phase === b.phase &&
		a.ready === b.ready &&
		a.error === b.error &&
		a.step === b.step &&
		a.behind === b.behind &&
		a.rebuildNeeded === b.rebuildNeeded &&
		a.vcpus === b.vcpus &&
		a.memMib === b.memMib &&
		a.diskMib === b.diskMib &&
		a.builtAt === b.builtAt &&
		a.commit === b.commit
	);
}

/** Every workspace's stored facts, by Workspace thing id. */
const Workspaces = sandboxesPlugin.document("workspace-facts", {
	schema: WorkspaceFacts,
	version: 1,
	keyed: true,
	persist: true,
	initial: (): WorkspaceFacts => emptyWorkspaceFacts(""),
	checkpointWhen: () => true,
});

/** The workspace facts' local store: read and write by Workspace thing id. */
export const WorkspaceStore = sandboxesPlugin.local("workspace-store", {
	version: 1,
	params: {},
	members: {
		/** Each workspace's facts, by its Workspace thing id. */
		workspaces: keyed(WorkspaceFacts),
		/** Workspace thing `thing`'s facts, or none. */
		get: method(obj({ thing: WorkspaceThingId }), union([WorkspaceFacts, nul()])),
		/** Writes workspace thing `thing`'s facts when they changed. */
		set: method(obj({ thing: WorkspaceThingId, facts: WorkspaceFacts }), nul()),
		/** Removes workspace thing `thing`'s facts. Safe to repeat. */
		clear: method(obj({ thing: WorkspaceThingId }), nul()),
	},
});

/** Serves `WorkspaceStore` on `host`. */
export function serveWorkspaceStore(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(WorkspaceStore, (_params, self) => {
		const workspaces = self.document(Workspaces);
		return {
			workspaces,
			get: async ({ thing }, ctx) => (await workspaces.get(thing, ctx)) ?? null,
			set: async ({ thing, facts }, ctx) => {
				const current = await workspaces.get(thing, ctx);
				if (current !== undefined && sameFacts(current, facts)) return null;
				await workspaces.change(
					thing,
					(draft) => {
						for (const key of Object.keys(facts) as (keyof WorkspaceFacts)[]) {
							(draft as Record<string, unknown>)[key] = facts[key];
						}
					},
					ctx,
				);
				return null;
			},
			clear: async ({ thing }, ctx) => {
				await workspaces.retire(thing, ctx);
				return null;
			},
		};
	});
}
