// The sidebar's Hatchway group: a new sandbox session one press away, the same on the person's own Railway account where
// it is linked, the account's workspaces, each starting a session on a copy of it, and its connected computers. Each opens
// a start screen (`drafts.tsx`): the session is made at its first message, and nobody's default changes. A Pi project's menu opens the dialog drawn here (`start-from.tsx`).

import { bool, Pi, type ThingId, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import type { MachineId } from "@earendil-works/pi-roam/v1/environments";
import {
	AddIcon,
	ChevronRightIcon,
	KeyboardArrowDownIcon,
	plugin,
	useHeld,
	useLinks,
	useMessages,
	usePageSlot,
	useThing,
	useWorkspace,
} from "@earendil-works/pi-roam/v1/web";
import type { CodingRailSection, RailAction } from "@earendil-works/pi-roam/v1/web/coding";
import { type CSSProperties, type ReactNode, useEffect, useLayoutEffect, useSyncExternalStore } from "react";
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
import { draftRoute } from "./drafts.tsx";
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

const WORKSPACE_ROW = ["repo", "phase", "ready", "error", "step"] as const;
const COMPUTER_ROW = ["online"] as const;
const PLACE = [] as const;
const NOTHING = [] as const;

const depth = (of: number): CSSProperties => ({ "--depth": of }) as CSSProperties;

/** Whether this person may start from a project (an owner), the project whose dialog is open, and an empty start. */
type Asked = {
	readonly may: boolean;
	readonly project: WorkspaceId | undefined;
	/** Opens the start screen of an empty sandbox's session; none where this person can start none. */
	readonly start: (() => void) | undefined;
};
let asked: Asked = { may: false, project: undefined, start: undefined };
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

/** A session on Hatchway: with a Pi project's code on its row, with nothing at Global. */
export const START_FROM: RailAction = {
	id: sandboxesPlugin.id("start-from"),
	title: messages.message("startFrom"),
	order: 21,
	icon: () => <SandboxIcon size={20} />,
	appliesTo: (row) =>
		row.kind === "workspace" &&
		(row.workspaceKind === Pi.name ? asked.start !== undefined : asked.may && row.workspaceKind === Project.name),
	run: async (row) => {
		if (row.kind === "workspace" && row.workspaceKind === Pi.name) asked.start?.();
		else ask({ project: row.workspace });
	},
};

function HatchwaySection({ root }: { readonly root: WorkspaceId }) {
	const { t } = useMessages(messages);
	const links = useLinks();
	const [open, setOpen] = usePageSlot(Open, "all");
	const place = useWorkspace(root, PLACE);
	const make = place.kind === "ready" ? place.held.can.make : undefined;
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
	const usable = typeof account === "string" && make?.makeWorkspace !== undefined;
	const { open: openAt } = links;
	useEffect(() => {
		if (!usable || hatchway === undefined) return;
		const piece = draftRoute.format({ place: root, machine: hatchway as MachineId, code: false });
		ask({
			start: () => openAt({ kind: "thing", workspace: root, thing: hatchway as ThingId }, { kind: "piece", piece }),
		});
		return () => ask({ start: undefined });
	}, [usable, hatchway, root, openAt]);
	// The rail lists the Hatchway machine among Global's things, for its start screen; this group is its row. A sheet of
	// the script's own: the page's policy takes no inline style.
	useLayoutEffect(() => {
		if (hatchway === undefined) return;
		const row = `[data-coding-thing="${CSS.escape(hatchway)}"]`;
		const sheet = new CSSStyleSheet();
		sheet.replaceSync(`li:has(${row}):not(:has(li ${row})) { display: none; }`);
		document.adoptedStyleSheets.push(sheet);
		return () => {
			document.adoptedStyleSheets = document.adoptedStyleSheets.filter((each) => each !== sheet);
		};
	}, [hatchway]);
	// Not let in on it here, or not known yet.
	if (hatchway === undefined || account === undefined) return null;
	/** Opens the start screen of a session there: it is made at its first message. */
	const start = (machine: string, project?: WorkspaceId, code = false): void => {
		const draft = { place: project ?? root, machine: machine as MachineId, code };
		links.open(
			{ kind: "thing", workspace: root, thing: hatchway as ThingId },
			{ kind: "piece", piece: draftRoute.format(draft) },
		);
	};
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
				<StartRow data-hatchway-start="hatchway" onStart={() => start(hatchway)}>
					{t("railNew")}
				</StartRow>
			)}
			{!usable || !open || railway === undefined || railwayAccount === null ? null : (
				<StartRow data-hatchway-start="railway" onStart={() => start(railway)}>
					{t("railNewOnRailway")}
				</StartRow>
			)}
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
							may={usable}
							name={name}
							onStart={() => start(id)}
							place={root}
						/>
					))}
					{computers.size === 0 ? null : <p className={styles.note}>{t("railComputers")}</p>}
					{byName(computers).map(([id, name]) => (
						<ComputerRow
							id={id as ConnectedMachineId}
							key={id}
							may={usable}
							name={name}
							onStart={() => start(id)}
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
					onStart={(provider, code) => {
						ask({ project: undefined });
						start(provider === "railway" && railway !== undefined ? railway : hatchway, project, code);
					}}
					workspace={project}
				/>
			)}
		</nav>
	);
}

const byName = (names: ReadonlyMap<string, string>) => [...names].toSorted((a, b) => a[1].localeCompare(b[1]));

function StartRow({
	children,
	onStart,
	...data
}: {
	readonly children: ReactNode;
	readonly onStart: () => void;
	readonly "data-hatchway-start": string;
}) {
	return (
		<button {...data} className={styles.row} onClick={onStart} style={depth(1)} type="button">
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
	readonly onStart: () => void;
}) {
	const { t } = useMessages(messages);
	const hold = useThing(Workspace, place, id, WORKSPACE_ROW);
	if (hold.kind !== "ready") return null;
	const { repo, phase, ready, error, step } = hold.held.data;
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
			onClick={onStart}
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
