// The test process's side of settings.test.tsx: the steps of `page-steps.ts` this file's cases call.

import type { ThingId } from "@earendil-works/pi-roam/v1";
import type { ConnectedMachineId, NewRailwaySandboxId, SandboxId } from "../contract.ts";
import * as steps from "./page-steps.ts";

/** Signs this Mac in to Hatchway. */
export async function signedIn(): Promise<void> {
	await steps.signedIn();
}

/** Signs this Mac out of Hatchway. */
export async function signedOut(): Promise<void> {
	await steps.signedOut();
}

/** The seeded New sandbox thing in Pi. */
export async function newSandbox(): Promise<ThingId> {
	return steps.newSandbox();
}

/** The seeded Railway sandbox thing in Pi. */
export async function newRailwaySandbox(): Promise<NewRailwaySandboxId> {
	return steps.newRailwaySandbox();
}

/** Links or unlinks Railway at the fake hub. */
export async function setRailway(connected: boolean): Promise<void> {
	await steps.setRailway(connected);
}

/** Adds a connected computer at the fake hub (through the sync) and answers its ConnectedMachine thing in Pi. */
export async function addConnectedMachine(options: {
	readonly id: string;
	readonly name: string;
	readonly platform?: string;
	readonly version?: string;
	readonly status?: string;
}): Promise<ConnectedMachineId> {
	return steps.addConnectedMachine(options);
}

/** The seeded Session defaults thing in Pi. */
export async function sessionDefaults(): Promise<ThingId> {
	return steps.sessionDefaults();
}

/** Makes session `session`'s sandbox for real at the fake hub: answers the Sandbox thing made in the session. */
export async function ensure(session: string): Promise<SandboxId> {
	return steps.ensure(session as never);
}

/** What the fake hub counts so far. */
export async function hubCounts(): Promise<Record<string, number>> {
	return steps.hubCounts();
}

/** Puts Sandbox thing `thing`'s box in `state` at the fake hub and reads its facts again. */
export async function hubState(thing: string, state: string): Promise<void> {
	await steps.hubState(thing as SandboxId, state);
}

/** Makes the fake hub refuse every box operation (offline) or take them again. */
export async function hubOffline(offline: boolean): Promise<void> {
	await steps.hubOffline(offline);
}
