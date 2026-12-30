// New sandbox's and Railway sandbox's Settings part: the account this Mac is signed in as (or how to sign in), or
// the Railway account linked at the hub (or where to connect it), one line on what a session started here gets, and
// "Use for new sessions", which writes where new sessions start through the sessions plugin's own Session defaults
// (`setFields`, Edit's: `@earendil-works/pi-roam/v1/sessions`) and opens them for the rest. One component for both
// kinds; one column, desktop and phone alike.

import { Stack } from "@earendil-works/elanor-react";
import type { WorkspaceId } from "@earendil-works/pi-roam/v1";
import type { MachineId } from "@earendil-works/pi-roam/v1/environments";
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
import type { NewRailwaySandbox, NewRailwaySandboxId, NewSandbox, NewSandboxId } from "./contract.ts";
import { messages } from "./messages.ts";
import { useForNew } from "./use-for-new.ts";

/** What both sandbox Settings parts read: the account linked at the hub, plain. */
export const NEW_SANDBOX_READ = ["account"] as const;
/** What Railway sandbox's Settings part reads: the Railway account linked at the hub, plain. */
export const NEW_RAILWAY_READ = ["account"] as const;

/** Which kind of sandbox a Settings part is for. */
type SandboxKind = "hatchway" | "railway";

/** The Settings part: see the file's head. */
export function NewSandboxSettings({
	workspace,
	thing,
	held,
	readOnly,
}: ThingSettingsProps<typeof NewSandbox, typeof NEW_SANDBOX_READ>) {
	return (
		<SandboxSettings
			account={held.data.account}
			kind="hatchway"
			readOnly={readOnly}
			thing={thing}
			workspace={workspace}
		/>
	);
}

/** Railway sandbox's Settings part: the same part, its texts Railway's. */
export function NewRailwaySandboxSettings({
	workspace,
	thing,
	held,
	readOnly,
}: ThingSettingsProps<typeof NewRailwaySandbox, typeof NEW_RAILWAY_READ>) {
	return (
		<SandboxSettings
			account={held.data.account}
			kind="railway"
			readOnly={readOnly}
			thing={thing}
			workspace={workspace}
		/>
	);
}

/** Both sandbox Settings parts (see the file's head). */
function SandboxSettings({
	kind,
	workspace,
	thing,
	account,
	readOnly,
}: {
	readonly kind: SandboxKind;
	readonly workspace: WorkspaceId;
	readonly thing: NewSandboxId | NewRailwaySandboxId;
	readonly account: string | null;
	readonly readOnly: boolean;
}) {
	const { t } = useMessages(messages);
	const hatchway = kind === "hatchway";
	const prefix = hatchway ? "new-sandbox" : "railway-sandbox";
	const accountData = hatchway
		? { "data-new-sandbox-account": account === null ? "none" : "signed-in" }
		: { "data-railway-sandbox-account": account === null ? "none" : "signed-in" };
	return (
		<Stack
			align="stretch"
			data-new-sandbox-settings={hatchway ? "" : undefined}
			data-railway-sandbox-settings={hatchway ? undefined : ""}
			gap="small"
		>
			<RowNote>{hatchway ? t("newAbout") : t("railwayAbout")}</RowNote>
			<RowList>
				<ValueRow
					data={accountData}
					label={hatchway ? t("newAccount") : t("railwayAccount")}
					value={
						account === null
							? hatchway
								? t("newSignedOut")
								: t("railwayNotLinked")
							: hatchway
								? t("newSignedIn", account)
								: t("railwayLinked", account)
					}
				/>
			</RowList>
			{account !== null ? null : hatchway ? (
				<RowNote data={{ "data-new-sandbox-sign-in": "" }}>{t("signedOut")}</RowNote>
			) : (
				<RowNote data={{ "data-railway-sandbox-connect": "" }}>{t("railwayConnect")}</RowNote>
			)}
			<UseForNewSessions
				machine={thing as unknown as MachineId}
				onLine={hatchway ? t("useForNewSessionsLine") : t("useForNewSessionsRailwayLine")}
				readOnly={readOnly}
				useAttr={`data-${prefix}-use`}
				workspace={workspace}
			/>
		</Stack>
	);
}

/**
 * "Use for new sessions": on while the place's nearest Session defaults start new sessions on `machine`
 * (`use-for-new.ts`); the row to open the defaults is there either way. A reader who may not edit them reads it
 * only, and the note says so.
 */
export function UseForNewSessions({
	workspace,
	machine,
	onLine,
	readOnly,
	useAttr,
}: {
	readonly workspace: WorkspaceId;
	readonly machine: MachineId;
	readonly onLine: string;
	readonly readOnly: boolean;
	readonly useAttr: `data-${string}`;
}) {
	const { t } = useMessages(messages);
	const links = useLinks();
	const { nearest, home, thing: defaults, choice, choose, pending, error } = useForNew(workspace);
	if (nearest.kind === "failed") return <ErrorLine text={nearest.error} />;
	// Until the defaults are known nothing is shown: a switch that is off and turns on a moment later would mislead.
	if (nearest.kind !== "ready") return null;
	const on = choice === machine;
	const change = choose === undefined || readOnly ? undefined : (next: boolean) => choose(next ? machine : "this-pi");
	const data = { [useAttr]: on ? "on" : "off" } as Readonly<Record<`data-${string}`, string>>;
	return (
		<>
			<RowList>
				<SwitchRow
					checked={on}
					data={data}
					description={on ? onLine : t("useForNewSessionsOff")}
					disabled={pending}
					label={t("useForNewSessions")}
					onChange={change}
				/>
			</RowList>
			<ErrorLine text={error} />
			<RowNote data={{ "data-new-sandbox-defaults-note": "" }}>
				{choose === undefined || readOnly ? t("sessionDefaultsByEditors") : t("sessionDefaultsNote")}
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
