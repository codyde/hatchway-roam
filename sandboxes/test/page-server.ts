// What the page tests' server starts with (`// roam-test: server sandboxes/test/page-server.ts`): a fake Hatchway hub
// on a loopback port, named to the plugin's server facet through `HATCHWAY_ROAM_CONFIG`. No page test reaches the real
// hub or the CLI's login. The test files ask for a server of their own each case, so each case has its hub too.

import { writeFileSync } from "node:fs";
import { type FakeHub, fakeHub } from "./fake-hub.ts";

/** The fake hub the page's server talks to now. */
let current: FakeHub | undefined;

/** The fake hub of the page test's server. */
export function pageHub(): FakeHub {
	if (current === undefined) throw new Error("pageHub: no page server runs");
	return current;
}

/** Signs this Mac in to Hatchway: the hub's token in the hub.json the server's hub reads at every use. */
export async function signIn(): Promise<void> {
	const hub = pageHub();
	const login = { url: hub.url, token: hub.token, hubs: { [hub.url]: hub.token } };
	writeFileSync(hub.config, JSON.stringify(login), { mode: 0o600 });
}

/** Signs this Mac out of Hatchway: no token in the hub.json. */
export async function signOut(): Promise<void> {
	writeFileSync(pageHub().config, JSON.stringify({}), { mode: 0o600 });
}

/** One page test's server: a new fake hub, its hub.json named in the env; the hub closes with the server. */
export async function server(): Promise<{
	readonly env: Readonly<Record<string, string>>;
	close(): Promise<void>;
}> {
	const hub = await fakeHub();
	// The door a box starts inside a test's home folder listens here, never on a public address.
	hub.execEnv.HATCHWAY_DOOR_BIND = "127.0.0.1";
	current = hub;
	return {
		env: { HATCHWAY_ROAM_CONFIG: hub.config },
		close: async () => {
			current = undefined;
			await hub.close();
		},
	};
}
