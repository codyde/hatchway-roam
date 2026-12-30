// Proves the post box for real on this Mac: door/post.py and post-box.ts over the fake hub's machine exec and a real
// pi-env daemon. Offsets make repeated, doubled and reordered calls harmless; lost answers recover; a dead keeper ends
// the stream and pi-env reconnects; 8 MiB flows both ways; two connections run at once; the helper uploads in chunks
// once; and the whole path runs hello, exec, files and a kept terminal across a reconnect.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { BACKGROUND_CONTEXT, withAbortSignal } from "@earendil-works/pi-roam/v1";
import {
	attachTerminal,
	Connection,
	closeTerminal,
	listTerminals,
	openTerminal,
	piEnvDaemons,
	RemoteExecutionEnv,
	type TransportEvents,
} from "@earendil-works/pi-roam/v1/server";
import { HubError, hubClient } from "../hub-client.ts";
import { postBoxOf } from "../post-box.ts";
import { type FakeHub, type FakeMachine, fakeHub } from "./fake-hub.ts";

const ctx = BACKGROUND_CONTEXT;
const postScript = () => readFileSync(new URL("../door/post.py", import.meta.url), "utf8");
const POST_PY = readFileSync(new URL("../door/post.py", import.meta.url), "utf8");

function sleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitUntil(check: () => boolean, what: string, ms = 15_000): Promise<void> {
	const deadline = Date.now() + ms;
	while (Date.now() < deadline) {
		if (check()) return;
		await sleep(10);
	}
	assert.ok(check(), what);
}

function noEvents(): TransportEvents {
	return { data() {}, log() {}, end() {} };
}

function hereSystem(): { platform: "linux" | "darwin"; arch: "x64" | "arm64" } {
	return {
		platform: process.platform === "darwin" ? "darwin" : "linux",
		arch: process.arch === "arm64" ? "arm64" : "x64",
	};
}

function daemonPath(): string {
	const path = piEnvDaemons().for(hereSystem());
	assert.ok(path !== undefined, "pi-env has a daemon for this system");
	return path;
}

function daemonHash(): string {
	return createHash("sha256").update(readFileSync(daemonPath())).digest("hex");
}

function alive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}

function killPid(pid: number, signal: NodeJS.Signals = "SIGKILL"): void {
	try {
		process.kill(pid, signal);
	} catch {
		// Already gone.
	}
}

async function machineWith(fake: FakeHub, options: Parameters<FakeHub["addMachine"]>[0] = {}): Promise<FakeMachine> {
	return fake.addMachine({ id: "m1", name: "studio", ...options });
}

function postPath(machine: FakeMachine): string {
	return join(machine.home, ".hatchway-roam", "post.py");
}

function connectionDirs(machine: FakeMachine): string[] {
	const dir = join(machine.home, ".hatchway-roam", "c");
	try {
		return readdirSync(dir).filter((name) => !name.startsWith("."));
	} catch {
		return [];
	}
}

async function preparedBox(fake: FakeHub, machine: FakeMachine) {
	const hub = hubClient({ config: fake.config });
	const box = postBoxOf({ hub, daemons: piEnvDaemons(), script: postScript });
	const transport = await box.open(machine.id, "ab".repeat(16), noEvents(), ctx);
	await transport.close();
	return { hub, box };
}

function installCustomHelper(machine: FakeMachine, body: string): string {
	const hash = createHash("sha256").update(body).digest("hex");
	const dir = join(machine.home, ".hatchway-roam", "helpers", hash);
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	const path = join(dir, "pi-env");
	writeFileSync(path, body, { mode: 0o700 });
	chmodSync(path, 0o755);
	return hash;
}

function metaFor(token: string, helper: string): string {
	return Buffer.from(JSON.stringify({ token, helper }), "utf8").toString("base64");
}

async function postSend(
	hub: ReturnType<typeof hubClient>,
	machine: FakeMachine,
	id: string,
	offset: number,
	data: string | Buffer,
	meta?: string,
): Promise<{ ok: boolean; error?: string }> {
	const stdin = Buffer.from(Buffer.from(data).toString("base64"), "utf8");
	const command = `python3 "$HOME/.hatchway-roam/post.py" send ${id} ${offset}${meta === undefined ? "" : ` '${meta}'`}`;
	const answer = await hub.machineExec(machine.id, command, stdin, 30_000, ctx);
	return parsePostAnswer(answer.stdout).json as { ok: boolean; error?: string };
}

