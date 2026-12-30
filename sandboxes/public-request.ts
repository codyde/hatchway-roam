// The request asking a session's people to make a preview's link public: an agent's public preview opens private and
// raises this; a person's yes makes it public. Data only: the server raises and follows it, the page gives it a form.

import { int, obj, participant, str } from "@earendil-works/pi-roam/v1";
import { sandboxesPlugin } from "./plugin.ts";

/** Make port `port` of Sandbox thing `machine` public? A person at Participant or above answers; the first settles. */
export const MakePublicRequest = sandboxesPlugin.request("public", {
	version: 1,
	input: obj({ machine: str(), port: int({ min: 1, max: 65535 }), name: str({ max: 40 }) }),
	answer: obj({}),
	title: "Make a preview public",
	answeredBy: { atLeast: participant },
	describe: ({ port }) => `Make port ${port} public? Anyone with the link can open it.`,
	waiting: "Waiting for a person to make it public.",
});
