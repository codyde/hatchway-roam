// New sandbox's Settings part: the Hatchway account this Mac is signed in as (or how to sign in), one line on what a
// session started here gets, and "Use for new sessions", which writes where new sessions start through the sessions
// plugin's own Session defaults (`setFields`, Edit's: `@earendil-works/pi-roam/v1/sessions`) and opens them for the
// rest. One column, desktop and phone alike.

import { Stack } from "@earendil-works/elanor-react";
import type { WorkspaceId } from "@earendil-works/pi-roam/v1";
import type { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { type LocationChoice, SessionDefaultsKind } from "@earendil-works/pi-roam/v1/sessions";
import {
	ActionRow,
	ErrorLine,
	RowList,
	RowNote,
	SwitchRow,
	type ThingSettingsProps,
	useAction,
	useLinks,
	useMessages,
	useThing,
	ValueRow,
} from "@earendil-works/pi-roam/v1/web";
import { useNearestDefaults } from "@earendil-works/pi-roam/v1/web/sessions";
import type { NewSandbox, NewSandboxId } from "./contract.ts";
import { messages } from "./messages.ts";

/** What the Settings part reads: the account the Mac is signed in to Hatchway as, plain. */
export const NEW_SANDBOX_READ = ["account"] as const;

/** The Session defaults' hold reads nothing: their values are `useNearestDefaults`', and Edit gives the write. */
const NO_READ = [] as const;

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

/** Which machine a location choice names: a folder on it, or a scratch folder on it. */
function machineOf(choice: LocationChoice): MachineId {
	return choice.kind === "scratch" ? choice.machine : choice.location.machine;
}

/**
 * "Use for new sessions": on while the place's nearest Session defaults start new sessions on this machine. Where the
 * reader may edit the defaults where they live (Edit), the switch writes the choice through them; the row to open them
 * is there either way.
 */
function UseForNewSessions({ workspace, thing }: { readonly workspace: WorkspaceId; readonly thing: NewSandboxId }) {
	const { t } = useMessages(messages);
	const links = useLinks();
	const nearest = useNearestDefaults(workspace);
	const home = nearest.kind === "ready" ? nearest.home : undefined;
	const defaults = nearest.kind === "ready" ? nearest.thing : undefined;
	// The defaults are edited where they live (their home), so the hold that writes is there.
	const hold = useThing(SessionDefaultsKind, home ?? workspace, defaults, NO_READ);
	const edit = hold.kind === "ready" ? hold.held.can.edit : undefined;
	const action = useAction(hold.kind === "ready" ? hold.held : undefined);
	if (nearest.kind === "failed") return <ErrorLine text={nearest.error} />;
	// Until the defaults are known nothing is shown: a switch that is off and turns on a moment later would mislead.
	if (nearest.kind !== "ready") return null;
	const location = nearest.defaults?.location ?? null;
	const on = location !== null && machineOf(location) === thing;
	const change = (next: boolean) => {
		if (edit === undefined) return;
		// On: a scratch folder on this machine, made for each new session. Off: the first choice, a scratch folder on
		// This device. The sessions plugin's own write (`setFields`): the other values stay as they are.
		const chosen = next ? ({ kind: "scratch", machine: thing as MachineId } as const) : null;
		void action.run((ctx) => edit.setFields({ location: chosen }, ctx));
	};
	return (
		<>
			<RowList>
				<SwitchRow
					checked={on}
					data={{ "data-new-sandbox-use": on ? "on" : "off" }}
					description={on ? t("useForNewSessionsLine") : t("useForNewSessionsOff")}
					disabled={action.pending}
					label={t("useForNewSessions")}
					onChange={edit === undefined ? undefined : change}
				/>
			</RowList>
			<ErrorLine text={action.error} />
			{hold.kind === "failed" ? <ErrorLine text={hold.error} /> : null}
			<RowNote data={{ "data-new-sandbox-defaults-note": "" }}>
				{edit === undefined ? t("sessionDefaultsByEditors") : t("sessionDefaultsNote")}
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
