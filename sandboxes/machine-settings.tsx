// ConnectedMachine's Settings part: the computer as the hub knows it (its platform, Hatchway version and whether it is
// online), one line saying sessions work directly on it as its user, "Use for new sessions" (`use-for-new.ts`) and a
// link to hatchway.run. One column, desktop and phone alike.

import { Link, Stack } from "@earendil-works/elanor-react";
import type { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { RowList, RowNote, type ThingSettingsProps, useMessages, ValueRow } from "@earendil-works/pi-roam/v1/web";
import type { ConnectedMachine } from "./contract.ts";
import { messages } from "./messages.ts";
import { UseForNewSessions } from "./new-sandbox-settings.tsx";

/** What ConnectedMachine's Settings part reads: its platform, Hatchway version and whether it is online. */
export const CONNECTED_MACHINE_READ = ["platform", "version", "online"] as const;

/** ConnectedMachine's Settings part: see the file's head. */
export function ConnectedMachineSettings({
	workspace,
	thing,
	held,
	readOnly,
}: ThingSettingsProps<typeof ConnectedMachine, typeof CONNECTED_MACHINE_READ>) {
	const { t } = useMessages(messages);
	const { platform, version, online } = held.data;
	return (
		<Stack align="stretch" data-connected-machine-settings="" gap="small">
			<RowNote>{t("machineAbout")}</RowNote>
			<RowList>
				<ValueRow data={{ "data-machine-platform": platform }} label={t("machinePlatform")} value={platform} />
				<ValueRow data={{ "data-machine-version": version }} label={t("machineVersion")} value={version} />
				<ValueRow
					data={{ "data-machine-state": online ? "online" : "offline" }}
					label={t("machineState")}
					value={online ? t("machineOnline") : t("machineOffline")}
				/>
			</RowList>
			<RowNote data={{ "data-machine-line": "" }}>{t("machineLine")}</RowNote>
			<UseForNewSessions
				machine={thing as unknown as MachineId}
				onLine={t("useForNewMachineLine")}
				readOnly={readOnly}
				useAttr="data-machine-use"
				workspace={workspace}
			/>
			<RowNote data={{ "data-machine-site": "" }}>
				<Link href="https://hatchway.run" rel="noopener noreferrer" target="_blank">
					{t("machineSite")}
				</Link>
			</RowNote>
		</Stack>
	);
}