async function postTakeRaw(
	hub: ReturnType<typeof hubClient>,
	machine: FakeMachine,
	id: string,
	offset: number,
	seconds: number,
	timeoutMs = 40_000,
): Promise<{
	ok: boolean;
	error?: string;
	offset?: number;
	ended?: boolean;
	text: string;
}> {
	const command = `python3 "$HOME/.hatchway-roam/post.py" take ${id} ${offset} ${seconds}`;
	const answer = await hub.machineExec(machine.id, command, undefined, timeoutMs, ctx);
	const parsed = parsePostAnswer(answer.stdout).json;
	const text = typeof parsed.data === "string" ? Buffer.from(parsed.data, "base64").toString("utf8") : "";
	return {
		ok: parsed.ok === true,
		...(typeof parsed.error === "string" ? { error: parsed.error } : {}),
		...(typeof parsed.offset === "number" ? { offset: parsed.offset } : {}),
		...(typeof parsed.ended === "boolean" ? { ended: parsed.ended } : {}),
		text,
	};
}

function parsePostAnswer(stdout: string): { json: Record<string, unknown> } {
	const line = stdout.trim().split("\n").at(-1) ?? "";
	try {
		const value = JSON.parse(line) as unknown;
		if (typeof value === "object" && value !== null) return { json: value as Record<string, unknown> };
	} catch {
		// Fall through to an empty record.
	}
	return { json: { ok: false, error: "bad answer" } };
}

async function postEnd(hub: ReturnType<typeof hubClient>, machine: FakeMachine, id: string): Promise<void> {
	await hub
		.machineExec(machine.id, `python3 "$HOME/.hatchway-roam/post.py" end ${id}`, undefined, 20_000, ctx)
		.catch(() => undefined);
}

async function takeUntil(
	hub: ReturnType<typeof hubClient>,
	machine: FakeMachine,
	id: string,
	offset: number,
	predicate: (text: string) => boolean,
	seconds = 5,
): Promise<string> {
	const deadline = Date.now() + seconds * 1000;
	let text = "";
	while (Date.now() < deadline) {
		const answer = await postTakeRaw(hub, machine, id, offset, 1);
		if (!answer.ok) throw new Error(answer.error ?? "take failed");
		text = answer.text;
		if (predicate(text)) return text;
		await sleep(20);
	}
	throw new Error(`take never matched: ${JSON.stringify(text)}`);
}

test("first use learns the system and installs the script and helper in chunks, once, private", async () => {
	const fake = await fakeHub();
	try {
		const machine = await machineWith(fake);
		const hub = hubClient({ config: fake.config });
		const box = postBoxOf({ hub, daemons: piEnvDaemons(), script: postScript });
		const transport = await box.open(machine.id, "ab".repeat(16), noEvents(), ctx);
		await transport.close();

		const daemon = readFileSync(daemonPath());
		const chunkCount = Math.ceil(daemon.length / (2 * 1024 * 1024));
		assert.ok(chunkCount > 1, "the helper is uploaded in more than one chunk");
		assert.equal(fake.counts.machineExecs, 1 + chunkCount, "one learning exec plus one put per chunk");
		const base = join(machine.home, ".hatchway-roam");
		assert.equal(statSync(base).mode & 0o777, 0o700);
		assert.equal(statSync(postPath(machine)).mode & 0o777, 0o600);
		assert.equal(readFileSync(postPath(machine), "utf8"), POST_PY);
		const helperFile = join(base, "helpers", daemonHash(), "pi-env");
		assert.equal(statSync(helperFile).mode & 0o777, 0o700);
		assert.ok(readFileSync(helperFile).equals(daemon));

		// A fresh instance on the same computer only looks: script and helper are already there.
		const before = fake.counts.machineExecs;
		const second = postBoxOf({ hub, daemons: piEnvDaemons(), script: postScript });
		const again = await second.open(machine.id, "ab".repeat(16), noEvents(), ctx);
		await again.close();
		assert.equal(fake.counts.machineExecs, before + 1, "the second first use costs one learning exec");

		// Two opens at once share one preparation.
		const third = await fakeHub();
		try {
			const other = await machineWith(third, { id: "m2" });
			const otherHub = hubClient({ config: third.config });
			const sharedBox = postBoxOf({ hub: otherHub, daemons: piEnvDaemons(), script: postScript });
			const [a, b] = await Promise.all([
				sharedBox.open(other.id, "ab".repeat(16), noEvents(), ctx),
				sharedBox.open(other.id, "cd".repeat(16), noEvents(), ctx),
			]);
			await Promise.all([a.close(), b.close()]);
			assert.equal(third.counts.machineExecs, 1 + chunkCount);
		} finally {
			await third.close();
		}
	} finally {
		await fake.close();
	}
});

