// New sandbox's Settings part: the Hatchway account this Mac is signed in as (or how to sign in), one line on what a
// session started here gets, and "Use for new sessions", which writes where new sessions start through the sessions
// plugin's own Session defaults (`setFields`, Edit's: `@earendil-works/pi-roam/v1/sessions`) and opens them for the
// rest. One column, desktop and phone alike.

import { Stack } from "@earendil-works/elanor-react";
import type { WorkspaceId } from "@earendil-works/pi-roam/v1";
import {
	ActionRow,
	ErrorLine,
	RowList,
	RowNote,
	SwitchRow,
	type ThingSettingsProps,
	useLinks,
	useMessages,
	ValueRow,
} from "@earendil-works/pi-roam/v1/web";
import type { NewSandbox, NewSandboxId } from "./contract.ts";
import { messages } from "./messages.ts";
import { useForNew } from "./use-for-new.ts";

/** What the Settings part reads: the account the Mac is signed in to Hatchway as, plain. */
export const NEW_SANDBOX_READ = ["account"] as const;

/** The Settings part: see the file's head. */
export function NewSandboxSettings({
	workspace,
	thing,
	held,
}: ThingSettingsProps<typeof NewSandbox, typeof NEW_SANDBOX_READ>) {
	const { t } = useMessages(messages);
	const { account } = held.data;
	return (
		<Stack align="stretch" data-new-sandbox-settings="" gap="small">
			<RowNote>{t("newAbout")}</RowNote>
			<RowList>
				<ValueRow
					data={{ "data-new-sandbox-account": account === null ? "none" : "signed-in" }}
					label={t("newAccount")}
					value={account === null ? t("newSignedOut") : t("newSignedIn", account)}
				/>
			</RowList>
			{account === null ? <RowNote data={{ "data-new-sandbox-sign-in": "" }}>{t("signedOut")}</RowNote> : null}
			<UseForNewSessions thing={thing} workspace={workspace} />
		</Stack>
	);
}

/**
 * "Use for new sessions": on while the place's nearest Session defaults start new sessions on this machine
 * (`use-for-new.ts`); the row to open the defaults is there either way.
 */
function UseForNewSessions({ workspace, thing }: { readonly workspace: WorkspaceId; readonly thing: NewSandboxId }) {
	const { t } = useMessages(messages);
	const links = useLinks();
	const { nearest, home, thing: defaults, on, change, pending, error } = useForNew(workspace, thing);
	if (nearest.kind === "failed") return <ErrorLine text={nearest.error} />;
	// Until the defaults are known nothing is shown: a switch that is off and turns on a moment later would mislead.
	if (nearest.kind !== "ready") return null;
	return (
		<>
			<RowList>
				<SwitchRow
					checked={on}
					data={{ "data-new-sandbox-use": on ? "on" : "off" }}
					description={on ? t("useForNewSessionsLine") : t("useForNewSessionsOff")}
					disabled={pending}
					label={t("useForNewSessions")}
					onChange={change}
				/>
			</RowList>
			<ErrorLine text={error} />
			<RowNote data={{ "data-new-sandbox-defaults-note": "" }}>
				{change === undefined ? t("sessionDefaultsByEditors") : t("sessionDefaultsNote")}
			</RowNote>
			{defaults === undefined || home === undefined ? null : (
				<RowList>
					<ActionRow
						data={{ "data-new-sandbox-defaults-open": "" }}
						label={t("sessionDefaults")}
						onChoose={() => links.open({ kind: "thing", workspace: home, thing: defaults })}
					/>
				</RowList>
			)}
		</>
	);
}
