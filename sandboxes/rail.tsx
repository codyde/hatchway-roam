// The sidebar's Hatchway group: a new sandbox session one press away, the same on the person's own Railway account where
// it is linked, the account's workspaces, each starting a session on a copy of it, and its connected computers. Starting changes nobody's
// default: the session alone is made there. A Pi project's menu opens the dialog drawn here (`start-from.tsx`).

import { bool, type KindName, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import type { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	AddIcon,
	ChevronRightIcon,
	ErrorLine,
	KeyboardArrowDownIcon,
	plugin,
	useAction,
	useHeld,
	useLinks,
	useMessages,
	usePageSlot,
	useThing,
	useWorkspace,
} from "@earendil-works/pi-roam/v1/web";
import type { CodingRailSection, RailAction } from "@earendil-works/pi-roam/v1/web/coding";
import { type CSSProperties, type ReactNode, useEffect, useSyncExternalStore } from "react";
import {
	ConnectedMachine,
	type ConnectedMachineId,
	NewRailwaySandbox,
	type NewRailwaySandboxId,
	NewSandbox,
	type NewSandboxId,
	Starts,
	Workspace,
	type WorkspaceThingId,
} from "./contract.ts";
import { MachineIcon, SandboxIcon } from "./icon.tsx";
import { messages } from "./messages.ts";
import { NEW_RAILWAY_READ, NEW_SANDBOX_READ } from "./new-sandbox-settings.tsx";
import { sandboxesPlugin } from "./plugin.ts";
import styles from "./rail.module.css";
import { StartFrom } from "./start-from.tsx";
import { useKindNames } from "./start-where.ts";

const Open = plugin("hatchway-sandboxes").pageSlot<boolean>("rail", {
	initial: false,
	stored: { version: 1, schema: bool() },
});

const WORKSPACE_ROW = ["repo", "repoDir", "phase", "ready", "error", "step"] as const;
const COMPUTER_ROW = ["online"] as const;
const PLACE = [] as const;
const NOTHING = [] as const;

const depth = (of: number): CSSProperties => ({ "--depth": of }) as CSSProperties;

/** Whether this person may start from a project (an owner), and the project whose dialog is open. */
type Asked = { readonly may: boolean; readonly project: WorkspaceId | undefined };
let asked: Asked = { may: false, project: undefined };
const listeners = new Set<() => void>();
const ask = (change: Partial<Asked>): void => {
	asked = { ...asked, ...change };
	for (const listener of listeners) listener();
};
const useAsked = (): Asked =>
	useSyncExternalStore(
		(listener) => {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
		() => asked,
	);

/** On a Pi project's row: a session on Hatchway with that project's code. */
export const START_FROM: RailAction = {
	id: sandboxesPlugin.id("start-from"),
	title: messages.message("startFrom"),
	order: 21,
	icon: () => <SandboxIcon size={20} />,
	appliesTo: (row) => asked.may && row.kind === "workspace" && row.workspaceKind === (Project.name as KindName),
	run: async (row) => ask({ project: row.workspace }),
};

type StartAt = { readonly machine: MachineId; readonly folder?: string };

function HatchwaySection({ root }: { readonly root: WorkspaceId }) {
	const { t } = useMessages(messages);
	const links = useLinks();
	const [open, setOpen] = usePageSlot(Open, "all");
	const place = useWorkspace(root, PLACE);
	const make = place.kind === "ready" ? place.held.can.make : undefined;
	const making = useAction(place.kind === "ready" ? place.held : undefined);
	const [hatchway] = useKindNames(root, NewSandbox).keys();
	const [railway] = useKindNames(root, NewRailwaySandbox).keys();
	const workspaces = useKindNames(root, Workspace);
	const computers = useKindNames(root, ConnectedMachine);
	const sandbox = useThing(NewSandbox, root, hatchway as NewSandboxId | undefined, NEW_SANDBOX_READ);
	const linked = useThing(NewRailwaySandbox, root, railway as NewRailwaySandboxId | undefined, NEW_RAILWAY_READ);
	const starts = useHeld(Starts, {}, NOTHING);
	const { project } = useAsked();
	const account = sandbox.kind === "ready" ? sandbox.held.data.account : undefined;
	const railwayAccount = linked.kind === "ready" ? linked.held.data.account : null;
	const may = starts.kind === "ready" && typeof account === "string";
	useEffect(() => {
		ask({ may });
		return () => ask({ may: false, project: undefined });
	}, [may]);
	// Not let in on it here, or not known yet.
	if (hatchway === undefined || account === undefined) return null;
	const start = async ({ machine, folder }: StartAt): Promise<void> => {
		if (make?.makeWorkspace === undefined) return;
		const location =
			folder === undefined ? { kind: "scratch", machine } : { kind: "folder", location: { machine, folder } };
		const made = await making.run((ctx) =>
			make.makeWorkspace(
				{ kind: SessionWorkspace.name, name: t("newSession"), input: { location, nameFromFirstMessage: true } },
				ctx,
			),
		);
		if (made.kind === "done") links.open({ kind: "workspace", workspace: made.value.workspace as WorkspaceId });
	};
	const usable = account !== null && make?.makeWorkspace !== undefined;
	return (
		<nav aria-label={t("railTitle")} data-hatchway-rail={open ? "open" : "folded"}>
			<button aria-expanded={open} className={styles.row} onClick={() => setOpen(!open)} type="button">
				<span className={styles.lead}>
					<SandboxIcon size={18} />
				</span>
				<span className={styles.name}>{t("railTitle")}</span>
				<span className={styles.lead}>{open ? <KeyboardArrowDownIcon /> : <ChevronRightIcon />}</span>
			</button>
			{!usable ? null : (
				<StartRow
					data-hatchway-start="hatchway"
					disabled={making.pending}
					onStart={() => void start({ machine: hatchway as MachineId })}
				>
					{t("railNew")}
				</StartRow>
			)}
			{!usable || !open || railway === undefined || railwayAccount === null ? null : (
				<StartRow
					data-hatchway-start="railway"
					disabled={making.pending}
					onStart={() => void start({ machine: railway as MachineId })}
				>
					{t("railNewOnRailway")}
				</StartRow>
			)}
			<ErrorLine text={making.error} />
			{!open ? null : account === null ? (
				<p className={styles.note} data-hatchway-rail-signed-out="">
					{t("railSignedOut")}
				</p>
			) : (
				<>
					{workspaces.size === 0 ? null : <p className={styles.note}>{t("railWorkspaces")}</p>}
					{byName(workspaces).map(([id, name]) => (
						<WorkspaceRow
							id={id as WorkspaceThingId}
							key={id}
							may={usable && !making.pending}
							name={name}
							onStart={(folder) => void start({ machine: id as MachineId, folder })}
							place={root}
						/>
					))}
					{computers.size === 0 ? null : <p className={styles.note}>{t("railComputers")}</p>}
					{byName(computers).map(([id, name]) => (
						<ComputerRow
							id={id as ConnectedMachineId}
							key={id}
							may={usable && !making.pending}
							name={name}
							onStart={() => void start({ machine: id as MachineId })}
							place={root}
						/>
					))}
				</>
			)}
			{project === undefined || starts.kind !== "ready" ? null : (
				<StartFrom
					held={starts.held}
					key={project}
					offersRailway={railwayAccount !== null}
					onClose={() => ask({ project: undefined })}
					workspace={project}
				/>
			)}
		</nav>
	);
}

const byName = (names: ReadonlyMap<string, string>) => [...names].toSorted((a, b) => a[1].localeCompare(b[1]));

function StartRow({
	children,
	disabled,
	onStart,
	...data
}: {
	readonly children: ReactNode;
	readonly disabled: boolean;
	readonly onStart: () => void;
	readonly "data-hatchway-start": string;
}) {
	return (
		<button {...data} className={styles.row} disabled={disabled} onClick={onStart} style={depth(1)} type="button">
			<span className={styles.lead}>
				<AddIcon />
			</span>
			<span className={styles.name}>{children}</span>
		</button>
	);
}

/** One workspace: a press starts a session on a copy of it. One that can't be copied yet says why instead. */
function WorkspaceRow({
	place,
	id,
	name,
	may,
	onStart,
}: {
	readonly place: WorkspaceId;
	readonly id: WorkspaceThingId;
	readonly name: string;
	readonly may: boolean;
	readonly onStart: (folder: string) => void;
}) {
	const { t } = useMessages(messages);
	const hold = useThing(Workspace, place, id, WORKSPACE_ROW);
	if (hold.kind !== "ready") return null;
	const { repo, repoDir, phase, ready, error, step } = hold.held.data;
	const why =
		ready && phase !== "deleting"
			? ""
			: phase === "provisioning"
				? t("workspaceBuildingWhy", step)
				: phase === "deleting"
					? t("workspaceDeletingWhy")
					: t("workspaceFailedWhy", error);
	const usable = may && why === "";
	return (
		<button
			className={styles.row}
			data-hatchway-workspace={name}
			disabled={!usable}
			onClick={() => onStart(repoDir)}
			style={depth(1)}
			title={why === "" ? t("railStartFrom", name) : why}
			type="button"
		>
			<span className={styles.lead}>
				<SandboxIcon size={16} />
			</span>
			<span className={styles.name}>{name}</span>
			<span className={styles.end}>{why !== "" ? why : repo.split("/")[1] === name ? "" : repo.split("/")[1]}</span>
		</button>
	);
}

/** One connected computer: a press starts a session on it, in a new folder. One that is offline says so. */
function ComputerRow({
	place,
	id,
	name,
	may,
	onStart,
}: {
	readonly place: WorkspaceId;
	readonly id: ConnectedMachineId;
	readonly name: string;
	readonly may: boolean;
	readonly onStart: () => void;
}) {
	const { t } = useMessages(messages);
	const hold = useThing(ConnectedMachine, place, id, COMPUTER_ROW);
	if (hold.kind !== "ready") return null;
	const { online } = hold.held.data;
	return (
		<button
			className={styles.row}
			data-hatchway-computer={name}
			disabled={!may || !online}
			onClick={onStart}
			style={depth(1)}
			title={online ? t("railStartOn", name) : t("machineOffline")}
			type="button"
		>
			<span className={styles.lead}>
				<MachineIcon size={16} />
			</span>
			<span className={styles.name}>{name}</span>
			<span className={styles.end}>{online ? "" : t("machineOffline")}</span>
		</button>
	);
}

export const HATCHWAY_SECTION: CodingRailSection = {
	slot: "body",
	part: sandboxesPlugin.id("rail"),
	// Under the pinned sessions, above Pi's own places.
	order: 31,
	component: HatchwaySection,
};
