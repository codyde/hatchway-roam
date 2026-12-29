// The plugin on the server: its store, the sandboxes' service (the per-session ensure job, the relay and archives),
// both machine kinds (New sandbox and Sandbox) with their connectors, and the worker's remote (`SessionSandbox`).
// The hub is taken from one place: `HATCHWAY_ROAM_CONFIG` names a config file or a folder holding hub.json; else
// `hubClient()` reads the CLI's own login. No secret or token reaches a log, an error or a worker.

import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { pluginFile } from "@earendil-works/chord/plugins";
import { contribute, defineFacet } from "@earendil-works/pi-roam/v1";
import { piEnvDaemons } from "@earendil-works/pi-roam/v1/server";
import { MachineHosts } from "@earendil-works/pi-roam/v1/server/environments";
import { Preferences } from "@earendil-works/pi-roam/v1/server/preferences";
import { SessionRemoved } from "@earendil-works/pi-roam/v1/server/sessions";
import { doorOf } from "./door.ts";
import type { Hub } from "./hub.ts";
import { hubClient } from "./hub-client.ts";
import { newSandboxConnector, serveNewSandbox } from "./new-sandbox.ts";
import { SandboxService } from "./own.ts";
import { sandboxesPlugin } from "./plugin.ts";
import { BeforeSandbox } from "./preferences.ts";
import { sandboxConnector, serveSandbox } from "./sandbox.ts";
import { serveService } from "./service.ts";
import { serveSessionSandbox } from "./session-sandbox.ts";
import { serveStore } from "./store.ts";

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

export default defineFacet((host, self) => {
	self.contribute(Preferences, [BeforeSandbox]);
	const hub = hubForServer();
	const door = doorOf({
		hub,
		daemons: piEnvDaemons(),
		script: () => readFileSync(pluginFile("door/door.py"), "utf8"),
	});
	serveStore(host);
	serveService(host, { hub, door });
	serveNewSandbox(host, hub);
	serveSandbox(host);
	serveSessionSandbox(host);
	// Each connector is its own contributor: the registry keys a contribution by its plugin and object.
	contribute(host, sandboxesPlugin.id("connector-new"), (object) => {
		object.contribute(MachineHosts, newSandboxConnector());
	});
	contribute(host, sandboxesPlugin.id("connector-sandbox"), (object) => {
		object.contribute(MachineHosts, sandboxConnector(object.get(SandboxService, {})));
	});
	// Held for the plugin's life: the relay and the archive watch live in the service object.
	contribute(host, sandboxesPlugin.id("service-held"), (object) => {
		void object.get(SandboxService, {});
	});
	// A session removed for good forgets its rows (its box was left napping by the Sandbox thing's `deleted`).
	self.contribute(SessionRemoved, async (session, ctx) => {
		await (await ctx.get(SandboxService, {})).forgetSession({ session }, ctx);
	});
});
