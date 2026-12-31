// The sidebar's Fleet: every sandbox of the Hatchway account and its connected computers, each with its state. Closed it
// is one line with how many there are. Those running or with a session here are listed first; the ones asleep are a
// fold of their own, for there can be many. A press opens the session working on a sandbox, else what can be done with
// it. For Pi's owners: anyone else's page has no such group.

import { IconButton } from "@earendil-works/elanor-react";
import { bool, type ThingId, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import type { MachineId } from "@earendil-works/pi-roam/v1/environments";
import {
	ChevronRightIcon,
	ConfirmSheet,
	type Held,
	KeyboardArrowDownIcon,
	LayersIcon,
	Menu,
	MoreHorizIcon,
	plugin,
	useAction,
	useHeld,
	useLinks,
	useMessages,
	usePageSlot,
	usePopup,
	useThing,
	useWorkspace,
} from "@earendil-works/pi-roam/v1/web";
import type { CodingRailSection } from "@earendil-works/pi-roam/v1/web/coding";
import { type CSSProperties, type ReactNode, useState } from "react";
import {
	ConnectedMachine,
	type ConnectedMachineId,
	Fleet,
	type FleetItem,
	NewSandbox,
	type NewSandboxId,
} from "./contract.ts";
import { draftRoute } from "./drafts.tsx";
import styles from "./fleet.module.css";
import { messages } from "./messages.ts";
import { NEW_SANDBOX_READ } from "./new-sandbox-settings.tsx";
import { sandboxesPlugin } from "./plugin.ts";
import rail from "./rail.module.css";
import { useKindNames } from "./start-where.ts";

const slot = plugin("hatchway-sandboxes").pageSlot<boolean>;
const Open = slot("fleet", { initial: false, stored: { version: 1, schema: bool() } });
const Asleep = slot("fleet-asleep", { initial: false, stored: { version: 1, schema: bool() } });

const READ = ["items", "asked"] as const;
const COMPUTER = ["online"] as const;
const PLACE = [] as const;

const depth = (of: number): CSSProperties => ({ "--depth": of }) as CSSProperties;

function FleetSection({ root }: { readonly root: WorkspaceId }) {
	const hold = useHeld(Fleet, {}, READ);
	if (hold.kind !== "ready") return null;
	return <FleetGroup held={hold.held} root={root} />;
}

function FleetGroup({ root, held }: { readonly root: WorkspaceId; readonly held: Held<typeof Fleet, typeof READ> }) {
	const { t } = useMessages(messages);
	const [open, setOpen] = usePageSlot(Open, "all");
	const [asleep, setAsleep] = usePageSlot(Asleep, "all");
	const [deleting, setDeleting] = useState<FleetItem | undefined>(undefined);
	const computers = [...useKindNames(root, ConnectedMachine)].toSorted((a, b) => a[1].localeCompare(b[1]));
	const startOn = useStartOn(root);
	const { items, asked } = held.data;
	if (asked === "signed-out") return null;
	const awake = items.filter(isAwake);
	const rest = items.filter((item) => !isAwake(item));
	const row = (item: FleetItem) => (
		<SandboxRow held={held} item={item} key={item.box} onDelete={() => setDeleting(item)} />
	);
	return (
		<nav aria-label={t("fleetTitle")} data-hatchway-fleet={open ? "open" : "folded"}>
			<Fold count={items.length + computers.length} icon={<LayersIcon size={18} />} onToggle={setOpen} open={open}>
				{t("fleetTitle")}
			</Fold>
			{!open ? null : (
				<>
					<p className={rail.note}>{t("fleetSandboxes")}</p>
					{asked === "waiting" ? <p className={styles.said}>{t("fleetWaiting")}</p> : null}
					{asked === "failed" ? <p className={styles.said}>{t("fleetStale")}</p> : null}
					{asked === "ok" && items.length === 0 ? <p className={styles.said}>{t("fleetEmpty")}</p> : null}
					{awake.map(row)}
					{rest.length === 0 ? null : (
						<Fold at={1} count={rest.length} data="asleep" onToggle={setAsleep} open={asleep}>
							{t("fleetAsleep")}
						</Fold>
					)}
					{asleep ? rest.map(row) : null}
					{computers.length === 0 ? null : <p className={rail.note}>{t("fleetComputers")}</p>}
					{computers.map(([id, name]) => (
						<ComputerRow id={id as ConnectedMachineId} key={id} name={name} onStart={startOn} root={root} />
					))}
				</>
			)}
			{deleting === undefined ? null : (
				<ConfirmSheet
					act={t("deleteSandboxAct")}
					danger
					data={{ "data-hatchway-fleet-delete": deleting.name }}
					onClose={() => setDeleting(undefined)}
					onConfirm={async (ctx) => {
						await held.plain.remove({ box: deleting.box }, ctx);
					}}
					text={t("fleetDeleteText", deleting.sessionName, deleting.ours, deleting.recoverable)}
					title={t("fleetDeleteTitle", deleting.name)}
				/>
			)}
		</nav>
	);
}

/** Listed above the fold: at work, or a session's here. */
const isAwake = ({ facts, session }: FleetItem): boolean =>
	facts.state === "running" || facts.state === "starting" || session !== null;

function Fold({
	open,
	onToggle,
	count,
	icon,
	at = 0,
	data = "all",
	children,
}: {
	readonly open: boolean;
	readonly onToggle: (open: boolean) => void;
	readonly count: number;
	readonly icon?: ReactNode;
	readonly at?: number;
	readonly data?: string;
	readonly children: string;
}) {
	return (
		<button
			aria-expanded={open}
			className={rail.row}
			data-hatchway-fleet-fold={data}
			onClick={() => onToggle(!open)}
			style={depth(at)}
			type="button"
		>
			<span className={rail.lead}>{icon ?? (open ? <KeyboardArrowDownIcon /> : <ChevronRightIcon />)}</span>
			<span className={rail.name}>{children}</span>
			<span className={styles.count}>
				{count}
				{icon === undefined ? null : open ? <KeyboardArrowDownIcon /> : <ChevronRightIcon />}
			</span>
		</button>
	);
}

/** A row: its press, and its menu beside it. `dot` is its state, told in words by `title`. */
function Row({
	name,
	end,
	title,
	dot,
	data,
	onPress,
	menu,
	error,
}: {
	readonly name: string;
	readonly end: string;
	readonly title: string;
	readonly dot: "on" | "asleep" | "off";
	readonly data: { readonly [key: `data-${string}`]: string };
	readonly onPress: (() => void) | undefined;
	readonly menu: ReactNode;
	readonly error?: string | undefined;
}) {
	const { t } = useMessages(messages);
	const popup = usePopup();
	return (
		<div {...data}>
			<div className={styles.line}>
				<button
					className={rail.row}
					onClick={onPress ?? ((event) => popup.onOpenChange(true, { event: event.nativeEvent }))}
					style={depth(1)}
					title={title}
					type="button"
				>
					<span className={rail.lead}>
						<span className={styles.dot} data-state={dot} />
					</span>
					<span className={rail.name}>{name}</span>
					<span className={rail.end}>{end}</span>
				</button>
				<Menu.Root popup={popup}>
					<Menu.Trigger
						render={
							<IconButton
								aria-label={t("fleetMore", name)}
								className={styles.more}
								data-hatchway-fleet-more={name}
								density="compact"
								hierarchy="tertiary"
							>
								<MoreHorizIcon />
							</IconButton>
						}
					/>
					<Menu.Portal>
						<Menu.Positioner align="end" sideOffset={4}>
							<Menu.Popup data-hatchway-fleet-menu={name}>
								<p className={styles.about}>{title}</p>
								{menu}
							</Menu.Popup>
						</Menu.Positioner>
					</Menu.Portal>
				</Menu.Root>
			</div>
			{error === undefined || error === "" ? null : (
				<p className={styles.said} role="alert">
					{error}
				</p>
			)}
		</div>
	);
}

function SandboxRow({
	item,
	held,
	onDelete,
}: {
	readonly item: FleetItem;
	readonly held: Held<typeof Fleet, typeof READ>;
	readonly onDelete: () => void;
}) {
	const { t } = useMessages(messages);
	const links = useLinks();
	const acting = useAction(held);
	const { box, name, facts, session, sessionName, template, ours, thing } = item;
	const on = facts.online && (facts.state === "running" || facts.state === "starting");
	const state = !facts.online
		? t("machineOffline")
		: facts.state === "running"
			? t("stateRunning")
			: facts.state === "starting"
				? t("stateStarting")
				: facts.state === "napping"
					? t("stateNapping")
					: facts.state === "stopped"
						? t("stateStopped")
						: t("stateUnknown");
	const belongs =
		template !== ""
			? t("fleetTemplateOf", template)
			: session !== null
				? sessionName
				: ours
					? t("fleetNoSession")
					: t("fleetElsewhere");
	const where = item.provider === "railway" ? "Railway" : facts.runner;
	const size = facts.vcpus > 0 ? `${facts.vcpus}\u00a0vCPU,\u00a0${Math.round(facts.memMib / 1024)}\u00a0GB` : "";
	const openSession =
		session === null ? undefined : () => links.open({ kind: "workspace", workspace: session as WorkspaceId });
	const settings =
		session === null || thing === ""
			? undefined
			: () =>
					links.open(
						{ kind: "thing", workspace: session as WorkspaceId, thing: thing as unknown as ThingId },
						{ kind: "settings" },
					);
	return (
		<Row
			data={{ "data-hatchway-fleet-sandbox": name, "data-state": facts.state }}
			dot={on ? "on" : facts.online && facts.state === "napping" ? "asleep" : "off"}
			end={acting.pending ? "…" : template !== "" ? t("fleetTemplateShort") : belongs}
			error={acting.error}
			menu={
				<>
					{openSession === undefined ? null : <Menu.Item onClick={openSession}>{t("fleetOpenSession")}</Menu.Item>}
					{settings === undefined ? null : <Menu.Item onClick={settings}>{t("fleetSettings")}</Menu.Item>}
					{template !== "" || !facts.online ? null : facts.state === "running" ? (
						<Menu.Item
							data-hatchway-fleet-nap=""
							disabled={acting.pending}
							onClick={() => void acting.run((ctx) => held.plain.nap({ box }, ctx))}
						>
							{t("fleetNap")}
						</Menu.Item>
					) : facts.state === "napping" || facts.state === "stopped" ? (
						<Menu.Item
							data-hatchway-fleet-wake=""
							disabled={acting.pending}
							onClick={() => void acting.run((ctx) => held.plain.wake({ box }, ctx))}
						>
							{t("fleetWake")}
						</Menu.Item>
					) : null}
					{template !== "" || !facts.online ? null : (
						<Menu.Item data-hatchway-fleet-remove="" disabled={acting.pending} onClick={onDelete}>
							{t("fleetDelete")}
						</Menu.Item>
					)}
				</>
			}
			name={name}
			onPress={openSession}
			title={[state, belongs, where, size].filter((each) => each !== "").join(" · ")}
		/>
	);
}

function ComputerRow({
	root,
	id,
	name,
	onStart,
}: {
	readonly root: WorkspaceId;
	readonly id: ConnectedMachineId;
	readonly name: string;
	readonly onStart: ((machine: string) => void) | undefined;
}) {
	const { t } = useMessages(messages);
	const links = useLinks();
	const hold = useThing(ConnectedMachine, root, id, COMPUTER);
	if (hold.kind !== "ready") return null;
	const { online } = hold.held.data;
	const settings = () =>
		links.open({ kind: "thing", workspace: root, thing: id as unknown as ThingId }, { kind: "settings" });
	return (
		<Row
			data={{ "data-hatchway-computer": name }}
			dot={online ? "on" : "off"}
			end={online ? "" : t("machineOffline")}
			menu={
				<>
					{onStart === undefined ? null : (
						<Menu.Item data-hatchway-fleet-start="" disabled={!online} onClick={() => onStart(id)}>
							{t("fleetStart")}
						</Menu.Item>
					)}
					<Menu.Item onClick={settings}>{t("fleetSettings")}</Menu.Item>
				</>
			}
			name={name}
			onPress={settings}
			title={online ? t("machineOnline") : t("machineOffline")}
		/>
	);
}

/** Opens the start screen of a session on a computer; none where this person can start none. */
function useStartOn(root: WorkspaceId): ((machine: string) => void) | undefined {
	const links = useLinks();
	const place = useWorkspace(root, PLACE);
	const [hatchway] = useKindNames(root, NewSandbox).keys();
	const sandbox = useThing(NewSandbox, root, hatchway as NewSandboxId | undefined, NEW_SANDBOX_READ);
	const signedIn = sandbox.kind === "ready" && sandbox.held.data.account !== null;
	const make = place.kind === "ready" ? place.held.can.make?.makeWorkspace : undefined;
	if (hatchway === undefined || !signedIn || make === undefined) return undefined;
	return (machine) =>
		links.open(
			{ kind: "thing", workspace: root, thing: hatchway as ThingId },
			{ kind: "piece", piece: draftRoute.format({ place: root, machine: machine as MachineId, code: false }) },
		);
}

export const FLEET_SECTION: CodingRailSection = {
	slot: "body",
	part: sandboxesPlugin.id("fleet"),
	// Right under the Hatchway group.
	order: 32,
	component: FleetSection,
};
