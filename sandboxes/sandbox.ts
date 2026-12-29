// The Sandbox kind on the server: its object over the store (box and facts, nap, wake, remove) and its connector
// (`MachineHosts`), a real pi-env connection through the door with placed home, uploads, kept terminals and fetch, as
// the SSH host's connector. The keeper closes what a connect opened.

import {
	type Context,
	type FacetHost,
	type FolderPath,
	type PiRoamPrincipal,
	type Reference,
	sessionOf,
} from "@earendil-works/pi-roam/v1";
import {
	Connection,
	connectionFetch,
	placedFolder,
	RemoteExecutionEnv,
	remoteUploadsDir,
	thingServer,
} from "@earendil-works/pi-roam/v1/server";
import {
	keptTerminals,
	type MachineConnection,
	type MachineConnector,
	type MachineHost,
	type MachinePlatform,
	machineGone,
	machineStatus,
} from "@earendil-works/pi-roam/v1/server/environments";
import { Sandbox, type SandboxId } from "./contract.ts";
import { idleConnection } from "./idle.ts";
import { filesOf, SandboxService, SandboxStore, UNKNOWN_FACTS } from "./own.ts";
import { pause } from "./pause.ts";
import { relayed } from "./relayed.ts";

/** How often a held sandbox's facts are read again. */
const FACTS_EVERY_MS = 30_000;

/** Serves the Sandbox kind on `host`. */
export function serveSandbox(host: FacetHost<PiRoamPrincipal>): void {
	thingServer(host, Sandbox, {
		implement: ({ thing, workspace, self }) => {
			const store = self.get(SandboxStore, {});
			const service = self.get(SandboxService, {});
			const session = sessionOf(workspace);
			const row = self.liveQuery(store.boxes.ofSession, { session }, { first: 1 });
			const facts = self.derive([row], ([{ rows }]) => rows[0]?.facts ?? UNKNOWN_FACTS);
			const kept = machineStatus(self, thing);
			// While anyone holds the thing: a box naps, wakes or goes at the hub with no word to us.
			self.onLive(async (ctx) => {
				while (ctx.abortSignal?.aborted !== true) {
					await service.refresh({ thing }, ctx).catch(() => {});
					await pause(FACTS_EVERY_MS, ctx);
				}
			});
			return {
				box: () => self.derive([row], ([{ rows }]) => rows[0]?.box ?? ""),
				facts: () => facts,
				status: self.derive([facts, kept], ([now, status]) =>
					now.state === "gone" || status === "unavailable" ? "unavailable" : "ready",
				),
				nap: (_args, ctx) => service.nap({ thing }, ctx),
				wake: (_args, ctx) => service.wake({ thing }, ctx),
				remove: (_args, ctx) => service.remove({ thing }, ctx),
			};
		},
		deleted: async (thing, ctx) => {
			await machineGone(thing, ctx);
			await (await ctx.get(SandboxService, {})).thingGone({ thing }, ctx);
		},
	});
}

/** Where a sandbox's host starts: the whole machine (Files places every path itself). */
const ROOT = "/";

/** The Sandbox kind's connector, reaching its box through the service and the relay. */
export function sandboxConnector(service: Reference<typeof SandboxService>): MachineConnector {
	return {
		kind: Sandbox.name,
		connect: (machine, context) => connectSandbox(service, machine as SandboxId, context),
	};
}

/** Sandbox thing `machine`'s connection: its host, ready to use, and its end. */
async function connectSandbox(
	service: Reference<typeof SandboxService>,
	machine: SandboxId,
	context: Context,
): Promise<MachineConnection> {
	await service.reach({ thing: machine }, context);
	const target = await service.target({ machine, holder: { kind: "server" } }, context);
	const connection = idleConnection(Connection, {
		transport: (token, events) => relayed(target, token, events),
	});
	const env = new RemoteExecutionEnv({ connection, id: filesOf(machine), cwd: ROOT });
	let platform: MachinePlatform;
	let home: FolderPath;
	let uploads: string;
	try {
		const info = await connection.info(context.abortSignal);
		// The connect may have woken a napping box: let the thing's facts say running.
		await service.refresh({ thing: machine }, context);
		platform = info.os === "windows" ? "windows" : "posix";
		uploads = remoteUploadsDir(info);
		// The account's home as the sandbox spells it, once per connect.
		const placed = await placedFolder(env, info.home, context);
		if (!placed.ok) throw placed.error;
		home = placed.value;
	} catch (error) {
		void connection.close();
		throw error;
	}
	const terminals = keptTerminals(connection);
	const http = connectionFetch(connection);
	const host: MachineHost = {
		env,
		hidden: [],
		platform,
		home,
		uploads,
		terminals,
		fetch: http.fetch,
	};
	return {
		host,
		close: () => {
			http.close();
			void connection.close();
		},
	};
}
