// The test process's side of workspace-settings.test.tsx: the steps of workspace-page.ts this file's cases call.

import type { WorkspaceThingId } from "../contract.ts";
import type { FakeWorkspaceOptions } from "./fake-hub.ts";
import * as steps from "./workspace-page.ts";

/** Adds a workspace at the fake hub (synced into Pi) and answers its thing. */
export async function addWorkspace(options: FakeWorkspaceOptions): Promise<WorkspaceThingId> {
	return steps.addWorkspace(options);
}

/** Changes a workspace at the fake hub and runs a sync pass, waiting until its facts show the change. */
export async function changeWorkspace(id: string, patch: Parameters<typeof steps.changeWorkspace>[1]): Promise<void> {
	await steps.changeWorkspace(id, patch);
}

/** A workspace at the fake hub as it stands now. */
export async function hubWorkspace(id: string) {
	return steps.hubWorkspace(id);
}

/** Project `name`'s workspace id in Pi, if it is made. */
export async function projectId(name: string) {
	return steps.projectId(name);
}

/** Project `project`'s Session defaults location. */
export async function projectLocation(project: string) {
	return steps.projectLocation(project as never);
}

/** Session `session`'s sandbox row. */
export async function sandboxRow(session: string) {
	return steps.sandboxRow(session as never);
}
