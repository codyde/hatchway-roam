// The relay and its client stream: a ticket's bytes cross the server's socket to its channel and back, a gone box's
// error key reaches the client as the agent's sentence, closing a box closes only its sandbox channels and closing a
// connected computer closes only its machine channels.

import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, it } from "node:test";
import type { TransportEvents } from "@earendil-works/pi-roam/v1/worker";
import { GONE_MESSAGE } from "../own.ts";
import { type OpenChannel, Relay, type Ticketed } from "../relay.ts";
import { relayed } from "../relayed.ts";

const opened: Relay<Ticketed>[] = [];
const dirs: string[] = [];

afterEach(async () => {
	for (const relay of opened.splice(0)) await relay.end();
	for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

async function relayWith(open: OpenChannel<Ticketed>): Promise<Relay<Ticketed>> {
	const dir = await mkdtemp(join(tmpdir(), "hatchway-relay-"));
	dirs.push(dir);
	const relay = await Relay.start(dir, open);
	opened.push(relay);
	return relay;
}

function collect(): {
	events: TransportEvents;
	data: number[];
	ended: Promise<string>;
	endReason: () => string | undefined;
} {
	const data: number[] = [];
	let reason: string | undefined;
	let resolveEnded!: (reason: string) => void;
	const ended = new Promise<string>((resolve) => {
		resolveEnded = resolve;
	});
	return {
		events: {
			data: (chunk) => data.push(...chunk),
			log: () => {},
			end: (why) => {
				const text = typeof why === "string" ? why : why.message;
				reason = text;
				resolveEnded(text);
			},
		},
		data,
		ended,
		endReason: () => reason,
	};
}

it("carries bytes through a ticket's channel and back", async () => {
	const got = Promise.withResolvers<string>();
	let replied = false;
	const relay = await relayWith(async (_ticket, token, events) => {
		assert.match(token, /^[0-9a-f]+$/);
		return {
			write: (data) => {
				const text = Buffer.from(data).toString("utf8");
				got.resolve(text);
				if (!replied) {
					replied = true;
					events.data(Buffer.from("pong"));
				}
			},
			close: () => {},
		};
	});
	const target = relay.issue({ key: "k", kind: "sandbox", subject: "bx" });
	const seen = collect();
	const transport = await relayed(target, "abcd", seen.events);
	transport.write(new TextEncoder().encode("ping"));
	assert.equal(await got.promise, "ping");
	await waitFor(() => seen.data.length === 4);
	assert.equal(Buffer.from(seen.data).toString("utf8"), "pong");
	await transport.close();
});

it("refuses a revoked ticket without words from the server", async () => {
	const relay = await relayWith(async () => ({ write: () => {}, close: () => {} }));
	const target = relay.issue({ key: "k", kind: "sandbox", subject: "bx" });
	relay.revoke("k");
	const seen = collect();
	await assert.rejects(relayed(target, "abcd", seen.events), /refused the connection \(staleTarget\)/);
});

it("answers a gone sandbox with the agent's sentence", async () => {
	const relay = await relayWith(async () => {
		throw Object.assign(new Error("the hub has no such box"), { key: "gone" });
	});
	const target = relay.issue({ key: "k", kind: "sandbox", subject: "bx" });
	const seen = collect();
	await assert.rejects(relayed(target, "abcd", seen.events), (error: Error) => error.message === GONE_MESSAGE);
});

it("closes a box's open channels when the box is closed", async () => {
	const relay = await relayWith(async () => ({ write: () => {}, close: () => {} }));
	const target = relay.issue({ key: "k", kind: "sandbox", subject: "bx" });
	const seen = collect();
	const transport = await relayed(target, "abcd", seen.events);
	relay.closeBox("bx");
	await seen.ended;
	await transport.close();
});

it("tells sandbox and machine tickets apart when closing", async () => {
	const relay = await relayWith(async () => ({ write: () => {}, close: () => {} }));
	const boxTarget = relay.issue({ key: "box", kind: "sandbox", subject: "same" });
	const machineTarget = relay.issue({ key: "machine", kind: "machine", subject: "same" });
	const boxSeen = collect();
	const machineSeen = collect();
	const box = await relayed(boxTarget, "abcd", boxSeen.events);
	const machine = await relayed(machineTarget, "abcd", machineSeen.events);
	relay.closeMachine("same");
	await machineSeen.ended;
	assert.equal(boxSeen.endReason(), undefined);
	relay.closeBox("same");
	await boxSeen.ended;
	await box.close();
	await machine.close();
});

async function waitFor(done: () => boolean): Promise<void> {
	for (let i = 0; i < 1000 && !done(); i++) await new Promise((resolve) => setImmediate(resolve));
	if (!done()) throw new Error("the condition never held");
}
