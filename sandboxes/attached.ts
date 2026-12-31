// The environment of a session's first request, which makes its sandbox. Making it attaches a machine to the session, and Pi
// drops the answer of its machines' part when what that part was given changes while it is asked: the agent would read
// that it has no machine, though its commands work a moment later. So the kinds a session is started on answer for
// themselves too: they wait until the new machine is the session's, then give Pi's own environment on it.

import type { Context } from "@earendil-works/pi-roam/v1";
import type { Location } from "@earendil-works/pi-roam/v1/harness";
import type { ExecutionEnv } from "@earendil-works/pi-roam/v1/worker";
import type { HarnessLocation, OpenHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import { pause } from "./pause.ts";

const LOOK_EVERY = 50;
/** A machine just made reaches the worker in a moment. */
const LONGEST = 15_000;

/** Pi's environment at `location`, on a machine just attached; `undefined` when it doesn't come. */
export async function attachedEnv(
	harness: () => Pick<OpenHarness, "env"> | undefined,
	location: HarnessLocation,
	context: Context,
): Promise<ExecutionEnv | undefined> {
	const end = Date.now() + LONGEST;
	for (;;) {
		const env = await harness()?.env(location as Location, context);
		if (env !== undefined || Date.now() > end) return env;
		await pause(LOOK_EVERY, context);
		context.abortSignal?.throwIfAborted();
	}
}
