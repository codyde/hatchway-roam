// The test process's side of frame.test.tsx: the steps of `page-steps.ts` this file's cases call.

import type { MachineId } from "@earendil-works/pi-roam/v1/environments";
import type { ConnectedMachineId, SandboxId } from "../contract.ts";
import * as steps from "./page-steps.ts";

/** The seeded New sandbox thing in Pi, a machine's id. */
export async function newSandbox(): Promise<MachineId> {
	return (await steps.newSandbox()) as unknown as MachineId;
}

/** The seeded This device machine in Pi. */
export async function thisDevice(): Promise<MachineId> {
	return steps.thisDevice();
}

/** Makes session `session`'s sandbox for real at the fake hub: answers the Sandbox thing made in the session. */
export async function ensure(session: string): Promise<SandboxId> {
	return steps.ensure(session as never);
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

/** Moves session `session`'s main conversation to `folder` on machine `machine`, as the server. */
export async function moveTo(session: string, machine: MachineId, folder: string): Promise<void> {
	await steps.moveTo(session as never, machine, folder);
}
