// The plugin's web facet: the two kinds' look (the cube icon and their Settings parts), the sandbox frame around a
// session's message box, and the plugin's texts. The kinds are configuration: shared through their place, no views.

import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { thingPage } from "@earendil-works/pi-roam/v1/web";
import { composerPart } from "@earendil-works/pi-roam/v1/web/transcript";
import { NewSandbox, Sandbox } from "./contract.ts";
import { SandboxFramePart } from "./frame.tsx";
import "./frame.css";
import { SandboxIcon } from "./icon.tsx";
import { messages } from "./messages.ts";
import { NEW_SANDBOX_READ, NewSandboxSettings } from "./new-sandbox-settings.tsx";
import { sandboxesPlugin } from "./plugin.ts";
import { SANDBOX_READ, SandboxSettings } from "./sandbox-settings.tsx";
import { StartSwitchPart } from "./start-switch.tsx";

export default defineFacet((_host, self) => {
	thingPage(self, NewSandbox, {
		title: messages.message("newKind"),
		icon: SandboxIcon,
		views: [],
		configuration: true,
		settings: { component: NewSandboxSettings, read: NEW_SANDBOX_READ },
	});
	thingPage(self, Sandbox, {
		title: messages.message("sandboxKind"),
		icon: SandboxIcon,
		views: [],
		configuration: true,
		settings: { component: SandboxSettings, read: SANDBOX_READ },
	});
	composerPart(self, { slot: "controls", part: sandboxesPlugin.id("start-switch"), component: StartSwitchPart });
	composerPart(self, { slot: "below", part: sandboxesPlugin.id("sandbox-frame"), component: SandboxFramePart });
	self.contribute(Translations, messages.translations);
});
