// idle.ts: a pi-env Connection closes its stream after five quiet minutes (a fake clock here), keeps it while a
// request is in flight (an open terminal or program counts), leaves the fetch helper out, and opens a new stream at
// the next request.

import assert from "node:assert/strict";
import { beforeEach, it } from "node:test";
import { openTerminal } from "@earendil-works/pi-roam/v1/server";
import { Connection, type TransportEvents } from "@earendil-works/pi-roam/v1/worker";
import { IDLE_MS, type IdleClock, idleConnection } from "../idle.ts";

/** A timer queue the test moves by hand. */
class FakeClock implements IdleClock {
	now = 0;
	#next = 1;
	#timers = new Map<number, { at: number; fn: () => void }>();

	setTimeout(fn: () => void, ms: number): unknown {
		const id = this.#next++;
		this.#timers.set(id, { at: this.now + ms, fn });
		return { id, unref: () => {} };
	}

	clearTimeout(handle: unknown): void {
		if (typeof handle === "object" && handle !== null && "id" in handle)
			this.#timers.delete((handle as { id: number }).id);
	}

	advance(ms: number): void {
		this.now += ms;
		for (;;) {
			const due = [...this.#timers.entries()]
				.filter(([, timer]) => timer.at <= this.now)
				.sort((a, b) => a[1].at - b[1].at);
			const first = due[0];
			if (first === undefined) return;
			this.#timers.delete(first[0]);
			first[1].fn();
		}
	}
}

type Frame = { readonly type: number; readonly id: number; readonly json: Record<string, unknown> };

const REQUEST = 1;
const RESULT = 2;
const EVENT = 4;

function encode(type: number, id: number, json: unknown): Buffer {
	const body = Buffer.from(JSON.stringify(json), "utf8");
	const header = Buffer.alloc(13);
	header.writeUInt32BE(9 + body.length, 0);
	header.writeUInt8(type, 4);
	header.writeUInt32BE(id, 5);
	header.writeUInt32BE(body.length, 9);
	return Buffer.concat([header, body]);
}

/** A pi-env daemon speaking just enough of the wire to answer a Connection, over a stream the test can watch. */
class FakeDaemon {
	opens = 0;
	closes = 0;
	readonly requests: Frame[] = [];
	onRequest: ((frame: Frame, daemon: FakeDaemon) => void) | undefined;
	#events: TransportEvents | undefined;
	#buffer = Buffer.alloc(0);
	#waiters: { op: string; resolve: (frame: Frame) => void }[] = [];

