// The Preview pane's view of the open public asks of a sandbox's previews: which forward is waiting on a person's
// answer and which request that is, read as someone who may see the machine's port forwards.

import { arr, obj, Server, str, WorkspaceId } from "@earendil-works/pi-roam/v1";
import { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { PortsId } from "@earendil-works/pi-roam/v1/ports";
import { sandboxesPlugin } from "./plugin.ts";

/** One open ask: the forward (its carrier id) and the request a person answers. */
export const PendingAsk = obj({ forward: str(), request: str() });
export type PendingAsk = { readonly forward: string; readonly request: string };

/** The asks of machine `machine`'s previews with forward `forward`: the list now, then changes. */
export const PreviewAsks = sandboxesPlugin.remote("asks", {
	version: 1,
	params: { workspace: WorkspaceId, forwards: PortsId, machine: MachineId },
	hostAddress: () => Server(),
	admission: obj({}),
	state: { asks: arr(PendingAsk) },
});
