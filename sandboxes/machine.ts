// The ConnectedMachine kind on the server: its stored facts, its object over the store (status unavailable while
// offline), and its connector, reaching the computer through the same relay and idle connection as a sandbox, with its
// channels opened by the post box. Scratch folders, uploads, home, terminals and fetch as for the SSH host.

import type { Context, FacetHost, PiRoamPrincipal, Reference } from "@earendil-works/pi-roam/v1";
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
import { ConnectedMachine, type ConnectedMachineId } from "./contract.ts";
import { idleConnection } from "./idle.ts";
import { filesOf, MachineFacts, MachineStore, MachineSync, SandboxService } from "./own.ts";
import { sandboxesPlugin } from "./plugin.ts";
import { relayed } from "./relayed.ts";

/** Every connected computer's facts, by ConnectedMachine thing id. */
const Machines = sandboxesPlugin.document("machines", {
	schema: MachineFacts,
	version: 1,
	keyed: true,
	persist: true,
	initial: (): MachineFacts => ({ machine: "", platform: "", version: "", online: false }),
	checkpointWhen: () => true,
});

/** Serves `MachineStore` on `host`. */
export function serveMachineStore(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(MachineStore, (_params, self) => {
		const machines = self.document(Machines);
		return {
			machines,
			get: async ({ thing }, ctx) => (await machines.get(thing, ctx)) ?? null,
			set: async ({ thing, machine, platform, version, online }, ctx) => {
				const current = await machines.get(thing, ctx);
				if (
					current !== undefined &&
					current.machine === machine &&
					current.platform === platform &&
					current.version === version &&
					current.online === online
				)
					return null;
				await machines.change(
					thing,
					(draft) => {
						draft.machine = machine;
						draft.platform = platform;
						draft.version = version;
						draft.online = online;
					},
					ctx,
				);
				return null;
			},
			clear: async ({ thing }, ctx) => {
				await machines.retire(thing, ctx);
				return null;
			},
		};
	});
}

/** Serves the ConnectedMachine kind on `host`. */
export function serveConnectedMachine(host: FacetHost<PiRoamPrincipal>): void {
	thingServer(host, ConnectedMachine, {
		implement: ({ thing, self }) => {
			const store = self.get(MachineStore, {});
			const facts = store.machines.at(thing);
			const online = self.derive([facts], ([now]) => now.online);
			const kept = machineStatus(self, thing);
			return {
				platform: self.derive([facts], ([now]) => now.platform),
				version: self.derive([facts], ([now]) => now.version),
				online,
				// A computer the hub lists offline can't be reached; once it is back, a connection starts anew.
				status: self.derive([online, kept], ([online, status]) =>
					online && status === "ready" ? "ready" : "unavailable",
				),
			};
		},
		making: async ({ thing, input }, ctx) => {
			await (await ctx.get(MachineStore, {})).set(
				{ thing, machine: input.machine, platform: "", version: "", online: false },
				ctx,
			);
		},
		made: async ({ thing, input }, ctx) => {
			await (await ctx.get(MachineSync, {})).made({ thing, machine: input.machine }, ctx);
		},
		deleted: async (thing, ctx) => {
			await machineGone(thing, ctx);
			await (await ctx.get(SandboxService, {})).forgetMachine({ machine: thing }, ctx);
			const store = await ctx.get(MachineStore, {});
			const facts = await store.get({ thing }, ctx);
			if (facts !== null) await (await ctx.get(MachineSync, {})).gone({ thing, machine: facts.machine }, ctx);
			await store.clear({ thing }, ctx);
		},
	});
}

/** The ConnectedMachine kind's connector, reaching its computer through `service`'s relay. */
export function connectedMachineConnector(service: Reference<typeof SandboxService>): MachineConnector {
	return {
		kind: ConnectedMachine.name,
		// The keeper calls a kind's connector only for things of its kind.
		connect: (machine, context) => connectMachine(service, machine as ConnectedMachineId, context),
	};
}

/** Where a connected computer's host starts: the whole machine (Files places every path itself). */
const ROOT = "/";

/** Connected computer `machine`'s connection: its host, ready to use, and its end. */
async function connectMachine(
	service: Reference<typeof SandboxService>,
	machine: ConnectedMachineId,
	context: Context,
): Promise<MachineConnection> {
	const target = await service.target({ machine, holder: { kind: "server" } }, context);
	const connection = idleConnection(Connection, {
		transport: (token, events) => relayed(target, token, events),
	});
	const env = new RemoteExecutionEnv({ connection, id: filesOf(machine), cwd: ROOT });
	let platform: MachinePlatform;
	let home: string;
	let uploads: string;
	try {
		const info = await connection.info(context.abortSignal);
		platform = info.os === "windows" ? "windows" : "posix";
		uploads = remoteUploadsDir(info);
		// The computer's home as it spells it (`$HOME` can name it through a link), once per connect.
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
		home: home as MachineHost["home"],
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
