// preview-shots.test.tsx: screenshots of the Preview pane (dark and light, desktop and 390px, Pi's look and Hatchway's
// look) into .shots/preview, with layout.json: the node side (preview-shots.node.ts) opens real pages on a fake hub.
// run with HATCHWAY_SHOTS=<folder> to choose another folder.

import "@earendil-works/pi-roam/v1/testing/component";
import { it } from "node:test";
import { capturePreviewShots } from "./preview-shots.node.ts";

it("saves screenshots of the Preview pane into .shots/preview", async () => {
	const result = await capturePreviewShots(process.env.HATCHWAY_SHOTS);
	console.log(`shots: ${result.shots.length} pictures and layout.json in ${result.folder}`);
	for (const failure of result.failures) console.log(`shots: ${failure}`);
	if (result.failures.length > 0) throw new Error(`preview shots: ${result.failures.join("; ")}`);
});
