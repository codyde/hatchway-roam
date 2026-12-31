// What the agent reads of the place it works in, beside Pi's own line naming the machine and the folder: that it is a
// sandbox, or a computer of the person's, and not the one Pi runs on; why, when the sandbox couldn't be started; and the
// code it started with.

import type { SessionId } from "@earendil-works/pi-roam/v1";
import { chord, type PromptSection } from "@earendil-works/pi-roam/v1/worker";
import { filesOf, SessionSandbox } from "./own.ts";

const OURS = filesOf("");
const FAILED = filesOf("failed");

/** The section; `computers` has the environments' ids that are connected computers, not sandboxes. */
export const placeSection = (computers: ReadonlySet<string>): PromptSection => ({
	key: "hatchway-place",
	render: ({ env }) => {
		if (env === undefined || !env.id.startsWith(OURS)) return undefined;
		if (env.id === FAILED)
			return (
				`This session's Hatchway sandbox couldn't be started: ${(env as { why?: string }).why ?? "no reason was given"} ` +
				"Commands and files don't work until it is. Tell the person why; the next message tries again."
			);
		if (computers.has(env.id))
			return (
				"That machine is a computer of the person's own, connected through Hatchway, not the one Pi runs on. You act " +
				"there as its user, on its real files."
			);
		return (
			"That machine is a Hatchway sandbox of this session's own: a Linux machine in the cloud where you are root, not " +
			"the person's computer. Nothing on their computer is here unless it was brought here. Left quiet it naps, and " +
			"wakes at its next use with its files and processes."
		);
	},
});

/** What the session's sandbox started with, for one that was to start with code. The same text once it is known. */
export function codeSection(session: SessionId, computers: ReadonlySet<string>): PromptSection {
	let said: string | undefined;
	let read = false;
	return {
		key: "hatchway-code",
		render: async ({ env }, context) => {
			if (env === undefined || !env.id.startsWith(OURS) || env.id === FAILED || computers.has(env.id))
				return undefined;
			if (read) return said;
			const code = await chord(async (ctx) => (await ctx.get(SessionSandbox, { session })).code({}, ctx), context);
			// The sandbox is there, so whatever was to come came or didn't.
			read = true;
			if (code === null || code.repo === "" || !code.done) return undefined;
			said =
				code.error === ""
					? `This sandbox started with ${code.repo}, branch ${code.branch} at ${code.commit.slice(0, 7)}, in ` +
						`${code.folder}: what was on GitHub then. Changes someone left on their own computer are not here. ` +
						"`git push` goes through Hatchway's GitHub access, which may ask the person to allow it: push only when " +
						"they ask."
					: `This sandbox was to start with ${code.repo}, which couldn't be brought here: ${code.error} It is empty. ` +
						"Say so before you do anything that needs the code.";
			return said;
		},
	};
}
