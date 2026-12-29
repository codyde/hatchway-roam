// The start screen's Sandbox switch, beside Attach: whether sessions started here get a sandbox (`use-for-new.ts`). It
// keeps its place's choice, as Hatchway Desktop's does. Nothing inside a session, without a sign-in to Hatchway, or for
// someone who may not change the place's Session defaults.

import { Button } from "@earendil-works/elanor-react";
import { idOf, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import { useMessages, useThings } from "@earendil-works/pi-roam/v1/web";
import { useMachines } from "@earendil-works/pi-roam/v1/web/environments";
import type { ComposerButtonProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { NewSandbox, type NewSandboxId } from "./contract.ts";
import { SandboxIcon } from "./icon.tsx";
import { messages } from "./messages.ts";
import { useForNew } from "./use-for-new.ts";

const KIND = { kind: NewSandbox } as const;

/** Pi's New sandbox as `workspace` has it: its id, its name, and whether it can be used now. */
export function useNewSandbox(
	workspace: WorkspaceId,
): { readonly id: NewSandboxId; readonly name: string; readonly ready: boolean } | undefined {
	const things = useThings(workspace, KIND);
	const machines = useMachines(workspace);
	const row = things.kind === "ready" ? things.rows.findLast((each) => !each.hidden) : undefined;
	if (row === undefined) return undefined;
	const id = idOf(NewSandbox, row);
	if (id === undefined) return undefined;
	const machine = machines.kind === "ready" ? machines.rows.find((each) => each.machine === id) : undefined;
	return { id, name: row.name, ready: machine?.status === "ready" && machine.access === "use" };
}

export function StartSwitchPart({ where, focus }: ComposerButtonProps) {
	if (where.session !== undefined) return null;
	return <StartSwitch focus={focus} workspace={where.workspace} />;
}

function StartSwitch({ workspace, focus }: { readonly workspace: WorkspaceId; readonly focus: () => void }) {
	const { t } = useMessages(messages);
	const sandbox = useNewSandbox(workspace);
	const { nearest, on, change, pending, error } = useForNew(workspace, sandbox?.id);
	if (sandbox === undefined || nearest.kind !== "ready" || change === undefined || (!sandbox.ready && !on))
		return null;
	return (
		<Button
			aria-pressed={on}
			data-hatchway-sandbox-switch={on ? "on" : "off"}
			disabled={pending}
			hierarchy="tertiary"
			iconStart={<SandboxIcon />}
			onClick={() => {
				change(!on);
				focus();
			}}
			title={error ?? (on ? t("switchOn") : t("switchOff"))}
		>
			{t("sandboxKind")}
		</Button>
	);
}
