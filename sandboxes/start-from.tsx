// The dialog that starts a Pi project's session in a sandbox: which code comes along, what stays on the computer, and
// whether the sandbox runs on Hatchway or on the person's Railway account.

import { Button, Stack } from "@earendil-works/elanor-react";
import type { WorkspaceId } from "@earendil-works/pi-roam/v1";
import {
	ErrorLine,
	type Held,
	PickRow,
	RowList,
	RowNote,
	SheetFrame,
	SwitchRow,
	useAction,
	useLinks,
	useMessages,
	ValueRow,
} from "@earendil-works/pi-roam/v1/web";
import { useEffect, useState } from "react";
import type { ProjectCode, Provider, Starts } from "./contract.ts";
import { messages } from "./messages.ts";
import styles from "./rail.module.css";

export function StartFrom({
	held,
	workspace,
	offersRailway,
	onClose,
}: {
	readonly held: Held<typeof Starts, readonly []>;
	readonly workspace: WorkspaceId;
	readonly offersRailway: boolean;
	readonly onClose: () => void;
}) {
	const { t } = useMessages(messages);
	const links = useLinks();
	const looking = useAction(held);
	const starting = useAction(held);
	const [code, setCode] = useState<ProjectCode>();
	const [bring, setBring] = useState(true);
	const [provider, setProvider] = useState<Provider>("hatchway");
	const { overlap } = looking;
	const { plain } = held;
	useEffect(() => {
		void overlap((ctx) => plain.look({ workspace }, ctx)).then((answer) => {
			if (answer.kind === "done") setCode(answer.value);
		});
	}, [plain, workspace, overlap]);
	const has = code?.problem === "none";
	const start = async (): Promise<void> => {
		const made = await starting.run((ctx) => plain.startFrom({ workspace, provider, code: has && bring }, ctx));
		if (made.kind !== "done") return;
		onClose();
		links.open({ kind: "workspace", workspace: made.value });
	};
	return (
		<SheetFrame onClose={onClose} title={code === undefined ? t("startFrom") : t("startTitle", code.name)}>
			{code === undefined ? (
				looking.error === undefined ? (
					<RowNote>{t("startLooking")}</RowNote>
				) : (
					<ErrorLine text={looking.error} />
				)
			) : (
				<Stack align="stretch" data-hatchway-start-from={code.name} gap="medium">
					<Coming bring={bring} code={code} onBring={setBring} />
					{!offersRailway ? null : (
						<RowList>
							<PickRow
								label={t("startOn")}
								onPick={setProvider}
								options={[
									{ value: "hatchway", label: t("startOnHatchway") },
									{ value: "railway", label: t("startOnRailway") },
								]}
								presentation="dropdown"
								value={provider}
							/>
						</RowList>
					)}
					<div>
						<Button
							data-hatchway-start-act=""
							hierarchy="primary"
							onClick={() => void start()}
							pending={starting.pending}
						>
							{t("startAct")}
						</Button>
					</div>
					<ErrorLine text={starting.error} />
				</Stack>
			)}
		</SheetFrame>
	);
}

/** What comes along, and what doesn't. */
function Coming({
	code,
	bring,
	onBring,
}: {
	readonly code: ProjectCode;
	readonly bring: boolean;
	readonly onBring: (bring: boolean) => void;
}) {
	const { t } = useMessages(messages);
	const { problem, repo, branch, here, path, uncommitted, unpushed } = code;
	if (problem !== "none") {
		const why = {
			folder: t("startNoFolder"),
			git: t("startNoGit"),
			github: t("startNoGitHub"),
			access: t("startNoAccess", repo),
		}[problem];
		return <RowNote data={{ "data-hatchway-start-problem": problem }}>{why}</RowNote>;
	}
	const elsewhere = here !== "" && here !== branch;
	const stays = uncommitted + unpushed > 0;
	return (
		<>
			<RowList>
				<ValueRow label={t("startRepo")} value={repo} />
				<ValueRow label={t("startBranch")} value={branch} />
				{path === "" ? null : <ValueRow label={t("startFolder")} value={path} />}
				<SwitchRow
					checked={bring}
					data={{ "data-hatchway-start-code": bring ? "on" : "off" }}
					description={t("startCodeLine")}
					label={t("startCode")}
					onChange={onBring}
				/>
			</RowList>
			{!bring || (!stays && !elsewhere) ? null : (
				<div className={styles.stays} data-hatchway-start-stays="">
					{!elsewhere ? null : <p>{t("startBranchElsewhere", here, branch)}</p>}
					{!stays ? null : <p>{t("startStays", uncommitted, unpushed)}</p>}
				</div>
			)}
		</>
	);
}
