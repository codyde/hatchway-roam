// The plugins on a session's worker: the New sandbox and Sandbox machine kinds and their `MachineEnvs` entries. New
// sandbox ensures the session's sandbox on the server and answers an environment on it; Sandbox reaches its Sandbox
// thing through the server's relay, each entry keeping one pi-env connection per sandbox for its object's life.

import { contribute, defineFacet } from "@earendil-works/pi-roam/v1";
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
import { NewSandbox, Sandbox, type SandboxId } from "./contract.ts";
import { SessionSandbox } from "./own.ts";
import { sandboxesPlugin } from "./plugin.ts";

export default defineFacet((host, self) => {
	thingHarness(self, NewSandbox);
	thingHarness(self, Sandbox);
	contribute(host, sandboxesPlugin.id("envs"), (part) => {
		const session = part.registry(WorkerRuntime).value.session;
		const connections = part.open(
			async () =>
				new SandboxConnections({
					lookup: (machine, _workspace, context) =>
						chord(async (ctx) => (await ctx.get(SessionSandbox, { session })).target({ machine }, ctx), context),
					ensure: (context) =>
						chord(async (ctx) => (await ctx.get(SessionSandbox, { session })).ensure(ctx), context),
					Connection,
					RemoteExecutionEnv,
					openProcess,
					connectionFetch,
				}),
			(opened) => opened.close(),
		);
		/** Session `session`'s one sandbox ensured on the server, and the folder the session works in there. */
		const onSandbox = async (context: Parameters<typeof connections.value.ensure>[0]) => {
			const { sandbox, folder } = await connections.value.ensure(context);
			return { sandbox, location: { machine: sandbox, folder } };
		};
		part.contribute(MachineEnvs, [
			{
				kind: NewSandbox.name,
				env: async (_machine, workspace, _location, context) => {
					try {
						const { sandbox, location } = await onSandbox(context);
						return await connections.value.env(sandbox, workspace, location, context);
					} catch (error) {
						if (context.abortSignal?.aborted === true) throw error;
						return failedEnv(error);
					}
				},
				process: async (_machine, workspace, _location, options, context) => {
					const { sandbox, location } = await onSandbox(context);
					return connections.value.process(sandbox, workspace, location, options, context);
				},
				fetch: async (_machine, workspace, input, init, context) => {
					const { sandbox } = await onSandbox(context);
					return connections.value.fetch(sandbox, workspace, input, init, context);
				},
				uploads: async (_machine, workspace, context) => {
					const { sandbox } = await onSandbox(context);
					return remoteUploadsDir(await connections.value.info(sandbox, workspace, context));
				},
			},
			{
				kind: Sandbox.name,
				env: async (machine, workspace, location, context) => {
					try {
						return await connections.value.env(machine as SandboxId, workspace, location, context);
					} catch (error) {
						if (context.abortSignal?.aborted === true) throw error;
						return failedEnv(error);
					}
				},
				process: (machine, workspace, location, options, context) =>
					connections.value.process(machine as SandboxId, workspace, location, options, context),
				fetch: (machine, workspace, input, init, context) =>
					connections.value.fetch(machine as SandboxId, workspace, input, init, context),
				uploads: async (machine, workspace, context) =>
					remoteUploadsDir(await connections.value.info(machine as SandboxId, workspace, context)),
			},
		]);
	});
});