test("prepare says plainly when python3 is missing", async () => {
	const bin = mkdtempSync(join(process.env.TMPDIR ?? "/tmp", "hatchway-post-bin-"));
	try {
		symlinkSync("/usr/bin/uname", join(bin, "uname"));
		const fake = await fakeHub();
		try {
			const machine = await machineWith(fake);
			const hub = hubClient({ config: fake.config });
			const box = postBoxOf({ hub, daemons: piEnvDaemons(), script: postScript });
			fake.execEnv.PATH = bin;
			await assert.rejects(box.open(machine.id, "ab".repeat(16), noEvents(), ctx), /python3/);
		} finally {
			await fake.close();
		}
	} finally {
		rmSync(bin, { recursive: true, force: true });
	}
});

test("the whole path runs a real pi-env daemon: hello, exec, files, a kept terminal across a reconnect, and no leftover command", async () => {
	const fake = await fakeHub();
	const connections: Connection[] = [];
	const scope = `post-test-${Date.now()}`;
	let keptId: string | undefined;
	let openConnection: (() => Connection) | undefined;
	let liveConnection: Connection | undefined;
	try {
		const machine = await machineWith(fake);
		const hub = hubClient({ config: fake.config });
		const box = postBoxOf({ hub, daemons: piEnvDaemons(), script: postScript });
		openConnection = (): Connection => {
			const connection = new Connection({
				transport: (token, events, signal) => box.open(machine.id, token, events, withAbortSignal(signal, ctx)),
			});
			connections.push(connection);
			liveConnection = connection;
			return connection;
		};

		const connection = openConnection();
		const info = await connection.info();
		assert.equal(info.protocol, 1);
		assert.equal(info.os, process.platform === "darwin" ? "macos" : "linux");
		const dirs = connectionDirs(machine);
		assert.equal(dirs.length, 1);
		const connDir = join(machine.home, ".hatchway-roam", "c", dirs[0] ?? "");
		assert.equal(statSync(connDir).mode & 0o777, 0o700);
		assert.equal(statSync(join(connDir, "s")).mode & 0o777, 0o600);

		// A small request costs two calls, not more (a send and the take that was waiting).
		const before = fake.counts.machineExecs;
		const env = new RemoteExecutionEnv({ connection, id: "post-test", cwd: machine.home });
		for (let i = 0; i < 6; i += 1) {
			const ran = await env.exec(`echo step-${i}`, {}, ctx);
			assert.equal(ran.ok, true);
			if (ran.ok) assert.equal(ran.value.exitCode, 0);
		}
		const delta = fake.counts.machineExecs - before;
		assert.ok(delta <= 2 * 6 + 2, `six small requests took ${delta} calls`);

		const output: string[] = [];
		const ran = await env.exec("echo hi; printf there", { onOutput: (text) => output.push(text) }, ctx);
		assert.equal(ran.ok, true);
		if (ran.ok) assert.equal(ran.value.exitCode, 0);
		assert.equal(output.join(""), "hi\nthere");

		const file = join(machine.home, "note.txt");
		const wrote = await env.writeFile(file, "from pi-env", ctx);
		assert.equal(wrote.ok, true);
		const read = await env.readTextFile(file, ctx);
		assert.equal(read.ok, true);
		if (read.ok) assert.equal(read.value, "from pi-env");

		let terminalOutput = "";
		const terminal = await openTerminal(connection, {
			cwd: machine.home,
			argv: ["/bin/cat"],
			cols: 80,
			rows: 24,
			keep: { scope, tag: { name: "cat" } },
			onData: (bytes) => {
				terminalOutput += Buffer.from(bytes).toString("utf8");
			},
		});
		assert.ok(terminal.kept !== undefined);
		keptId = terminal.kept;
		terminal.write("one\n");
		await waitUntil(() => terminalOutput.includes("one"), "the terminal echoed");
		await connection.close();

		const second = openConnection();
		const listed = await listTerminals(second, scope);
		assert.equal(listed.length, 1);
		assert.equal(listed[0]?.id, keptId);
		let secondOutput = "";
		const attached = await attachTerminal(second, {
			scope,
			id: keptId,
			onData: (bytes) => {
				secondOutput += Buffer.from(bytes).toString("utf8");
			},
		});
		attached.write("two\n");
		await waitUntil(() => secondOutput.includes("two"), "the kept terminal still runs after the reconnect");

		const command = `echo $$ > '${join(machine.home, "sleeper.pid")}'; exec /bin/sleep 30`;
		const started = second.request("exec", { command, cwd: machine.home }, {});
		started.catch(() => {});
		const sleeperFile = join(machine.home, "sleeper.pid");
		await waitUntil(() => existsSync(sleeperFile), "the command started");
		const sleeper = Number(readFileSync(sleeperFile, "utf8").trim());
		assert.ok(Number.isInteger(sleeper) && sleeper > 0);
		assert.ok(alive(sleeper), "the command is still running");

		await closeTerminal(second, scope, keptId);
		keptId = undefined;
		await second.close();
		await waitUntil(() => !alive(sleeper), "the command stopped when the connection ended", 10_000);
		await waitUntil(() => connectionDirs(machine).length === 0, "the connection folders are gone");
	} finally {
		if (keptId !== undefined && openConnection !== undefined) {
			const cleanup = liveConnection ?? openConnection();
			await closeTerminal(cleanup, scope, keptId).catch(() => {});
			if (cleanup !== liveConnection) await cleanup.close().catch(() => {});
			keptId = undefined;
		}
		for (const connection of connections) await connection.close().catch(() => {});
		await fake.close();
	}
});

