// The plugin's texts people read. Plain, short, sentence case.

import { sandboxesPlugin } from "./plugin.ts";

export const messages = sandboxesPlugin.messages({
	en: {
		newKind: "New sandbox",
		sandboxKind: "Sandbox",
		tickEdit: "Manage the sandbox",
		signedOut: "This Mac isn't signed in to Hatchway. Run hatchway login, or sign in with Hatchway Desktop.",
		notAgent: "Only this session's agents use its sandbox.",
	},
});
