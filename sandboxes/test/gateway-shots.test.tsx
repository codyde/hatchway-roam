// gateway-shots.test.tsx: Hatchway's models on a real page: their Settings and the picker, saved into .shots/gateway.

import "@earendil-works/pi-roam/v1/testing/component";
import assert from "node:assert/strict";
import { it } from "node:test";
import { captureGatewayShots } from "./gateway-shots.node.ts";

it("shows Hatchway's models in their Settings and in the model picker", async () => {
	assert.deepEqual((await captureGatewayShots()).failures, []);
});