test("offsets make sends and takes safe to double, reorder and repeat", async () => {
	const fake = await fakeHub();
	try {
		const machine = await machineWith(fake);
		const { hub } = await preparedBox(fake, machine);
		const helper = installCustomHelper(
			machine,
			"#!/bin/sh\nwhile IFS= read -r line; do printf 'echo:%s\\n' \"$line\"; done\n",
		);
		const token = "ab".repeat(16);
		const id = "a1".repeat(8);
		const meta = metaFor(token, helper);
		assert.equal((await postSend(hub, machine, id, 0, "hello\n", meta)).ok, true);
		assert.equal((await postSend(hub, machine, id, 0, "hello\n")).ok, true, "a doubled send is harmless");
		const first = await takeUntil(hub, machine, id, 0, (text) => text.includes("echo:hello\n"));
		assert.equal(first, "echo:hello\n", "the doubled send reached the helper once");
		const repeated = await postTakeRaw(hub, machine, id, 0, 2);
		assert.equal(repeated.ok, true);
		assert.equal(repeated.text, "echo:hello\n", "a repeated take returns the same bytes");
		const acknowledged = Buffer.byteLength(first);
		const ack = await postTakeRaw(hub, machine, id, acknowledged, 0.2);
		assert.equal(ack.ok, true);
		assert.equal(ack.text, "");
		const behind = await postTakeRaw(hub, machine, id, 0, 0.2);
		assert.equal(behind.ok, false);
		assert.match(behind.error ?? "", /moved past/);
		assert.equal((await postSend(hub, machine, id, 6, "again\n")).ok, true);
		const next = await takeUntil(hub, machine, id, acknowledged, (text) => text.includes("echo:again\n"));
		assert.equal(next, "echo:again\n");

		const id2 = "b2".repeat(8);
		assert.equal((await postSend(hub, machine, id2, 6, "world\n", metaFor(token, helper))).ok, true);
		assert.equal((await postSend(hub, machine, id2, 0, "hello\n")).ok, true);
		const reordered = await takeUntil(hub, machine, id2, 0, (text) => text.includes("world\n"));
		assert.equal(reordered, "echo:hello\necho:world\n", "reordered sends reach the helper in order");
		await postEnd(hub, machine, id);
		await postEnd(hub, machine, id2);
	} finally {
		await fake.close();
	}
});

