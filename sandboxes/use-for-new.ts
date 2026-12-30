// Where new sessions at a place start, as the choice: "this-pi" or a machine's id. It is the place's Session
// defaults' location, written through the sessions plugin's own call by a person who may edit them, so everything
// that starts sessions there follows it. Any default on This device counts as This Pi; leaving This Pi keeps what the
// default was, per defaults thing in the person's preference, and choosing This Pi puts it back. One hook for the
// start screen's dropdown and every machine's "Use for new sessions".

import type { Context, WorkspaceId } from "@earendil-works/pi-roam/v1";
import { type MachineId, ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import { type LocationChoiceOrNull, SessionDefaultsKind } from "@earendil-works/pi-roam/v1/sessions";
import { useAction, useThing, useThings } from "@earendil-works/pi-roam/v1/web";
import { usePreference } from "@earendil-works/pi-roam/v1/web/preferences";
import { useNearestDefaults } from "@earendil-works/pi-roam/v1/web/sessions";
import { BeforeSandbox } from "./preferences.ts";

/** The defaults' hold reads nothing: their values are `useNearestDefaults`', and Edit gives the write. */
const NO_READ = [] as const;

/** What This device's kind asks for: its one row. */
const DEVICE = { kind: ThisDevice } as const;

/** Where new sessions start: a scratch folder on This Pi (its default), or on machine `machine`. */
export type WhereChoice = "this-pi" | MachineId;

/** Which machine a location choice names; none for `null` (a scratch folder on This device). */
function machineOf(choice: LocationChoiceOrNull): MachineId | undefined {
	if (choice === null) return undefined;
	return choice.kind === "scratch" ? choice.machine : choice.location.machine;
}

/** `choice` as the place's choice, `device` This device's machine: any default on This device is This Pi. */
export function choiceOf(choice: LocationChoiceOrNull, device: MachineId | undefined): WhereChoice {
	const machine = machineOf(choice);
	return machine === undefined || (device !== undefined && machine === device) ? "this-pi" : machine;
}

export function useForNew(workspace: WorkspaceId) {
	const nearest = useNearestDefaults(workspace);
	const devices = useThings(workspace, DEVICE);
	// This device implements the machine interface: its thing's id is a machine's.
	const device = devices.kind === "ready" ? (devices.rows[0]?.thing as MachineId | undefined) : undefined;
	const home = nearest.kind === "ready" ? nearest.home : undefined;
	const thing = nearest.kind === "ready" ? nearest.thing : undefined;
	// The defaults are edited where they live, so the hold that writes is there.
	const hold = useThing(SessionDefaultsKind, home ?? workspace, thing, NO_READ);
	const edit = hold.kind === "ready" ? hold.held.can.edit : undefined;
	const action = useAction(hold.kind === "ready" ? hold.held : undefined);
	const [before, setBefore] = usePreference(BeforeSandbox);
	const location = nearest.kind === "ready" ? (nearest.defaults?.location ?? null) : null;
	const choice = choiceOf(location, device);
	const choose = (next: WhereChoice, folder?: string): void => {
		if (edit === undefined || thing === undefined || next === choice) return;
		void action.run(async (ctx: Context) => {
			if (next === "this-pi") {
				await edit.setFields({ location: before[thing] ?? null }, ctx);
				return;
			}
			// Kept first: leaving This Pi must always be able to come back to what it was.
			if (choice === "this-pi") await setBefore({ ...before, [thing]: location }, ctx);
			// A workspace starts in its repository folder; any other machine in a scratch folder there.
			await edit.setFields(
				{
					location:
						folder === undefined
							? { kind: "scratch", machine: next }
							: { kind: "folder", location: { machine: next, folder } },
				},
				ctx,
			);
		});
	};
	return {
		nearest,
		home,
		thing,
		device,
		choice,
		choose: edit === undefined || thing === undefined ? undefined : choose,
		pending: action.pending,
		error: action.error ?? (hold.kind === "failed" ? hold.error : undefined),
	};
}
