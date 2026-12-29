// Whether new sessions at a place start in a sandbox, and the switch: one hook for New sandbox's Settings and the start
// screen. It is the place's Session defaults' location, written through the sessions plugin's own call by a person who
// may edit them, so everything that starts sessions there follows it.

import type { Context, WorkspaceId } from "@earendil-works/pi-roam/v1";
import type { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { type LocationChoiceOrNull, SessionDefaultsKind } from "@earendil-works/pi-roam/v1/sessions";
import { useAction, useThing } from "@earendil-works/pi-roam/v1/web";
import { usePreference } from "@earendil-works/pi-roam/v1/web/preferences";
import { useNearestDefaults } from "@earendil-works/pi-roam/v1/web/sessions";
import type { NewSandboxId } from "./contract.ts";
import { BeforeSandbox } from "./preferences.ts";

/** The defaults' hold reads nothing: their values are `useNearestDefaults`', and Edit gives the write. */
const NO_READ = [] as const;

/** Which machine a location choice names; none for `null` (a scratch folder on This device). */
function machineOf(choice: LocationChoiceOrNull): MachineId | undefined {
	if (choice === null) return undefined;
	return choice.kind === "scratch" ? choice.machine : choice.location.machine;
}

export function useForNew(workspace: WorkspaceId, machine: NewSandboxId | undefined) {
	const nearest = useNearestDefaults(workspace);
	const home = nearest.kind === "ready" ? nearest.home : undefined;
	const thing = nearest.kind === "ready" ? nearest.thing : undefined;
	// The defaults are edited where they live, so the hold that writes is there.
	const hold = useThing(SessionDefaultsKind, home ?? workspace, thing, NO_READ);
	const edit = hold.kind === "ready" ? hold.held.can.edit : undefined;
	const action = useAction(hold.kind === "ready" ? hold.held : undefined);
	const [before, setBefore] = usePreference(BeforeSandbox);
	const location = nearest.kind === "ready" ? (nearest.defaults?.location ?? null) : null;
	const on = machine !== undefined && machineOf(location) === machine;
	const change = (next: boolean): void => {
		if (edit === undefined || thing === undefined || machine === undefined || next === on) return;
		void action.run(async (ctx: Context) => {
			if (next) {
				// Kept first: a switch that goes on must always be able to go back.
				await setBefore({ ...before, [thing]: location }, ctx);
				await edit.setFields({ location: { kind: "scratch", machine } }, ctx);
				return;
			}
			await edit.setFields({ location: before[thing] ?? null }, ctx);
		});
	};
	return {
		nearest,
		home,
		thing,
		on,
		change: edit === undefined ? undefined : change,
		pending: action.pending,
		error: action.error ?? (hold.kind === "failed" ? hold.error : undefined),
	};
}