test("the helper upload is atomic, verified, repeatable and lands once", async () => {
	const fake = await fakeHub();
	try {
		const machine = await machineWith(fake);
		const { hub } = await preparedBox(fake, machine);
		const data = Buffer.from(`${"x".repeat(100_000)}end\n`);
		const hash = createHash("sha256").update(data).digest("hex");
		const helperDir = join(machine.home, ".hatchway-roam", "helpers", hash);
		const put = async (offset: number, chunk: Buffer, digest = hash, total = data.length) => {
			const command = `python3 "$HOME/.hatchway-roam/post.py" put ${digest} ${offset} ${total}`;
			const answer = await hub.machineExec(
				machine.id,
				command,
				Buffer.from(chunk.toString("base64"), "utf8"),
				20_000,
				ctx,
			);
			return parsePostAnswer(answer.stdout).json;
		};
		const firstChunk = data.subarray(0, 40_000);
		const one = await put(0, firstChunk);
		assert.equal(one.ok, true);
		assert.equal(one.done, false);
		assert.equal(existsSync(join(helperDir, "pi-env")), false, "no partial helper is visible");
		const oneAgain = await put(0, firstChunk);
		assert.equal(oneAgain.ok, true);
		assert.equal(oneAgain.done, false);
		const two = await put(40_000, data.subarray(40_000));
		assert.equal(two.ok, true);
		assert.equal(two.done, true);
		assert.equal(statSync(join(helperDir, "pi-env")).mode & 0o777, 0o700);
		assert.ok(readFileSync(join(helperDir, "pi-env")).equals(data));
		const again = await put(0, firstChunk);
		assert.equal(again.ok, true);
		assert.equal(again.done, true, "a finished helper is left alone");

		const badHash = "0".repeat(64);
		const bad = await put(0, Buffer.from("nope"), badHash, 4);
		assert.equal(bad.ok, false);
		assert.equal(existsSync(join(machine.home, ".hatchway-roam", "helpers", badHash, "pi-env")), false);
	} finally {
		await fake.close();
	}
});

test("a lost answer to a send or take is repeated safely and the command runs once", async () => {
	const fake = await fakeHub();
	const connections: Connection[] = [];
	try {
		const machine = await machineWith(fake);
		const hub = hubClient({ config: fake.config });
		const box = postBoxOf({ hub, daemons: piEnvDaemons(), script: postScript });
		const connection = new Connection({
			transport: (token, events, signal) => box.open(machine.id, token, events, withAbortSignal(signal, ctx)),
		});
		connections.push(connection);
		const info = await connection.info();
		assert.equal(info.protocol, 1);
		const env = new RemoteExecutionEnv({ connection, id: "lost", cwd: machine.home });
		const output: string[] = [];
		fake.faults.machineDrops = 2;
		const ran = await env.exec("echo once", { onOutput: (text) => output.push(text) }, ctx);
		assert.equal(ran.ok, true);
		if (ran.ok) assert.equal(ran.value.exitCode, 0);
		assert.equal(output.join(""), "once\n", "the command ran once despite lost answers");
		fake.faults.machineDrops = 0;
		const again = await env.exec("echo twice", { onOutput: (text) => output.push(text) }, ctx);
		assert.equal(again.ok, true);
	} finally {
		for (const connection of connections) await connection.close().catch(() => {});
		await fake.close();
	}
});

