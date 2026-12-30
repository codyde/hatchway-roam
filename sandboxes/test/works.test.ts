// The machine rule for a Sandbox or ConnectedMachine thing: a session's agents work on it only while their answer gives
// Work on one there.

import assert from "node:assert/strict";
import { it } from "node:test";
import type { SessionId } from "@earendil-works/pi-roam/v1";
import { ConnectedMachine, Sandbox } from "../contract.ts";
import { works } from "../works.ts";

const caller = { kind: "agent", session: "s1" as SessionId } as const;

it("gives Work only on a Sandbox or ConnectedMachine answer that carries the work tick", () => {
	assert.equal(works({ m: { kind: Sandbox.name, ticks: ["work"] } }, "m", caller), true);
	assert.equal(works({ m: { kind: ConnectedMachine.name, ticks: ["work"] } }, "m", caller), true);
	assert.equal(works({ m: { kind: Sandbox.name, ticks: ["read"] } }, "m", caller), false);
	assert.equal(works({ m: { kind: "something.else", ticks: ["work"] } }, "m", caller), false);
	assert.equal(works({}, "m", caller), false);
});

it("takes no inherited property as an answer", () => {
	assert.equal(works({}, "toString", caller), false);
});
