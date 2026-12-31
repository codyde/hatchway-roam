// A session about to start at one of Hatchway's places: the view of the Hatchway machine that shows its start screen, and
// the address that says which. The session is made at its first message, never before.

import type { WorkspaceId } from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import type { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	NotAvailable,
	type RouteShape,
	type ThingViewProps,
	useHeld,
	useMessages,
	useThing,
	useWorkspace,
} from "@earendil-works/pi-roam/v1/web";
import {
	ConnectedMachine,
	NewRailwaySandbox,
	type NewSandbox,
	Starts,
	Workspace,
	type WorkspaceThingId,
} from "./contract.ts";
import { DraftedAt } from "./frame.tsx";
import { messages } from "./messages.ts";
import { NewSessionScreen } from "./new-session.tsx";
import { useKindNames } from "./start-where.ts";

/** A session to start in `place` on `machine`, with Pi project `place`'s code where `code`. */
export type Draft = { readonly place: WorkspaceId; readonly machine: MachineId; readonly code: boolean };

export const draftRoute: RouteShape<Draft | undefined> = {
	parse: ([place, machine, code, ...rest]) => {
		if (place === undefined) return { value: undefined, inner: [] };
		if (machine === undefined || rest.length > 0 || (code !== undefined && code !== "code")) return undefined;
		return {
			value: { place: place as WorkspaceId, machine: machine as MachineId, code: code !== undefined },
			inner: [],
		};
	},
	format: (draft) =>
		draft === undefined ? [] : [draft.place, draft.machine, ...(draft.code ? (["code"] as const) : [])],
};

const NOTHING = [] as const;
const INFO = ["info"] as const;
const REPO_DIR = ["repoDir"] as const;

export function DraftView({
	route,
	workspace,
	thing,
}: ThingViewProps<typeof NewSandbox, readonly [], Draft | undefined>) {
	const draft = route.value ?? { place: workspace, machine: thing as unknown as MachineId, code: false };
	return <DraftScreen {...draft} key={draftRoute.format(draft).join(" ")} />;
}

function DraftScreen({ place, machine, code }: Draft) {
	const { t } = useMessages(messages);
	const at = useWorkspace(place, INFO);
	const railway = useKindNames(place, NewRailwaySandbox);
	const workspaces = useKindNames(place, Workspace);
	const computers = useKindNames(place, ConnectedMachine);
	const starts = useHeld(Starts, {}, NOTHING);
	const copied = useThing(
		Workspace,
		place,
		workspaces.has(machine) ? (machine as string as WorkspaceThingId) : undefined,
		REPO_DIR,
	);
	if (at.kind === "unavailable") return <NotAvailable />;
	if (at.kind !== "ready") return null;
	const { info } = at.held.data;
	const makes = at.held.can.make;
	if (makes?.makeWorkspace === undefined) return <NotAvailable />;
	const project = info.kind === Project.name ? info.name : "";
	const copy = workspaces.get(machine);
	const computer = computers.get(machine);
	// Its folder is where the session works: not known yet, nothing to start.
	if (copy !== undefined && copied.kind !== "ready") return null;
	const repoDir = copied.kind === "ready" ? copied.held.data.repoDir : "";
	const provider = railway.has(machine) ? "railway" : "hatchway";
	const sentence =
		copy !== undefined
			? t("draftWorkspace", copy)
			: computer !== undefined
				? t("draftComputer", computer)
				: t(provider === "railway" ? "draftRailway" : "draftNew", project);
	const name = copy ?? computer ?? t(provider === "railway" ? "railwayKind" : "newKind");
	return (
		<DraftedAt value={{ kind: computer === undefined ? "sandbox" : "machine", name }}>
			<NewSessionScreen
				draft={`hatchway/${place}/${machine}/${code}`}
				make={async ({ model, private: hidden }, ctx) => {
					if (project !== "") {
						// Says for the server too that an empty one was asked for, so it doesn't bring the project's code.
						if (starts.kind !== "ready") throw new Error(t("draftOwners"));
						return starts.held.plain.startFrom({ workspace: place, provider, code, model }, ctx);
					}
					const location =
						repoDir === ""
							? { kind: "scratch", machine }
							: { kind: "folder", location: { machine, folder: repoDir } };
					const input = { model, location, nameFromFirstMessage: true, ...(hidden ? { shared: false } : {}) };
					const made = await makes.makeWorkspace(
						{ kind: SessionWorkspace.name, name: t("newSession"), input },
						ctx,
					);
					return made.workspace;
				}}
				place={place}
				sentence={sentence}
			/>
		</DraftedAt>
	);
}