test("a keeper that died ends the transport and pi-env reconnects on the next request", async () => {
	const fake = await fakeHub();
	const connections: Connection[] = [];
	try {
		const machine = await machineWith(fake);
		const hub = hubClient({ config: fake.config });
		const box = postBoxOf({ hub, daemons: piEnvDaemons(), script: postScript });
		const openConnection = (): Connection => {
			const connection = new Connection({
				transport: (token, events, signal) => box.open(machine.id, token, events, withAbortSignal(signal, ctx)),
			});
			connections.push(connection);
			return connection;
		};
		const connection = openConnection();
		await connection.info();
		const env = new RemoteExecutionEnv({ connection, id: "dead", cwd: machine.home });
		const before = await env.exec("echo before", {}, ctx);
		assert.equal(before.ok, true);
		const dirs = connectionDirs(machine);
		assert.equal(dirs.length, 1);
		const oldDir = join(machine.home, ".hatchway-roam", "c", dirs[0] ?? "");
		let keeperPid = Number.NaN;
		let helperPid = Number.NaN;
		await waitUntil(() => {
			try {
				keeperPid = Number(readFileSync(join(oldDir, "keeper.pid"), "utf8").trim());
				helperPid = Number(readFileSync(join(oldDir, "helper.pid"), "utf8").trim());
				return Number.isInteger(keeperPid) && Number.isInteger(helperPid);
			} catch {
				return false;
			}
		}, "the keeper and helper pids are written");
		killPid(keeperPid, "SIGKILL");
		await waitUntil(() => !alive(keeperPid), "the keeper died");
		await waitUntil(() => !alive(helperPid), "the helper ended when its keeper died");

		let worked = false;
		const deadline = Date.now() + 15_000;
		while (Date.now() < deadline) {
			const output: string[] = [];
			const ran = await env
				.exec("echo after", { onOutput: (text) => output.push(text) }, ctx)
				.catch(() => ({ ok: false as const }));
			if (ran.ok && ran.value.exitCode === 0 && output.join("") === "after\n") {
				worked = true;
				break;
			}
			await sleep(100);
		}
		assert.equal(worked, true, "pi-env reconnected after the keeper died");
		const newer = connectionDirs(machine);
		assert.equal(newer.length, 1);
		assert.notEqual(newer[0], dirs[0]);
		const newKeeper = Number(
			readFileSync(join(machine.home, ".hatchway-roam", "c", newer[0] ?? "", "keeper.pid"), "utf8").trim(),
		);
		assert.notEqual(newKeeper, keeperPid);
		await waitUntil(() => !existsSync(oldDir), "the old connection folder is cleaned up");
	} finally {
		for (const connection of connections) await connection.close().catch(() => {});
		await fake.close();
	}
});

test("8 MiB flows both ways through a real connection", async () => {
	const fake = await fakeHub();
	const connections: Connection[] = [];
	try {
		const machine = await machineWith(fake);
		const hub = hubClient({ config: fake.config });
		const box = postBoxOf({ hub, daemons: piEnvDaemons(), script: postScript });
		const connection = new Connection({
			transport: (token, events, signal) => box.open(machine.id, token, events, withAbortSignal(signal, ctx)),
		});
		connections.push(connection);
		await connection.info();
		const env = new RemoteExecutionEnv({ connection, id: "big", cwd: machine.home });
		const unit = "0123456789abcdef0123456789abcdef\n";
		const size = 8 * 1024 * 1024;
		const content = unit.repeat(Math.ceil(size / unit.length)).slice(0, size);
		const wanted = createHash("sha256").update(content).digest("hex");
		const file = join(machine.home, "big.txt");
		const wrote = await env.writeFile(file, content, ctx);
		assert.equal(wrote.ok, true);
		assert.equal(createHash("sha256").update(readFileSync(file)).digest("hex"), wanted);
		const read = await env.readTextFile(file, ctx);
		assert.equal(read.ok, true);
		if (read.ok) {
			assert.equal(read.value.length, size);
			assert.equal(createHash("sha256").update(read.value).digest("hex"), wanted);
		}
	} finally {
		for (const connection of connections) await connection.close().catch(() => {});
		await fake.close();
	}
});