	/** Resolves with the next request whose op is `op` (one already seen counts only if still awaited). */
	waitFor(op: string): Promise<Frame> {
		return new Promise((resolve) => this.#waiters.push({ op, resolve }));
	}

	readonly opener = async (token: string, events: TransportEvents) => {
		this.opens++;
		this.#events = events;
		this.#buffer = Buffer.alloc(0);
		events.data(new TextEncoder().encode(`PI-ENV ${token}\n`));
		return {
			write: (data: Uint8Array) => this.#receive(Buffer.from(data)),
			close: () => {
				this.closes++;
				return Promise.resolve();
			},
		};
	};

	reply(id: number, json: unknown): void {
		this.#events?.data(encode(RESULT, id, json));
	}

	event(id: number, json: unknown): void {
		this.#events?.data(encode(EVENT, id, json));
	}

	#receive(data: Buffer): void {
		this.#buffer = Buffer.concat([this.#buffer, data]);
		for (;;) {
			if (this.#buffer.length < 4) return;
			const length = this.#buffer.readUInt32BE(0);
			if (this.#buffer.length < 4 + length) return;
			const body = this.#buffer.subarray(4, 4 + length);
			this.#buffer = this.#buffer.subarray(4 + length);
			const type = body.readUInt8(0);
			const id = body.readUInt32BE(1);
			const jsonLength = body.readUInt32BE(5);
			const json = JSON.parse(body.subarray(9, 9 + jsonLength).toString("utf8")) as Record<string, unknown>;
			if (type !== REQUEST) continue;
			const frame: Frame = { type, id, json };
			this.requests.push(frame);
			const op = typeof json.op === "string" ? json.op : "";
			const waiter = this.#waiters.findIndex((waiting) => waiting.op === op);
			if (waiter >= 0) this.#waiters.splice(waiter, 1)[0]?.resolve(frame);
			if (json.op === "hello") {
				this.reply(id, {
					protocol: 1,
					version: "1.0.0",
					os: "linux",
					arch: "x86_64",
					home: "/root",
					tmpdir: "/tmp",
					separator: "/",
					cwd: "/",
					driveCwds: {},
					pid: 1,
					exe: "/usr/bin/pi-env",
					features: ["process", "pty", "keptPty"],
				});
				continue;
			}
			this.onRequest?.(frame, this);
		}
	}
}

let clock: FakeClock;
let daemon: FakeDaemon;
beforeEach(() => {
	clock = new FakeClock();
	daemon = new FakeDaemon();
});

it("closes a quiet stream after five minutes and opens a new one at the next request", async () => {
	const connection = idleConnection(Connection, { transport: daemon.opener }, { clock });
	daemon.onRequest = (frame, at) => at.reply(frame.id, { exitCode: 0 });
	await connection.request("exec", { command: "true" });
	assert.equal(daemon.opens, 1);
	clock.advance(IDLE_MS - 1);
	assert.equal(daemon.closes, 0);
	clock.advance(1);
	assert.equal(daemon.closes, 1);
	await connection.request("exec", { command: "true" });
	assert.equal(daemon.opens, 2);
	await connection.close();
});

it("keeps the stream while a request is in flight, then lets it go when quiet", async () => {
	const connection = idleConnection(Connection, { transport: daemon.opener }, { clock });
	let held: number | undefined;
	daemon.onRequest = (frame, at) => {
		if (frame.json.op === "exec") held = frame.id;
		else at.reply(frame.id, {});
	};
	const got = daemon.waitFor("exec");
	const request = connection.request("exec", { command: "sleep 1" });
	const frame = await got;
	held = frame.id;
	clock.advance(10 * IDLE_MS);
	assert.equal(daemon.closes, 0);
	daemon.reply(held, { exitCode: 0 });
	await request;
	clock.advance(IDLE_MS);
	assert.equal(daemon.closes, 1);
});

it("counts an open terminal as in flight until it ends", async () => {
	const connection = idleConnection(Connection, { transport: daemon.opener }, { clock });
	let pty: number | undefined;
	daemon.onRequest = (frame, at) => {
		if (frame.json.op === "pty") {
			pty = frame.id;
			at.event(frame.id, { kind: "started", pid: 77 });
		} else at.reply(frame.id, {});
	};
	const terminal = await openTerminal(connection, {
		cwd: "/",
		argv: ["sh"],
		cols: 80,
		rows: 24,
		onData: () => {},
	});
	assert.equal(typeof pty, "number");
	clock.advance(10 * IDLE_MS);
	assert.equal(daemon.closes, 0);
	daemon.reply(pty ?? 0, { exitCode: 0 });
	await terminal.exited;
	clock.advance(IDLE_MS);
	assert.equal(daemon.closes, 1);
});

it("keeps the stream for a program process, but not for the fetch helper", async () => {
	const connection = idleConnection(Connection, { transport: daemon.opener }, { clock });
	let held: number | undefined;
	daemon.onRequest = (frame, at) => {
		if (frame.json.op === "process") held = frame.id;
		else at.reply(frame.id, {});
	};
	const gotProgram = daemon.waitFor("process");
	const program = connection.request("process", { cwd: "/", argv: ["node", "server.js"] });
	const programFrame = await gotProgram;
	held = programFrame.id;
	clock.advance(10 * IDLE_MS);
	assert.equal(daemon.closes, 0);
	daemon.reply(held, { exitCode: 0 });
	await program;

	// The fetch helper is a long request too, but one that must not keep a quiet connection awake.
	const gotHelper = daemon.waitFor("process");
	const helper = connection.request("process", {
		cwd: "/",
		argv: ["/usr/bin/pi-env", "http", "--token", "abc123"],
	});
	helper.catch(() => {});
	const helperFrame = await gotHelper;
	assert.notEqual(helperFrame.id, programFrame.id);
	clock.advance(IDLE_MS);
	assert.equal(daemon.closes, 1);
	await assert.rejects(helper);
	await connection.close();
});
