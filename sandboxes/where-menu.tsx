// Where sessions started here will work: the start screen's dropdown beside Send (`docs/where.md`). One closed
// button shows the choice with its mark (This Pi's laptop, a computer's servers, a sandbox's cube) and name; Pi's Menu
// opens above it with This Pi, the place's other computers under Connected (Hatchway's own connected computers first,
// then SSH hosts, Radius machines and any other machine, by name), the account's workspaces under From a workspace
// (name and repository; one still building or failed is shown, not choosable, with why) and the two new sandboxes under
// New sandbox. Choosing a workspace writes its repository folder on its machine as the place's default. It
// reads the sentence over the field: a folder or machine picked there by hand wins for this session, and the button
// and frame show what the session will really use. The place's own choice is kept as its Session defaults'
// location (`use-for-new.ts`); a reader who may not edit them gets the button read only, why in its tooltip.

import { Button, Tooltip } from "@earendil-works/elanor-react";
import { type AnyKind, type IdOf, idOf, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import { type MachineId, ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import { RadiusMachine } from "@earendil-works/pi-roam/v1/radius";
import { SshHost } from "@earendil-works/pi-roam/v1/ssh";
import {
	CheckIcon,
	KeyboardArrowDownIcon,
	Menu,
	useMessages,
	usePopup,
	useThing,
	useThings,
} from "@earendil-works/pi-roam/v1/web";
import { type MachinesHold, useMachines } from "@earendil-works/pi-roam/v1/web/environments";
import type { ComposerButtonProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { useLayoutEffect, useMemo, useState } from "react";
import {
	ConnectedMachine,
	type ConnectedMachineId,
	NewRailwaySandbox,
	type NewRailwaySandboxId,
	NewSandbox,
	type NewSandboxId,
	Sandbox,
	Workspace,
	type WorkspaceThingId,
} from "./contract.ts";
import { MachineIcon, SandboxIcon, ThisPiIcon } from "./icon.tsx";
import { messages } from "./messages.ts";
import { NEW_RAILWAY_READ, NEW_SANDBOX_READ } from "./new-sandbox-settings.tsx";
import { useForNew, type WhereChoice } from "./use-for-new.ts";

/** What a workspace's row in the dropdown reads. */
const WHERE_WORKSPACE_READ = ["repo", "repos", "repoDir", "phase", "ready", "error", "step"] as const;

/** One machine row as the machine picker lists it. */
type MachineRow = Extract<MachinesHold, { readonly kind: "ready" }>["rows"][number];

/** What a connected computer's item reads. */
const ONLINE = ["online"] as const;

/** What a place's machines are, as the dropdown and the frame read them. */
type PlaceMachines = {
	/** Every list is in (a loading list says nothing yet). */
	readonly ready: boolean;
	readonly rows: readonly MachineRow[];
	readonly thisDevice: MachineId | undefined;
	readonly newSandbox: { readonly id: NewSandboxId; readonly name: string } | undefined;
	readonly newRailway: { readonly id: NewRailwaySandboxId; readonly name: string } | undefined;
	/** The things of each kind, by id. */
	readonly connected: ReadonlySet<string>;
	readonly ssh: ReadonlySet<string>;
	readonly radius: ReadonlySet<string>;
	readonly sandboxes: ReadonlySet<string>;
	/** The account's workspaces at the place, by thing id, with the name each goes by. */
	readonly workspaces: ReadonlyMap<string, string>;
};

/** A kind's one seeded thing at `workspace`: the last row not hidden, as `useNearestDefaults` reads its list. */
function useKindThing<K extends AnyKind>(workspace: WorkspaceId, Kind: K) {
	const things = useThings(workspace, { kind: Kind });
	const ready = things.kind === "ready";
	const row = ready ? things.rows.findLast((each) => !each.hidden) : undefined;
	const id = row === undefined ? undefined : idOf(Kind, row);
	return {
		ready,
		item: id === undefined ? undefined : { id: id as IdOf<K>, name: row?.name ?? "" },
	};
}

/** The ids of every thing of `Kind` at `workspace`. */
function useKindThings<K extends AnyKind>(workspace: WorkspaceId, Kind: K) {
	const things = useThings(workspace, { kind: Kind });
	const ready = things.kind === "ready";
	const ids = useMemo(() => {
		const found = new Set<string>();
		if (things.kind === "ready")
			for (const row of things.rows) {
				const id = idOf(Kind, row);
				if (id !== undefined) found.add(id);
			}
		return found;
	}, [things, Kind]);
	return { ready, ids };
}

/** The names of every thing of `Kind` at `workspace`, by thing id, in list order. */
function useKindNames<K extends AnyKind>(workspace: WorkspaceId, Kind: K) {
	const things = useThings(workspace, { kind: Kind });
	const ready = things.kind === "ready";
	const named = useMemo(() => {
		const found = new Map<string, string>();
		if (things.kind === "ready")
			for (const row of things.rows) {
				const id = idOf(Kind, row);
				if (id !== undefined) found.set(id, row.name);
			}
		return found;
	}, [things, Kind]);
	return { ready, named };
}

/** New sandbox as `workspace` has it: its id, its name, and whether it can be used now. */
export function useNewSandbox(
	workspace: WorkspaceId,
): { readonly id: NewSandboxId; readonly name: string; readonly ready: boolean } | undefined {
	const one = useKindThing(workspace, NewSandbox);
	const machines = useMachines(workspace);
	const item = one.item;
	if (item === undefined) return undefined;
	const machine = machines.kind === "ready" ? machines.rows.find((each) => each.machine === item.id) : undefined;
	return { id: item.id, name: item.name, ready: machine?.status === "ready" && machine.access === "use" };
}

/** The place's machines (see `PlaceMachines`). */
function usePlaceMachines(workspace: WorkspaceId): PlaceMachines {
	const machines = useMachines(workspace);
	const sandbox = useKindThing(workspace, NewSandbox);
	const railway = useKindThing(workspace, NewRailwaySandbox);
	const device = useKindThing(workspace, ThisDevice);
	const connected = useKindThings(workspace, ConnectedMachine);
	const ssh = useKindThings(workspace, SshHost);
	const radius = useKindThings(workspace, RadiusMachine);
	const sandboxes = useKindThings(workspace, Sandbox);
	const workspaces = useKindNames(workspace, Workspace);
	return useMemo(
		() => ({
			ready:
				machines.kind === "ready" &&
				sandbox.ready &&
				railway.ready &&
				device.ready &&
				connected.ready &&
				ssh.ready &&
				radius.ready &&
				sandboxes.ready &&
				workspaces.ready,
			rows: machines.kind === "ready" ? machines.rows : [],
			thisDevice: device.item?.id as MachineId | undefined,
			newSandbox: sandbox.item,
			newRailway: railway.item,
			connected: connected.ids,
			ssh: ssh.ids,
			radius: radius.ids,
			sandboxes: sandboxes.ids,
			workspaces: workspaces.named,
		}),
		[machines, sandbox, railway, device, connected, ssh, radius, sandboxes, workspaces],
	);
}

/** What the start screen's sentence says of where the session will work. */
type Said =
	| { readonly kind: "loading" }
	| { readonly kind: "default" }
	| { readonly kind: "this-pi" }
	| { readonly kind: "named"; readonly name: string };

/** What the dropdown and the frame show the session will use. */
export type StartWhere =
	| { readonly kind: "loading" }
	| { readonly kind: "this-pi" }
	| { readonly kind: "hatchway"; readonly machine: MachineId }
	| { readonly kind: "railway"; readonly machine: MachineId }
	| { readonly kind: "workspace"; readonly machine: MachineId; readonly name: string }
	| { readonly kind: "machine"; readonly machine: MachineId; readonly name: string };

/** The text after `marker` inside `within`, in document order. */
function textAfter(marker: Node, within: Element): string {
	const walker = document.createTreeWalker(within, NodeFilter.SHOW_TEXT);
	let text = "";
	for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
		// The marker's own words follow it too, as its contents.
		if (!marker.contains(node) && (marker.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0)
			text += node.textContent ?? "";
	}
	return text.trim();
}

/** Reads the start sentence (`[data-coding-start-places]`) into `Said`. */
function readSaid(sentence: Element): Said {
	const scratch = sentence.querySelector("[data-coding-start-scratch]");
	if (scratch !== null) {
		// "without a project" or "without a project at <machine>": the joining words are the only element.
		const joiner = scratch.querySelector("span");
		if (joiner === null) return { kind: "this-pi" };
		const name = textAfter(joiner, scratch);
		return name === "" ? { kind: "this-pi" } : { kind: "named", name };
	}
	const picker = sentence.querySelector("[data-sessions-location]");
	if (picker !== null) {
		// A folder's phrase: "~/code/pi" on This Pi, "~/code/pi at build-box" off it.
		const joiner = picker.querySelector("[data-sessions-location-joiner]");
		if (joiner === null) return { kind: "this-pi" };
		const name = textAfter(joiner, picker);
		return name === "" ? { kind: "this-pi" } : { kind: "named", name };
	}
	if ((sentence.textContent ?? "").trim() === "") return { kind: "loading" };
	// A project at its own default folder ("Work on <place>" with Change folder, or alone).
	return { kind: "default" };
}

/** The same `Said` as `a` (a change of the DOM that reads the same renders nothing). */
function sameSaid(a: Said, b: Said): boolean {
	return a.kind === b.kind && (a.kind !== "named" || (b.kind === "named" && a.name === b.name));
}

/** What the start screen's sentence says now (see `Said`), following the sentence's changes. */
function useSaid(): Said {
	const [said, setSaid] = useState<Said>({ kind: "loading" });
	useLayoutEffect(() => {
		const sentence = document.querySelector("[data-coding-start-places]");
		if (sentence === null) return;
		const read = () => {
			const next = readSaid(sentence);
			setSaid((before) => (sameSaid(before, next) ? before : next));
		};
		read();
		const observer = new MutationObserver(read);
		observer.observe(sentence, { childList: true, characterData: true, subtree: true });
		return () => observer.disconnect();
	}, []);
	return said;
}

/** The effective where from `forNew`'s choice, the place's machines and the sentence's `said`. */
function resolveStart(place: PlaceMachines, forNew: ReturnType<typeof useForNew>, said: Said): StartWhere {
	if (!place.ready || said.kind === "loading" || forNew.nearest.kind === "loading") return { kind: "loading" };
	let id: WhereChoice;
	if (said.kind === "this-pi") id = "this-pi";
	else if (said.kind === "named") {
		const row = place.rows.find((each) => each.name === said.name);
		const workspace = [...place.workspaces].find(([, name]) => name === said.name);
		// A machine no longer there falls back to This Pi, as a session's start does.
		if (row !== undefined) id = row.machine === place.thisDevice ? "this-pi" : row.machine;
		else if (workspace !== undefined) id = workspace[0] as MachineId;
		else id = "this-pi";
	} else {
		id = forNew.choice;
		if (id !== "this-pi") {
			const known =
				id === place.newSandbox?.id ||
				id === place.newRailway?.id ||
				place.workspaces.has(id) ||
				place.rows.some((each) => each.machine === id);
			if (!known) id = "this-pi";
		}
	}
	if (id === "this-pi" || id === place.thisDevice) return { kind: "this-pi" };
	if (id === place.newSandbox?.id) return { kind: "hatchway", machine: id };
	if (id === place.newRailway?.id) return { kind: "railway", machine: id };
	const workspaceName = place.workspaces.get(id);
	if (workspaceName !== undefined) return { kind: "workspace", machine: id, name: workspaceName };
	const row = place.rows.find((each) => each.machine === id);
	return row === undefined ? { kind: "this-pi" } : { kind: "machine", machine: id, name: row.name };
}

/** What the dropdown and the frame read of the start screen. */
function useStartChoice(workspace: WorkspaceId) {
	const forNew = useForNew(workspace);
	const place = usePlaceMachines(workspace);
	const said = useSaid();
	const where = resolveStart(place, forNew, said);
	return { forNew, place, where };
}

/** What the dropdown and the frame show the start screen's session will use (see `StartWhere`). */
export function useStartWhere(workspace: WorkspaceId): StartWhere {
	return useStartChoice(workspace).where;
}

/** The dropdown, beside Send on a start screen; nothing inside a session. */
export function WhereMenuPart({ where, focus }: ComposerButtonProps) {
	if (where.session !== undefined) return null;
	return <WhereMenu workspace={where.workspace} focus={focus} />;
}

/** The closed button's mark for `where`: this Mac's laptop, a computer's servers, a sandbox's cube. */
function WhereMark({ where }: { readonly where: StartWhere }) {
	if (where.kind === "this-pi") return <ThisPiIcon size={16} />;
	if (where.kind === "hatchway" || where.kind === "railway" || where.kind === "workspace")
		return <SandboxIcon size={16} />;
	return <MachineIcon size={16} />;
}

type MachineItemProps = {
	readonly row: MachineRow;
	readonly workspace: WorkspaceId;
	readonly checked: boolean;
	readonly onPick: () => void;
};

/** One of Hatchway's connected computers: the hub says whether it is online, before anyone tried to reach it. */
function ConnectedItem(props: MachineItemProps) {
	// Only a connected computer's row is drawn by this one, so its id is one of that kind's.
	const held = useThing(ConnectedMachine, props.workspace, props.row.machine as string as ConnectedMachineId, ONLINE);
	return <MachineItem {...props} offline={held.kind === "ready" && !held.held.data.online} />;
}

/** Holds a connected computer ahead, so the open menu knows at once that it is offline and its rows never move. */
function HeldAhead({ row, workspace }: Pick<MachineItemProps, "row" | "workspace">) {
	useThing(ConnectedMachine, workspace, row.machine as string as ConnectedMachineId, ONLINE);
	return null;
}

/** One computer of the menu; offline as given, or as the last try to reach it found. */
function MachineItem({ row, checked, onPick, offline = false }: MachineItemProps & { readonly offline?: boolean }) {
	const { t } = useMessages(messages);
	const away = offline || row.status === "unavailable";
	return (
		<Menu.Item
			aria-current={checked ? "true" : undefined}
			data-checked={checked ? "" : undefined}
			data-hatchway-where-item={row.machine}
			disabled={away}
			endAdornment={checked ? <CheckIcon /> : undefined}
			icon={<MachineIcon size={16} />}
			onClick={away ? undefined : onPick}
		>
			<span data-hatchway-where-text="">
				<span data-hatchway-where-label="">{row.name}</span>
				{away ? <span data-hatchway-where-sub="">{t("whereOffline")}</span> : null}
			</span>
		</Menu.Item>
	);
}

/** One of the account's workspaces: its name, its repository, and why it can't be chosen while it isn't ready. */
function WorkspaceItem({
	workspace,
	id,
	name,
	checked,
	onPick,
}: {
	readonly workspace: WorkspaceId;
	readonly id: WorkspaceThingId;
	readonly name: string;
	readonly checked: boolean;
	readonly onPick: (repoDir: string) => void;
}) {
	const { t } = useMessages(messages);
	// Only a workspace's row is drawn by this one, so its id is one of that kind's.
	const held = useThing(Workspace, workspace, id, WHERE_WORKSPACE_READ);
	const shown = held.kind === "ready" ? held.held.data : undefined;
	const primaryRepo = shown?.repo ?? "";
	const allRepos = shown?.repos ?? [];
	const phase = shown?.phase ?? "provisioning";
	const ready = shown?.ready ?? false;
	const failure = shown?.error ?? "";
	const step = shown?.step ?? "";
	const repoDir = shown?.repoDir ?? "";
	const repo = allRepos.length > 1 ? allRepos.join(", ") : primaryRepo;
	const usable = shown !== undefined && ready && phase !== "deleting";
	let why: string | undefined;
	if (shown === undefined) why = t("workspaceNotReady");
	else if (phase === "provisioning") why = t("workspaceBuildingWhy", step);
	else if (phase === "deleting") why = t("workspaceDeletingWhy");
	else if (!ready) why = t("workspaceFailedWhy", failure);
	else if (phase === "refreshing") why = t("workspaceRebuilding");
	const blocked = !usable;
	const pick = blocked ? undefined : () => onPick(repoDir);
	return (
		<Menu.Item
			aria-current={checked ? "true" : undefined}
			data-checked={checked ? "" : undefined}
			data-hatchway-where-item={id}
			disabled={blocked}
			endAdornment={checked ? <CheckIcon /> : undefined}
			icon={<SandboxIcon size={16} />}
			onClick={pick}
		>
			<span data-hatchway-where-text="">
				<span data-hatchway-where-label="">{name}</span>
				{repo === "" ? null : <span data-hatchway-where-sub="">{repo}</span>}
				{why === undefined ? null : (
					<span data-hatchway-where-sub="" data-hatchway-where-why="">
						{why}
					</span>
				)}
			</span>
		</Menu.Item>
	);
}

/** The dropdown (see the file's head). */
function WhereMenu({ workspace, focus }: { readonly workspace: WorkspaceId; readonly focus: () => void }) {
	const { t } = useMessages(messages);
	const popup = usePopup();
	const { forNew, place, where } = useStartChoice(workspace);
	const sandboxId = place.newSandbox?.id;
	const railwayId = place.newRailway?.id;
	const sandbox = useThing(NewSandbox, workspace, sandboxId, NEW_SANDBOX_READ);
	const railway = useThing(NewRailwaySandbox, workspace, railwayId, NEW_RAILWAY_READ);
	const hatchwayAccount = sandbox.kind === "ready" ? sandbox.held.data.account : undefined;
	const railwayAccount = railway.kind === "ready" ? railway.held.data.account : undefined;
	// Nothing while the defaults or the place's machines are still on their way: a guess would mislead.
	if (forNew.nearest.kind !== "ready" || !place.ready || where.kind === "loading") return null;
	const name =
		where.kind === "this-pi"
			? t("thisPi")
			: where.kind === "hatchway"
				? t("whereHatchway")
				: where.kind === "railway"
					? t("whereRailway")
					: where.kind === "workspace" || where.kind === "machine"
						? where.name
						: "";
	const mark = <WhereMark where={where} />;
	const closed = <span data-hatchway-where-name="">{name}</span>;
	if (forNew.choose === undefined) {
		const reason = forNew.error ?? t("sessionDefaultsByEditors");
		return (
			<Tooltip.Root>
				<Tooltip.Trigger
					render={
						<Button
							aria-disabled="true"
							data-hatchway-where={where.kind}
							data-hatchway-where-readonly=""
							density="compact"
							hierarchy="tertiary"
							iconEnd={<KeyboardArrowDownIcon />}
							iconStart={mark}
							type="button"
						/>
					}
				>
					{closed}
				</Tooltip.Trigger>
				<Tooltip.Portal>
					<Tooltip.Positioner>
						<Tooltip.Popup data-hatchway-where-reason="">{reason}</Tooltip.Popup>
					</Tooltip.Positioner>
				</Tooltip.Portal>
			</Tooltip.Root>
		);
	}
	const usable = place.rows.filter(
		(row) =>
			row.access === "use" &&
			row.machine !== place.thisDevice &&
			row.machine !== sandboxId &&
			row.machine !== railwayId &&
			!place.sandboxes.has(row.machine) &&
			!place.workspaces.has(row.machine),
	);
	const connected = usable.filter((row) => place.connected.has(row.machine));
	const ssh = usable.filter((row) => place.ssh.has(row.machine));
	const radius = usable.filter((row) => place.radius.has(row.machine));
	const other = usable.filter(
		(row) => !place.connected.has(row.machine) && !place.ssh.has(row.machine) && !place.radius.has(row.machine),
	);
	const machines = [...connected, ...ssh, ...radius, ...other];
	const sandboxRow = place.rows.find((row) => row.machine === sandboxId);
	const railwayRow = place.rows.find((row) => row.machine === railwayId);
	const hatchway =
		typeof hatchwayAccount === "string" && sandboxId !== undefined && sandboxRow?.status !== "unavailable";
	const railwayReady =
		typeof railwayAccount === "string" && railwayId !== undefined && railwayRow?.status !== "unavailable";
	const hatchwaySub = hatchwayAccount === null ? t("whereSignedOut") : t("whereNewSandboxLine");
	const railwaySub =
		hatchwayAccount === null
			? t("whereSignedOut")
			: railwayAccount === null || railwayAccount === undefined
				? t("whereRailwayNotLinked")
				: t("whereNewSandboxLine");
	const pick = (next: WhereChoice) => {
		forNew.choose?.(next);
		focus();
	};
	return (
		<>
			{connected.map((row) => (
				<HeldAhead key={row.machine} row={row} workspace={workspace} />
			))}
			<Menu.Root popup={popup}>
				<Menu.Trigger
					render={
						<Button
							data-hatchway-where={where.kind}
							density="compact"
							disabled={forNew.pending}
							hierarchy="tertiary"
							iconEnd={<KeyboardArrowDownIcon />}
							iconStart={mark}
							type="button"
						/>
					}
				>
					{closed}
				</Menu.Trigger>
				<Menu.Portal>
					<Menu.Positioner align="end" side="top" sideOffset={4}>
						<Menu.Popup data-hatchway-where-menu="">
							<Menu.Item
								aria-current={where.kind === "this-pi" ? "true" : undefined}
								data-checked={where.kind === "this-pi" ? "" : undefined}
								data-hatchway-where-item="this-pi"
								endAdornment={where.kind === "this-pi" ? <CheckIcon /> : undefined}
								icon={<ThisPiIcon size={16} />}
								onClick={() => pick("this-pi")}
							>
								<span data-hatchway-where-text="">
									<span data-hatchway-where-label="">{t("thisPi")}</span>
								</span>
							</Menu.Item>
							{machines.length === 0 ? null : (
								<Menu.Group>
									<Menu.GroupLabel data-hatchway-where-group="">{t("whereConnected")}</Menu.GroupLabel>
									{machines.map((row) => {
										const Item = place.connected.has(row.machine) ? ConnectedItem : MachineItem;
										return (
											<Item
												checked={where.kind === "machine" && where.machine === row.machine}
												key={row.machine}
												onPick={() => pick(row.machine)}
												row={row}
												workspace={workspace}
											/>
										);
									})}
								</Menu.Group>
							)}
							{place.workspaces.size === 0 ? null : (
								<Menu.Group>
									<Menu.GroupLabel data-hatchway-where-group="">{t("whereFromWorkspace")}</Menu.GroupLabel>
									{[...place.workspaces]
										.toSorted((a, b) => a[1].localeCompare(b[1]))
										.map(([id, name]) => (
											<WorkspaceItem
												checked={where.kind === "workspace" && where.machine === id}
												id={id as WorkspaceThingId}
												key={id}
												name={name}
												onPick={(repoDir) => {
													forNew.choose?.(id as MachineId, repoDir);
													focus();
												}}
												workspace={workspace}
											/>
										))}
								</Menu.Group>
							)}
							<Menu.Group>
								<Menu.GroupLabel data-hatchway-where-group="">{t("whereNewSandbox")}</Menu.GroupLabel>
								<Menu.Item
									aria-current={where.kind === "hatchway" ? "true" : undefined}
									data-checked={where.kind === "hatchway" ? "" : undefined}
									data-hatchway-where-item="hatchway"
									disabled={!hatchway}
									endAdornment={where.kind === "hatchway" ? <CheckIcon /> : undefined}
									icon={<SandboxIcon size={16} />}
									onClick={hatchway && sandboxId !== undefined ? () => pick(sandboxId) : undefined}
								>
									<span data-hatchway-where-text="">
										<span data-hatchway-where-label="">{t("whereHatchway")}</span>
										<span data-hatchway-where-sub="">{hatchwaySub}</span>
									</span>
								</Menu.Item>
								<Menu.Item
									aria-current={where.kind === "railway" ? "true" : undefined}
									data-checked={where.kind === "railway" ? "" : undefined}
									data-hatchway-where-item="railway"
									disabled={!railwayReady}
									endAdornment={where.kind === "railway" ? <CheckIcon /> : undefined}
									icon={<SandboxIcon size={16} />}
									onClick={railwayReady && railwayId !== undefined ? () => pick(railwayId) : undefined}
								>
									<span data-hatchway-where-text="">
										<span data-hatchway-where-label="">{t("whereRailway")}</span>
										<span data-hatchway-where-sub="">{railwaySub}</span>
									</span>
								</Menu.Item>
							</Menu.Group>
						</Menu.Popup>
					</Menu.Positioner>
				</Menu.Portal>
			</Menu.Root>
		</>
	);
}