test("two connections on one computer run at once and closing one leaves the other", async () => {
	const fake = await fakeHub();
	const connections: Connection[] = [];
	try {
		const machine = await machineWith(fake);
		const hub = hubClient({ config: fake.config });
		const box = postBoxOf({ hub, daemons: piEnvDaemons(), script: postScript });
		const openConnection = (): Connection => {
			const connection = new Connection({
				transport: (token, events, signal) => box.open(machine.id, token, events, withAbortSignal(signal, ctx)),
			});
			connections.push(connection);
			return connection;
		};
		const one = openConnection();
		const two = openConnection();
		await Promise.all([one.info(), two.info()]);
		const envOne = new RemoteExecutionEnv({ connection: one, id: "one", cwd: machine.home });
		const envTwo = new RemoteExecutionEnv({ connection: two, id: "two", cwd: machine.home });
		const [a, b] = await Promise.all([envOne.exec("printf one", {}, ctx), envTwo.exec("printf two", {}, ctx)]);
		assert.equal(a.ok && a.value.exitCode === 0, true);
		assert.equal(b.ok && b.value.exitCode === 0, true);
		const [wroteOne, wroteTwo] = await Promise.all([
			envOne.writeFile(join(machine.home, "one.txt"), "first", ctx),
			envTwo.writeFile(join(machine.home, "two.txt"), "second", ctx),
		]);
		assert.equal(wroteOne.ok, true);
		assert.equal(wroteTwo.ok, true);
		assert.equal(connectionDirs(machine).length, 2);
		await one.close();
		await waitUntil(() => connectionDirs(machine).length === 1, "closing one keeper leaves the other");
		const afterTwo = await envTwo.readTextFile(join(machine.home, "two.txt"), ctx);
		assert.equal(afterTwo.ok, true);
		if (afterTwo.ok) assert.equal(afterTwo.value, "second");
		const still = await envTwo.exec("echo still", {}, ctx);
		assert.equal(still.ok, true);
		await two.close();
		await waitUntil(() => connectionDirs(machine).length === 0, "both connection folders are gone");
	} finally {
		for (const connection of connections) await connection.close().catch(() => {});
		await fake.close();
	}
});

test("a keeper ends its helper and folder after idling", async () => {
	const fake = await fakeHub();
	fake.execEnv.HATCHWAY_ROAM_POST_IDLE = "0.6";
	try {
		const machine = await machineWith(fake);
		const { hub } = await preparedBox(fake, machine);
		const helper = installCustomHelper(machine, "#!/bin/sh\ncat >/dev/null\n");
		const id = "c3".repeat(8);
		const sent = await postSend(hub, machine, id, 0, "x", metaFor("ab".repeat(16), helper));
		assert.equal(sent.ok, true);
		const dir = join(machine.home, ".hatchway-roam", "c", id);
		let keeperPid = Number.NaN;
		let helperPid = Number.NaN;
		await waitUntil(() => {
			try {
				keeperPid = Number(readFileSync(join(dir, "keeper.pid"), "utf8").trim());
				helperPid = Number(readFileSync(join(dir, "helper.pid"), "utf8").trim());
				return Number.isInteger(keeperPid) && Number.isInteger(helperPid);
			} catch {
				return false;
			}
		}, "the keeper and helper pids are written");
		await waitUntil(() => !existsSync(dir), "the folder is removed after the idle time", 8_000);
		await waitUntil(() => !alive(keeperPid), "the keeper ended");
		await waitUntil(() => !alive(helperPid), "the helper ended");
	} finally {
		await fake.close();
	}
});

test("first use on an offline computer reports offline", async () => {
	const fake = await fakeHub();
	try {
		const machine = await machineWith(fake);
		const hub = hubClient({ config: fake.config });
		const box = postBoxOf({ hub, daemons: piEnvDaemons(), script: postScript });
		fake.faults.machineOffline = true;
		await assert.rejects(box.open(machine.id, "ab".repeat(16), noEvents(), ctx), (error: unknown) => {
			assert.ok(error instanceof HubError);
			assert.equal(error.kind, "offline");
			return true;
		});
	} finally {
		await fake.close();
	}
});

test("take waits 25 s at most", async () => {
	const fake = await fakeHub();
	try {
		const machine = await machineWith(fake);
		const { hub } = await preparedBox(fake, machine);
		const helper = installCustomHelper(machine, "#!/bin/sh\ncat >/dev/null\n");
		const id = "d4".repeat(8);
		assert.equal((await postSend(hub, machine, id, 0, "x", metaFor("ab".repeat(16), helper))).ok, true);
		const started = Date.now();
		const answer = await postTakeRaw(hub, machine, id, 0, 100, 40_000);
		const elapsed = Date.now() - started;
		assert.equal(answer.ok, true);
		assert.equal(answer.ended, false);
		assert.equal(answer.text, "");
		assert.ok(elapsed >= 24_000, `take waited ${elapsed} ms`);
		assert.ok(elapsed <= 31_000, `take waited ${elapsed} ms`);
		await postEnd(hub, machine, id);
	} finally {
		await fake.close();
	}
});
