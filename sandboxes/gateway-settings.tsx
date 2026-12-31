// Hatchway's models in Pi: their make form (nothing to fill in, and what adding them means), the status line under the
// name, and the Settings part: the models, when the list was last had with Refresh, and the prompt cache settings.

import { Stack, Text } from "@earendil-works/elanor-react";
import type { InputOf } from "@earendil-works/pi-roam/v1";
import {
	ErrorLine,
	type MakeProps,
	RowList,
	RowNote,
	type ThingSettingsProps,
	useAction,
	useMakeState,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { ModelsRefreshedRow, ModelsRow, PromptCacheSettings } from "@earendil-works/pi-roam/v1/web/providers";
import type { HatchwayModels } from "./contract.ts";
import { messages } from "./messages.ts";

export const GATEWAY_STATUS_READ = ["info"] as const;
export const GATEWAY_READ = ["info", "models", "modelsRefreshedAt", "promptCache"] as const;

/** The make form: ready at once. */
export function GatewayMake({ onState, blocked }: MakeProps<InputOf<typeof HatchwayModels>>) {
	const { t } = useMessages(messages);
	useMakeState(onState, () => ({ kind: "ready", input: {}, name: "Hatchway" }), []);
	return (
		<div data-hatchway-models-make="" inert={blocked}>
			<Stack align="stretch" gap="small">
				<RowNote>{t("gatewayAbout")}</RowNote>
				<RowNote>{t("gatewayWho")}</RowNote>
			</Stack>
		</div>
	);
}

export function GatewayStatus({ held }: ThingSettingsProps<typeof HatchwayModels, typeof GATEWAY_STATUS_READ>) {
	const { t } = useMessages(messages);
	const { status } = held.data.info;
	return (
		<Text data-hatchway-models-status={status}>
			{status === "signedIn" ? t("gatewaySignedIn") : t("newSignedOut")}
		</Text>
	);
}

export function GatewaySettings({
	thing,
	held,
	readOnly,
}: ThingSettingsProps<typeof HatchwayModels, typeof GATEWAY_READ>) {
	const { t } = useMessages(messages);
	const { info, models, modelsRefreshedAt, promptCache } = held.data;
	const refresh = readOnly ? undefined : held.can.manage?.refreshModels;
	const refreshing = useAction(held.can.manage);
	return (
		<Stack align="stretch" data-hatchway-models-settings="" gap="small">
			<RowNote>{t("gatewayWho")}</RowNote>
			<RowList>
				<ModelsRow models={models.rows} providerName={info.providerName} />
				<ModelsRefreshedRow
					refresh={
						refresh === undefined
							? undefined
							: {
									run: () => void refreshing.run((ctx) => refresh({}, ctx)),
									pending: refreshing.pending,
								}
					}
					refreshedAt={modelsRefreshedAt}
				/>
			</RowList>
			<ErrorLine text={refreshing.error} />
			{info.status === "signInAgain" ? <RowNote>{t("signedOut")}</RowNote> : null}
			{info.catalog.kind === "failed" ? <ErrorLine text={t("gatewayUnlisted")} /> : null}
			<PromptCacheSettings
				promptCache={promptCache}
				provider={thing}
				set={readOnly ? undefined : held.can.manage?.setPromptCache}
			/>
		</Stack>
	);
}
