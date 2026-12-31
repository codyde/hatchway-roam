// The plugin on the server: its store, the sandboxes' service (the per-session ensure job, the relay and archives),
// the connected computers' sync, the machine kinds (New sandbox, Railway sandbox, Sandbox, ConnectedMachine) with their
// connectors, and the worker's remote (`SessionSandbox`). The hub is taken from one place: `HATCHWAY_ROAM_CONFIG` names a
// config file or a folder holding hub.json; else `hubClient()` reads the CLI's own login. No secret or token reaches a
// log, an error or a worker.

import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { pluginFile } from "@earendil-works/chord/plugins";
import { contribute, defineFacet } from "@earendil-works/pi-roam/v1";
import { piEnvDaemons } from "@earendil-works/pi-roam/v1/server";
import { MachineHosts } from "@earendil-works/pi-roam/v1/server/environments";
import { Preferences } from "@earendil-works/pi-roam/v1/server/preferences";
import { ModelDefinitions } from "@earendil-works/pi-roam/v1/server/providers";
import { SessionRemoved } from "@earendil-works/pi-roam/v1/server/sessions";
import { serveCodeStore } from "./code-store.ts";
import { NewRailwaySandbox, NewSandbox } from "./contract.ts";
import { doorOf } from "./door.ts";
import { serveFleet } from "./fleet.ts";
import { type FetchCatalog, GATEWAY_DEFINITIONS, serveGateway } from "./gateway.ts";
import { GatewayRelay } from "./gateway-relay.ts";
import { type GitHub, github } from "./github.ts";
import type { Hub } from "./hub.ts";
import { hubClient } from "./hub-client.ts";
import { connectedMachineConnector, serveConnectedMachine, serveMachineStore } from "./machine.ts";
import { serveMachineSync } from "./machine-sync.ts";
import { newSandboxConnector, serveNewSandbox } from "./new-sandbox.ts";
import { MachineSync, SandboxService } from "./own.ts";
import { sandboxesPlugin } from "./plugin.ts";
import { postBoxOf } from "./post-box.ts";
import { BeforeSandbox } from "./preferences.ts";
import { servePreviews } from "./previews.ts";
import { sandboxConnector, serveSandbox } from "./sandbox.ts";
import { serveService } from "./service.ts";
import { serveSessionSandbox } from "./session-sandbox.ts";
import { serveStarts } from "./starts.ts";
import { serveStore } from "./store.ts";
import { serveWorkspace, serveWorkspaceStore, workspaceConnector } from "./workspace.ts";
import { WorkspaceStore } from "./workspace-store.ts";
import { serveWorkspaceSync, WorkspaceSync } from "./workspace-sync.ts";

/** The hub the server uses: the config `HATCHWAY_ROAM_CONFIG` names (a file, or a folder holding hub.json), else the CLI's. */
function hubForServer(): Hub {
	const named = process.env.HATCHWAY_ROAM_CONFIG;
	if (named === undefined || named === "") return hubClient();
	let config = named;
	try {
		if (statSync(named).isDirectory()) config = join(named, "hub.json");
	} catch {
		// hubClient reads it and reports signed out.
	}
	return hubClient({ config });
}

/** Where a test in this process leaves the GitHub the plugin asks instead. */
const FAKE_GITHUB = Symbol.for("hatchway-roam.fake-github");

/** Where a test in this process leaves the model catalogs the plugin asks instead of pi.dev. */
const FAKE_CATALOG = Symbol.for("hatchway-roam.fake-catalog");

export default defineFacet((host, self) => {
	self.contribute(Preferences, [BeforeSandbox]);
	const hub = hubForServer();
	const daemons = piEnvDaemons();
	const door = doorOf({
		hub,
		daemons,
		script: () => readFileSync(pluginFile("door/door.py"), "utf8"),
	});
	const postBox = postBoxOf({
		hub,
		daemons,
		script: () => readFileSync(pluginFile("door/post.py"), "utf8"),
	});
	const gitHub = (globalThis as { [FAKE_GITHUB]?: GitHub })[FAKE_GITHUB] ?? github();
	serveStore(host);
	serveCodeStore(host);
	serveStarts(host);
	serveMachineStore(host);
	serveMachineSync(host, hub);
	serveWorkspaceStore(host);
	serveWorkspaceSync(host, hub);
	serveWorkspace(host, hub);
	serveService(host, { hub, door, postBox, github: gitHub });
	serveNewSandbox(host, hub, { kind: NewSandbox, account: (ctx) => hub.account(ctx) });
	serveNewSandbox(host, hub, { kind: NewRailwaySandbox, account: (ctx) => hub.railway(ctx) });
	serveSandbox(host);
	serveConnectedMachine(host);
	serveSessionSandbox(host);
	serveFleet(host, hub);
	servePreviews(host, { hub, door });
	const relay = new GatewayRelay(() => hub.login());
	const fetchCatalog = (globalThis as { [FAKE_CATALOG]?: FetchCatalog })[FAKE_CATALOG];
	serveGateway(host, { hub, relay, fetchCatalog });
	self.contribute(ModelDefinitions, [GATEWAY_DEFINITIONS]);
	contribute(host, sandboxesPlugin.id("gateway-relay"), (object) => {
		object.open(
			async () => relay,
			(opened) => opened.close(),
		);
	});
	// Each connector is its own contributor: the registry keys a contribution by its plugin and object.
	contribute(host, sandboxesPlugin.id("connector-new"), (object) => {
		object.contribute(MachineHosts, newSandboxConnector(NewSandbox.name));
	});
	contribute(host, sandboxesPlugin.id("connector-new-railway"), (object) => {
		object.contribute(MachineHosts, newSandboxConnector(NewRailwaySandbox.name));
	});
	contribute(host, sandboxesPlugin.id("connector-sandbox"), (object) => {
		object.contribute(MachineHosts, sandboxConnector(object.get(SandboxService, {})));
	});
	contribute(host, sandboxesPlugin.id("connector-machine"), (object) => {
		object.contribute(MachineHosts, connectedMachineConnector(object.get(SandboxService, {})));
	});
	contribute(host, sandboxesPlugin.id("connector-workspace"), (object) => {
		object.contribute(MachineHosts, workspaceConnector(object.get(WorkspaceStore, {})));
	});
	// Held for the plugin's life: the relay, the archive watch and the machine sync live in their objects.
	contribute(host, sandboxesPlugin.id("service-held"), (object) => {
		void object.get(SandboxService, {});
	});
	contribute(host, sandboxesPlugin.id("machine-sync-held"), (object) => {
		void object.get(MachineSync, {});
	});
	contribute(host, sandboxesPlugin.id("workspace-sync-held"), (object) => {
		void object.get(WorkspaceSync, {});
	});
	// A session removed for good forgets its rows (its box was left napping by the Sandbox thing's `deleted`).
	self.contribute(SessionRemoved, async (session, ctx) => {
		await (await ctx.get(SandboxService, {})).forgetSession({ session }, ctx);
	});
});
