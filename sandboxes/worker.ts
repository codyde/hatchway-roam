// The plugins on a session's worker: the New sandbox, Railway sandbox, Sandbox and ConnectedMachine machine kinds and
// their `MachineEnvs` entries. New sandbox and Railway sandbox ensure the session's one sandbox on the server and answer
// an environment on it; Sandbox and ConnectedMachine reach their machine through the server's relay, each entry keeping
// one pi-env connection per machine for its object's life.

import { contribute, defineFacet, type KindName } from "@earendil-works/pi-roam/v1";
import type { MachineId } from "@earendil-works/pi-roam/v1/environments";
import {
	Connection,
	chord,
	connectionFetch,
	openProcess,
	RemoteExecutionEnv,
	remoteUploadsDir,
	WorkerRuntime,
} from "@earendil-works/pi-roam/v1/worker";
import { MachineEnvs } from "@earendil-works/pi-roam/v1/worker/environments";
import { thingHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import { failedEnv, SandboxConnections } from "./connections.ts";
import { ConnectedMachine, NewRailwaySandbox, NewSandbox, type Provider, Sandbox } from "./contract.ts";
import { SessionSandbox } from "./own.ts";
import { sandboxesPlugin } from "./plugin.ts";

export default defineFacet((host, self) => {
	thingHarness(self, NewSandbox);
	thingHarness(self, NewRailwaySandbox);
	thingHarness(self, Sandbox);
	thingHarness(self, ConnectedMachine);
	contribute(host, sandboxesPlugin.id("envs"), (part) => {
		const session = part.registry(WorkerRuntime).value.session;
		const connections = part.open(
			async () =>
				new SandboxConnections({
					lookup: (machine, _workspace, context) =>
						chord(async (ctx) => (await ctx.get(SessionSandbox, { session })).target({ machine }, ctx), context),
					ensure: (provider, context) =>
						chord(async (ctx) => (await ctx.get(SessionSandbox, { session })).ensure({ provider }, ctx), context),
					Connection,
					RemoteExecutionEnv,
					openProcess,
					connectionFetch,
				}),
			(opened) => opened.close(),
		);
		/** Session `session`'s one sandbox ensured on the server at `provider`, and the folder the session works in there. */
		const onSandbox = async (provider: Provider, context: Parameters<typeof connections.value.ensure>[1]) => {
			const { sandbox, folder } = await connections.value.ensure(provider, context);
			return { sandbox, location: { machine: sandbox, folder } };
		};
		/** A New sandbox kind's entry: ensure the session's sandbox at the kind's provider, then answer on it. */
		const newSandboxEntry = (kind: KindName, provider: Provider) => ({
			kind,
			env: async (
				_machine: MachineId,
				workspace: Parameters<typeof connections.value.env>[1],
				_location: Parameters<typeof connections.value.env>[2],
				context: Parameters<typeof connections.value.env>[3],
			) => {
				try {
					const { sandbox, location } = await onSandbox(provider, context);
					return await connections.value.env(sandbox, workspace, location, context);
				} catch (error) {
					if (context.abortSignal?.aborted === true) throw error;
					return failedEnv(error);
				}
			},
			process: async (
				_machine: MachineId,
				workspace: Parameters<typeof connections.value.process>[1],
				_location: Parameters<typeof connections.value.process>[2],
				options: Parameters<typeof connections.value.process>[3],
				context: Parameters<typeof connections.value.process>[4],
			) => {
				const { sandbox, location } = await onSandbox(provider, context);
				return connections.value.process(sandbox, workspace, location, options, context);
			},
			fetch: async (
				_machine: MachineId,
				workspace: Parameters<typeof connections.value.fetch>[1],
				input: Parameters<typeof connections.value.fetch>[2],
				init: Parameters<typeof connections.value.fetch>[3],
				context: Parameters<typeof connections.value.fetch>[4],
			) => {
				const { sandbox } = await onSandbox(provider, context);
				return connections.value.fetch(sandbox, workspace, input, init, context);
			},
			uploads: async (
				_machine: MachineId,
				workspace: Parameters<typeof connections.value.info>[1],
				context: Parameters<typeof connections.value.info>[2],
			) => {
				const { sandbox } = await onSandbox(provider, context);
				return remoteUploadsDir(await connections.value.info(sandbox, workspace, context));
			},
		});
		part.contribute(MachineEnvs, [
			newSandboxEntry(NewSandbox.name, "hatchway"),
			newSandboxEntry(NewRailwaySandbox.name, "railway"),
			{
				kind: Sandbox.name,
				// The machine part asks a kind's entry only for machines of its kind.
				env: async (machine, workspace, location, context) => {
					try {
						return await connections.value.env(machine, workspace, location, context);
					} catch (error) {
						if (context.abortSignal?.aborted === true) throw error;
						return failedEnv(error);
					}
				},
				process: (machine, workspace, location, options, context) =>
					connections.value.process(machine, workspace, location, options, context),
				fetch: (machine, workspace, input, init, context) =>
					connections.value.fetch(machine, workspace, input, init, context),
				uploads: async (machine, workspace, context) =>
					remoteUploadsDir(await connections.value.info(machine, workspace, context)),
			},
			{
				kind: ConnectedMachine.name,
				env: async (machine, workspace, location, context) => {
					try {
						return await connections.value.env(machine, workspace, location, context);
					} catch (error) {
						if (context.abortSignal?.aborted === true) throw error;
						return failedEnv(error);
					}
				},
				process: (machine, workspace, location, options, context) =>
					connections.value.process(machine, workspace, location, options, context),
				fetch: (machine, workspace, input, init, context) =>
					connections.value.fetch(machine, workspace, input, init, context),
				uploads: async (machine, workspace, context) =>
					remoteUploadsDir(await connections.value.info(machine, workspace, context)),
			},
		]);
	});
});
