// Screenshots of the workspaces parts when HATCHWAY_WS_SHOTS is set (or always into .shots/ws): the node side opens
// real Pi Roam pages with this plugin and hatchway-theme loaded and checks the layout numerically.
import "@earendil-works/pi-roam/v1/testing/component";
import { it } from "node:test";
import { captureWorkspaceShots } from "./workspaces-shots.node.ts";

it("saves screenshots of the workspaces parts into .shots/ws and checks their geometry", async () => {
	const result = await captureWorkspaceShots();
	if (result.failures.length > 0) throw new Error(`layout: ${result.failures.join("; ")}`);
	console.log(`workspaces shots: ${result.shots.length} pictures and layout.json in .shots/ws`);
});
