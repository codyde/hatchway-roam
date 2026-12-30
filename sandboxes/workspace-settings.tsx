// A workspace's Settings part: its repository (all of them when several), its state in words, when its template was
// built, how many commits it is behind, whether the settings changed since the last build, Rebuild behind a question
// (the old template keeps serving until the new one is ready), New project from this workspace through Project's own
// make as the person, and a link to hatchway.run. One column, desktop and phone alike. Making and editing workspaces
// stays at Hatchway.

import { Button, Link, Stack } from "@earendil-works/elanor-react";
import type { ThingId, WorkspaceId } from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import type { MachineId } from "@earendil-works/pi-roam/v1/environments";
import {
	ActionRow,
	ConfirmPopover,
	ErrorLine,
	RowList,
	RowNote,
	type ThingSettingsProps,
	useAction,
	useLinks,
	useMessages,
	useTargetNames,
	useWorkspace,
	ValueRow,
} from "@earendil-works/pi-roam/v1/web";
import type { Workspace, WorkspaceFacts } from "./contract.ts";
import { messages } from "./messages.ts";

/** What the Settings part reads: the facts it shows or acts on. */
export const WORKSPACE_READ = [
	"repo",
	"repos",
	"repoDir",
	"phase",
	"ready",
	"error",
	"step",
	"behind",
	"rebuildNeeded",
	"builtAt",
] as const;

/** The state word of a workspace in words. */
const STATE_WORD = {
	provisioning: "workspaceBuilding",
	ready: "workspaceReady",
	refreshing: "workspaceRebuilding",
	failed: "workspaceFailed",
	deleting: "workspaceDeleting",
} as const satisfies Record<WorkspaceFacts["phase"], string>;

/** What the place's workspace hold reads: nothing; its `make` is a call (what the reader may make there). */
const PLACE = [] as const;

/** The Settings part: see the file's head. */
export function WorkspaceSettings({
	workspace,
	thing,
	held,
	readOnly,
}: ThingSettingsProps<typeof Workspace, typeof WORKSPACE_READ>) {
	const { t } = useMessages(messages);
	const { repo, repos, repoDir, phase, ready, error, step, behind: commitsBehind, rebuildNeeded, builtAt } = held.data;
	const edit = readOnly ? undefined : held.can.edit;
	const rebuilding = useAction(edit);
	const place = useWorkspace(workspace, PLACE);
	const make = place.kind === "ready" ? place.held.can.make : undefined;
	const making = useAction(place.kind === "ready" ? place.held : undefined);
	const links = useLinks();
	const names = useTargetNames({ things: [thing as unknown as ThingId] });
	const name = names.things.get(thing)?.name ?? "";
	const busy = phase === "provisioning" || phase === "refreshing" || phase === "deleting";
	const state = phase === "provisioning" ? t("workspaceBuildingWhy", step) : t(STATE_WORD[phase]);
	const behind =
		commitsBehind < 0
			? t("workspaceBehindUnknown")
			: commitsBehind === 0
				? t("workspaceUpToDate")
				: t("workspaceBehindCount", commitsBehind);
	const created = builtAt > 0 ? t("workspaceBuiltAt", formatWhen(builtAt)) : t("workspaceNotBuilt");
	const makeProject = () => {
		if (make?.makeWorkspace === undefined || repoDir === "") return;
		void making.run(async (ctx) => {
			const { workspace: project } = await make.makeWorkspace(
				{
					kind: Project.name,
					name,
					input: { machine: thing as unknown as MachineId, folder: repoDir },
				},
				ctx,
			);
			links.open({ kind: "workspace", workspace: project as WorkspaceId });
		});
	};
	return (
		<Stack align="stretch" data-workspace-settings="" gap="small">
			<RowNote>{t("workspaceAbout")}</RowNote>
			<RowList>
				<ValueRow
					data={{ "data-workspace-repo": repo }}
					label={t("workspaceRepo")}
					value={repos.length > 1 ? repos.join(", ") : repo}
				/>
				<ValueRow data={{ "data-workspace-state": phase }} label={t("workspaceState")} value={state} />
				<ValueRow
					data={{ "data-workspace-built": builtAt > 0 ? "yes" : "no" }}
					label={t("workspaceBuilt")}
					value={created}
				/>
				<ValueRow
					data={{ "data-workspace-behind": String(commitsBehind) }}
					label={t("workspaceBehind")}
					value={behind}
				/>
			</RowList>
			{phase === "failed" && error !== "" ? <ErrorLine text={error} /> : null}
			{phase === "failed" && ready ? (
				<RowNote data={{ "data-workspace-old-serves": "" }}>{t("workspaceOldServes")}</RowNote>
			) : null}
			{rebuildNeeded ? <RowNote data={{ "data-workspace-changed": "" }}>{t("workspaceChanged")}</RowNote> : null}
			{edit === undefined ? null : (
				<Stack align="stretch" gap="xxSmall">
					<RowList>
						<ValueRow
							control={
								<ConfirmPopover
									act={t("workspaceRebuildAct")}
									data={{ "data-workspace-rebuild-confirm": "" }}
									onConfirm={async (ctx) => {
										await edit.rebuild({}, ctx);
									}}
									text={t("workspaceRebuildText")}
									title={t("workspaceRebuildTitle")}
									trigger={
										<Button data-workspace-rebuild="" disabled={busy} hierarchy="secondary">
											{t("workspaceRebuild")}
										</Button>
									}
								/>
							}
							data={{ "data-workspace-rebuild-row": "" }}
							description={t("workspaceRebuildLine")}
							label={t("workspaceRebuild")}
						/>
					</RowList>
					<ErrorLine text={rebuilding.error} />
				</Stack>
			)}
			{make?.makeWorkspace === undefined ? null : (
				<Stack align="stretch" gap="xxSmall">
					<RowList>
						<ActionRow
							data={{ "data-workspace-new-project": "" }}
							disabled={making.pending || repoDir === ""}
							label={t("workspaceNewProject")}
							onChoose={makeProject}
						/>
					</RowList>
					<ErrorLine text={making.error} />
				</Stack>
			)}
			<RowNote data={{ "data-workspace-site": "" }}>
				<Link href="https://hatchway.run" rel="noopener noreferrer" target="_blank">
					{t("workspaceSite")}
				</Link>
			</RowNote>
		</Stack>
	);
}

/** A build time (Unix seconds) as the person's own date and time. */
function formatWhen(seconds: number): string {
	return new Date(seconds * 1000).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}
