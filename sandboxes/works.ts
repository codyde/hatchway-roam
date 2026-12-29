// The machine rule for a Sandbox thing's agents: whether a caller's answers in the session give them Work on the
// Sandbox thing there. What `SessionSandbox` admits by, and what the server's relay follows for each holder's ticket.

import type { Caller } from "@earendil-works/pi-roam/v1";
import { machineAvailable } from "@earendil-works/pi-roam/v1/server/environments";
import { Sandbox } from "./contract.ts";

/** Whether `answers` (a caller's, by thing) make `machine` a Sandbox thing `caller` may work on. */
export function works(answers: Readonly<Record<string, unknown>>, machine: string, caller: Caller): boolean {
	// `machine` may be a caller's text: an inherited property of the answers object is no answer.
	const answer = Object.hasOwn(answers, machine) ? answers[machine] : undefined;
	if (answer === undefined) return false;
	const given = answer as { readonly kind?: string; readonly ticks?: readonly string[] };
	return given.kind === Sandbox.name && machineAvailable(caller, { ticks: given.ticks ?? [] });
}
