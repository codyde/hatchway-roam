// The plugin's web facet: the kinds' look (their marks and Settings parts), the sidebar's group, the
// sandbox frame around a session's message box, and the plugin's texts. The kinds are configuration: shared through
// their place, no views.

import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { LanIcon, requestForm, thingPage } from "@earendil-works/pi-roam/v1/web";
import { CodingRailActions, CodingRailSections } from "@earendil-works/pi-roam/v1/web/coding";
import { composerPart, SessionParts, sidePart } from "@earendil-works/pi-roam/v1/web/transcript";
import {
	ConnectedMachine,
	DraftId,
	HatchwayModels,
	NewRailwaySandbox,
	NewSandbox,
	Sandbox,
	Workspace,
} from "./contract.ts";
import { PreviewPane } from "./contract.web.ts";
import { DraftView, draftRoute } from "./drafts.tsx";
import { FLEET_SECTION } from "./fleet.tsx";
import { SandboxFramePart } from "./frame.tsx";
import { PreviewOpener, PreviewPaneView } from "./preview-pane.tsx";
import { MakePublicRequest } from "./public-request.ts";
import "./frame.css";
import { GATEWAY_READ, GATEWAY_STATUS_READ, GatewayMake, GatewaySettings, GatewayStatus } from "./gateway-settings.tsx";
import { MachineIcon, SandboxIcon } from "./icon.tsx";
import { CONNECTED_MACHINE_READ, ConnectedMachineSettings } from "./machine-settings.tsx";
import { messages } from "./messages.ts";
import {
	NEW_RAILWAY_READ,
	NEW_SANDBOX_READ,
	NewRailwaySandboxSettings,
	NewSandboxSettings,
} from "./new-sandbox-settings.tsx";
import { sandboxesPlugin } from "./plugin.ts";
import { HATCHWAY_SECTION, START_FROM } from "./rail.tsx";
import { SANDBOX_READ, SandboxSettings } from "./sandbox-settings.tsx";
import { WORKSPACE_READ, WorkspaceSettings } from "./workspace-settings.tsx";

export default defineFacet((_host, self) => {
	thingPage(self, NewSandbox, {
		title: messages.message("newKind"),
		icon: SandboxIcon,
		views: [
			{
				id: DraftId,
				title: messages.message("newSession"),
				area: "main",
				component: DraftView,
				read: [],
				route: draftRoute,
			},
		],
		configuration: true,
		settings: { component: NewSandboxSettings, read: NEW_SANDBOX_READ },
	});
	thingPage(self, NewRailwaySandbox, {
		title: messages.message("railwayKind"),
		icon: SandboxIcon,
		views: [],
		configuration: true,
		settings: { component: NewRailwaySandboxSettings, read: NEW_RAILWAY_READ },
	});
	thingPage(self, ConnectedMachine, {
		title: messages.message("machineKind"),
		icon: MachineIcon,
		views: [],
		configuration: true,
		settings: { component: ConnectedMachineSettings, read: CONNECTED_MACHINE_READ },
	});
	thingPage(self, Sandbox, {
		title: messages.message("sandboxKind"),
		icon: SandboxIcon,
		views: [],
		configuration: true,
		settings: { component: SandboxSettings, read: SANDBOX_READ },
	});
	thingPage(self, Workspace, {
		title: messages.message("workspaceKind"),
		icon: SandboxIcon,
		views: [],
		configuration: true,
		settings: { component: WorkspaceSettings, read: WORKSPACE_READ },
	});
	thingPage(self, HatchwayModels, {
		title: messages.message("gatewayKind"),
		icon: SandboxIcon,
		views: [],
		configuration: true,
		make: { component: GatewayMake },
		status: { component: GatewayStatus, read: GATEWAY_STATUS_READ },
		settings: { component: GatewaySettings, read: GATEWAY_READ },
	});
	self.contribute(CodingRailSections, [HATCHWAY_SECTION, FLEET_SECTION]);
	self.contribute(CodingRailActions, [START_FROM]);
	composerPart(self, { slot: "below", part: sandboxesPlugin.id("sandbox-frame"), component: SandboxFramePart });
	self.contribute(SessionParts, [
		sidePart({
			token: PreviewPane,
			title: messages.message("previewTitle"),
			icon: LanIcon,
			component: PreviewPaneView,
		}),
		{ slot: "header", part: sandboxesPlugin.id("preview-opener"), component: PreviewOpener },
	]);
	requestForm(self, MakePublicRequest);
	self.contribute(Translations, messages.translations);
});
