// The sandbox's Settings part: how it stands at Hatchway in words, its size, its runner, Nap or Wake, and Delete
// sandbox behind a question. One column, desktop and phone alike. No tick, no toggle: the state is a word, the acts
// are the reader's tick `edit`'s. A reader without it sees none of the part (the things layer holds nothing for them).

import { Button, Link, Stack } from "@earendil-works/elanor-react";
import {
	ActionRow,
	ConfirmPopover,
	ErrorLine,
	RowList,
	RowNote,
	type ThingSettingsProps,
	useAction,
	useMessages,
	ValueRow,
} from "@earendil-works/pi-roam/v1/web";
import type { BoxState, Sandbox } from "./contract.ts";
import { messages } from "./messages.ts";

/** What the Settings part reads: the sandbox's facts at the hub (Edit's). */
export const SANDBOX_READ = ["facts"] as const;

/** The hub's state, in the reader's words. */
const STATE_WORD = {
	running: "stateRunning",
	napping: "stateNapping",
	stopped: "stateStopped",
	starting: "stateStarting",
	gone: "stateGone",
	unknown: "stateUnknown",
} as const satisfies Record<BoxState, string>;

/** The Settings part: see the file's head. */
export function SandboxSettings({ held, readOnly }: ThingSettingsProps<typeof Sandbox, typeof SANDBOX_READ>) {
	const { t } = useMessages(messages);
	const { facts } = held.data;
	const edit = readOnly ? undefined : held.can.edit;
	// Nap or Wake: its own action, so its refusal shows on the line under it. Delete's refusal shows in its question.
	const powering = useAction(edit);
	// Running or starting: it can nap. Napping or stopped: it can wake. Gone or out of reach: neither.
	const naps = facts.state === "running" || facts.state === "starting";
	const wakes = facts.state === "napping" || facts.state === "stopped";
	return (
		<Stack align="stretch" data-sandbox-settings="" gap="small">
			<RowList>
				<ValueRow
					data={{ "data-sandbox-state": facts.state }}
					label={t("sandboxState")}
					value={t(STATE_WORD[facts.state])}
				/>
				<ValueRow
					data={{ "data-sandbox-size": "" }}
					label={t("sandboxSize")}
					value={t("sandboxSizeValue", facts.vcpus, facts.memMib)}
				/>
				<ValueRow
					data={{ "data-sandbox-runner": facts.runner }}
					label={t("sandboxRunner")}
					value={facts.online ? facts.runner : t("sandboxRunnerOffline", facts.runner)}
				/>
			</RowList>
			{edit === undefined ? null : (
				<>
					<Stack align="stretch" gap="xxSmall">
						<RowList>
							{naps ? (
								<ActionRow
									data={{ "data-sandbox-nap": "" }}
									disabled={powering.pending}
									label={t("nap")}
									onChoose={() => void powering.run((ctx) => edit.nap({}, ctx))}
								/>
							) : null}
							{wakes ? (
								<ActionRow
									data={{ "data-sandbox-wake": "" }}
									disabled={powering.pending}
									label={t("wake")}
									onChoose={() => void powering.run((ctx) => edit.wake({}, ctx))}
								/>
							) : null}
						</RowList>
						<ErrorLine text={powering.error} />
					</Stack>
					{facts.state === "gone" ? null : (
						<RowList>
							<ValueRow
								control={
									<ConfirmPopover
										act={t("deleteSandboxAct")}
										data={{ "data-sandbox-delete-confirm": "" }}
										onConfirm={async (ctx) => {
											await edit.remove({}, ctx);
										}}
										text={t("deleteSandboxText")}
										title={t("deleteSandboxTitle")}
										trigger={
											<Button data-sandbox-delete="" hierarchy="secondary" semantic="negative">
												{t("deleteSandbox")}
											</Button>
										}
									/>
								}
								data={{ "data-sandbox-delete-row": "" }}
								description={t("deleteSandboxLine")}
								label={t("deleteSandbox")}
							/>
						</RowList>
					)}
				</>
			)}
			<RowNote data={{ "data-sandbox-site": "" }}>
				<Link href="https://hatchway.run" rel="noopener noreferrer" target="_blank">
					{t("site")}
				</Link>
			</RowNote>
		</Stack>
	);
}
