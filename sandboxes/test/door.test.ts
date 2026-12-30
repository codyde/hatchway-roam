// Proves door.py and door.ts for real on this Mac: the door protocol, --check and replacement, secrets and limits, and
// the whole path through the fake hub + hub-client + door + a real pi-env daemon (hello, exec, files, kept terminal
// across a reconnect, commands stopped when the connection ends). Node's test runner, no browser.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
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
	utimesSync,
	writeFileSync,
} from "node:fs";
import { type AddressInfo, connect, createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { BACKGROUND_CONTEXT, type Context, withAbortSignal, withCancel } from "@earendil-works/pi-roam/v1";
import {
	attachTerminal,
	Connection,
	closeTerminal,
	listTerminals,
	openTerminal,
	piEnvDaemons,
	RemoteExecutionEnv,
	type Transport,
} from "@earendil-works/pi-roam/v1/server";
import { doorOf } from "../door.ts";
import type { Hub } from "../hub.ts";
import { HubError, hubClient } from "../hub-client.ts";
import { type FakeHub, fakeHub } from "./fake-hub.ts";

const doorScript = () => readFileSync(new URL("../door/door.py", import.meta.url), "utf8");

const ctx = BACKGROUND_CONTEXT;
const DOOR_PY = readFileSync(new URL("../door/door.py", import.meta.url), "utf8");

function sleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitUntil(check: () => boolean, what: string, ms = 10_000): Promise<void> {
	const deadline = Date.now() + ms;
	while (Date.now() < deadline) {
		if (check()) return;
		await sleep(10);
	}
	assert.ok(check(), what);
}

async function waitUntilAsync(check: () => Promise<boolean>, what: string, ms = 10_000): Promise<void> {
	const deadline = Date.now() + ms;
	while (Date.now() < deadline) {
		if (await check()) return;
		await sleep(20);
	}
	assert.ok(await check(), what);
}

async function freePort(): Promise<number> {
	const server = createServer();
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
	const port = (server.address() as AddressInfo).port;
	await new Promise<void>((resolve) => server.close(() => resolve()));
	return port;
}

function runDoor(
	dir: string,
	port: number,
	args: string[],
	env: Record<string, string> = {},
): Promise<{
	status: number | null;
	stdout: string;
	stderr: string;
}> {
	return new Promise((resolve) => {
		const child = spawn("python3", [join(dir, "door.py"), "--port", String(port), ...args], {
			env: { ...process.env, HATCHWAY_DOOR_BIND: "127.0.0.1", ...env },
			stdio: ["ignore", "pipe", "pipe"],
		});
		let stdout = "";
		let stderr = "";
		child.stdout.on("data", (chunk: Buffer) => {
			stdout += chunk.toString("utf8");
		});
		child.stderr.on("data", (chunk: Buffer) => {
			stderr += chunk.toString("utf8");
		});
		child.on("close", (status) => resolve({ status, stdout, stderr }));
	});
}

function startForegroundDoor(dir: string, port: number, env: Record<string, string> = {}) {
	return spawn("python3", [join(dir, "door.py"), "--port", String(port), "--foreground"], {
		env: { ...process.env, HATCHWAY_DOOR_BIND: "127.0.0.1", ...env },
		stdio: "ignore",
	});
}

function tcpRequest(port: number, payload: string | Uint8Array, timeoutMs = 3000): Promise<Buffer> {
	return new Promise((resolve) => {
		const socket = connect({ host: "127.0.0.1", port });
		const chunks: Buffer[] = [];
		const timer = setTimeout(() => {
			socket.destroy();
			resolve(Buffer.concat(chunks));
		}, timeoutMs);
		socket.on("connect", () => socket.write(payload));
		socket.on("data", (chunk: Buffer) => chunks.push(chunk));
		socket.on("error", () => {
			clearTimeout(timer);
			resolve(Buffer.concat(chunks));
		});
		socket.on("close", () => {
			clearTimeout(timer);
			resolve(Buffer.concat(chunks));
		});
	});
}

function writeSecret(dir: string, name: string, value: string): void {
	mkdirSync(join(dir, "secrets"), { recursive: true, mode: 0o700 });
	writeFileSync(join(dir, "secrets", name), `${value}\n`, { mode: 0o600 });
	chmodSync(join(dir, "secrets", name), 0o600);
}

function killPid(pid: number): void {
	try {
		process.kill(pid, "SIGKILL");
	} catch {
		// Already gone.
	}
}

function alive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}

function readPid(dir: string): number | undefined {
	try {
		const pid = Number(readFileSync(join(dir, "door.pid"), "utf8").trim());
		return Number.isInteger(pid) && pid > 0 ? pid : undefined;
	} catch {
		return undefined;
	}
}

function makeGate(): { readonly promise: Promise<void>; release(): void } {
	let release!: () => void;
	const promise = new Promise<void>((resolve) => {
		release = resolve;
	});
	return {
		promise,
		release: () => release(),
	};
}

function noEvents() {
	return { data() {}, log() {}, end() {} };
}

function fakeHelper(): Buffer {
	return Buffer.from("#!/bin/sh\nwhile IFS= read -r line; do printf 'echo:%s\\n' \"$line\"; done\n", "utf8");
}

test("door.py --check knows its version and a new door replaces an older one without killing its live connection", async () => {
	const dir = mkdtempSync(join(tmpdir(), "hatchway-door-replace-"));
	const port = await freePort();
	const secret = "a1b2c3d4".repeat(8);
	let old: ReturnType<typeof spawn> | undefined;
	let newPid: number | undefined;
	let live: Socket | undefined;
	try {
		writeSecret(dir, "s1", secret);
		const oldSource = DOOR_PY.replace(/^VERSION = 2$/m, "VERSION = 0");
		assert.notEqual(oldSource, DOOR_PY);
		writeFileSync(join(dir, "door.py"), oldSource, { mode: 0o600 });
		old = startForegroundDoor(dir, port);
		await waitUntilAsync(async () => (await runDoor(dir, port, ["--check"])).status === 0, "old door listens");

		const helper = fakeHelper();
		const put = await tcpRequest(port, Buffer.concat([Buffer.from(`${secret} put ${helper.length}\n`), helper]));
		assert.equal(put.toString(), "ok\n");

		live = connect({ host: "127.0.0.1", port });
		await new Promise<void>((resolve) => live?.once("connect", () => resolve()));
		let liveText = "";
		live.on("data", (chunk: Buffer) => {
			liveText += chunk.toString("utf8");
		});
		live.write(`${secret} serve ${"ab12".repeat(8)}\nhello\n`);
		await waitUntil(() => liveText.includes("echo:hello\n"), "old door serves its connection");

		writeFileSync(join(dir, "door.py"), DOOR_PY, { mode: 0o600 });
		const stale = await runDoor(dir, port, ["--check"]);
		assert.notEqual(stale.status, 0);
		const started = await runDoor(dir, port, ["--start"]);
		assert.equal(started.status, 0, started.stderr);
		await waitUntilAsync(async () => (await runDoor(dir, port, ["--check"])).status === 0, "new door listens");
		newPid = readPid(dir);
		assert.ok(newPid !== undefined);
		assert.notEqual(newPid, old.pid);
		const again = await runDoor(dir, port, ["--start"]);
		assert.equal(again.status, 0);
		assert.equal(readPid(dir), newPid, "starting a door of the same version leaves it alone");
		assert.equal(old.exitCode, null, "the old door stays alive for its connection");

		live.write("still\n");
		await waitUntil(() => liveText.includes("echo:still\n"), "the old connection still works");
		const checked = await tcpRequest(port, `${secret} check\n`);
		assert.equal(checked.toString(), "door 2\n");

		live.destroy();
		live = undefined;
		await waitUntil(
			() => old?.exitCode !== null || old?.signalCode !== null,
			"the old door exits after its connection ends",
		);
	} finally {
		live?.destroy();
		if (old !== undefined && old.exitCode === null && old.pid !== undefined) killPid(old.pid);
		if (newPid !== undefined) {
			try {
				process.kill(newPid, "SIGTERM");
			} catch {
				// Already gone.
			}
		}
		await sleep(50);
		if (newPid !== undefined && alive(newPid)) killPid(newPid);
		rmSync(dir, { recursive: true, force: true });
	}
});

test("door.py keeps 16 secrets, authenticates in constant time, times out the first line, caps pending connections, and keeps logs small", async () => {
	const dir = mkdtempSync(join(tmpdir(), "hatchway-door-rules-"));
	const port = await freePort();
	let child: ReturnType<typeof spawn> | undefined;
	let capChild: ReturnType<typeof spawn> | undefined;
	try {
		mkdirSync(join(dir, "secrets"), { recursive: true, mode: 0o700 });
		const values: string[] = [];
		for (let i = 0; i < 18; i += 1) {
			const value = `secret-${String(i).padStart(2, "0")}`;
			values.push(value);
			const path = join(dir, "secrets", `file-${String(i).padStart(2, "0")}`);
			writeFileSync(path, `${value}\n`, { mode: 0o600 });
			chmodSync(path, 0o600);
			utimesSync(path, 1_000_000 + i, 1_000_000 + i);
		}
		writeFileSync(join(dir, "door.py"), DOOR_PY, { mode: 0o600 });
		child = startForegroundDoor(dir, port, { HATCHWAY_DOOR_FIRST_LINE_SECS: "0.4" });
		await waitUntilAsync(async () => (await runDoor(dir, port, ["--check"])).status === 0, "door listens");

		const oldest = await tcpRequest(port, `${values[0]} check\n`);
		assert.equal(oldest.length, 0);
		const newest = await tcpRequest(port, `${values[17]} check\n`);
		assert.equal(newest.toString(), "door 2\n");
		const left = readdirSync(join(dir, "secrets")).sort();
		assert.equal(left.length, 16);
		assert.ok(!left.includes("file-00"));
		assert.ok(!left.includes("file-01"));

		for (let i = 0; i < 20; i += 1) await tcpRequest(port, `wrong-secret-${i} check\n`);
		const logPath = join(dir, "door.log");
		await waitUntil(() => existsSync(logPath), "door wrote a log");
		assert.ok(statSync(logPath).size <= 64 * 1024);
		const logText = readFileSync(logPath, "utf8");
		assert.ok(!logText.includes(values[17]));

		const silent = connect({ host: "127.0.0.1", port });
		let closed = false;
		silent.on("close", () => {
			closed = true;
		});
		silent.on("error", () => {});
		await new Promise<void>((resolve) => silent.once("connect", () => resolve()));
		await waitUntil(() => closed, "a silent connection is closed after the first-line timeout");

		const long = await tcpRequest(port, "x".repeat(300));
		assert.equal(long.length, 0);

		const capPort = await freePort();
		capChild = startForegroundDoor(dir, capPort);
		await waitUntilAsync(async () => (await runDoor(dir, capPort, ["--check"])).status === 0, "cap door listens");
		const sockets: Socket[] = [];
		let capClosed = 0;
		for (let i = 0; i < 40; i += 1) {
			const socket = connect({ host: "127.0.0.1", port: capPort });
			socket.on("close", () => {
				capClosed += 1;
			});
			socket.on("error", () => {});
			sockets.push(socket);
		}
		await waitUntil(
			() =>
				sockets.filter((socket) => !socket.destroyed && socket.readyState === "open").length === 32 &&
				capClosed >= 8,
			"extra unauthenticated connections are closed",
		);
		const stillOpen = sockets.filter((socket) => !socket.destroyed && socket.readyState === "open").length;
		assert.equal(stillOpen, 32);
		for (const socket of sockets) socket.destroy();
		await waitUntilAsync(
			async () => (await tcpRequest(capPort, `${values[17]} check\n`)).toString() === "door 2\n",
			"the cap frees after the pending connections close",
		);
	} finally {
		child?.kill("SIGKILL");
		capChild?.kill("SIGKILL");
		await sleep(50);
		rmSync(dir, { recursive: true, force: true });
	}
});

test("prepare writes files with umask 077, uploads the helper once, and shares work per box", async () => {
	const fake = await fakeHub();
	fake.execEnv.HATCHWAY_DOOR_BIND = "127.0.0.1";
	try {
		const hub = hubClient({ config: fake.config });
		const door = doorOf({ hub, daemons: piEnvDaemons(), script: doorScript, port: await freePort() });
		const box = await hub.create({ name: "prep", key: "k-prep", provider: "hatchway" }, ctx);
		const home = fake.home(box.id);
		assert.ok(home !== undefined);
		const execsBefore = fake.counts.execs;
		await door.prepare(box.id, ctx);
		assert.equal(fake.counts.execs, execsBefore + 1);
		const dir = join(home, ".hatchway-door");
		assert.equal(statSync(dir).mode & 0o777, 0o700);
		assert.equal(statSync(join(dir, "door.py")).mode & 0o777, 0o600);
		assert.equal(statSync(join(dir, "secrets")).mode & 0o777, 0o700);
		const secrets = readdirSync(join(dir, "secrets"));
		assert.equal(secrets.length, 1);
		const secretPath = join(dir, "secrets", secrets[0] ?? "");
		assert.equal(statSync(secretPath).mode & 0o777, 0o600);
		assert.match(readFileSync(secretPath, "utf8").trim(), /^[0-9a-f]{64}$/);
		const helperDirs = readdirSync(join(dir, "helpers"));
		assert.equal(helperDirs.length, 1);
		const daemonPath = piEnvDaemons().for({
			platform: process.platform === "darwin" ? "darwin" : "linux",
			arch: process.arch === "arm64" ? "arm64" : "x64",
		});
		assert.ok(daemonPath !== undefined);
		const expectedHash = createHash("sha256").update(readFileSync(daemonPath)).digest("hex");
		assert.equal(helperDirs[0], expectedHash);
		const helperPath = join(dir, "helpers", helperDirs[0] ?? "", "pi-env");
		assert.equal(statSync(helperPath).mode & 0o777, 0o700);
		assert.ok(readFileSync(helperPath).equals(readFileSync(daemonPath)));
		const tunnelsAfterFirst = fake.counts.tunnelsOpened;
		assert.ok(tunnelsAfterFirst >= 1);

		await Promise.all([door.prepare(box.id, ctx), door.prepare(box.id, ctx)]);
		assert.equal(fake.counts.execs, execsBefore + 2);
		assert.equal(fake.counts.tunnelsOpened, tunnelsAfterFirst);
	} finally {
		await fake.close();
	}
});

test("a door that was stopped is prepared again and the connection retried once", async () => {
	const fake = await fakeHub();
	fake.execEnv.HATCHWAY_DOOR_BIND = "127.0.0.1";
	const connections: Connection[] = [];
	try {
		const hub = hubClient({ config: fake.config });
		const door = doorOf({ hub, daemons: piEnvDaemons(), script: doorScript, port: await freePort() });
		const box = await hub.create({ name: "retry", key: "k-retry", provider: "hatchway" }, ctx);
		const home = fake.home(box.id);
		assert.ok(home !== undefined);
		const openConnection = (): Connection => {
			const connection = new Connection({
				transport: (token, events, signal) => door.open(box.id, token, events, withAbortSignal(signal, ctx)),
			});
			connections.push(connection);
			return connection;
		};
		const first = openConnection();
		const info = await first.info();
		assert.equal(info.protocol, 1);
		await first.close();
		const pid = readPid(join(home, ".hatchway-door"));
		assert.ok(pid !== undefined);
		killPid(pid);
		await waitUntil(() => !alive(pid), "the door is stopped");
		const execsBefore = fake.counts.execs;
		const tunnelsBefore = fake.counts.tunnelsOpened;
		const second = openConnection();
		const secondInfo = await second.info();
		assert.equal(secondInfo.protocol, 1);
		assert.equal(fake.counts.execs, execsBefore + 1);
		assert.equal(fake.counts.tunnelsOpened, tunnelsBefore + 1);
		await second.close();
	} finally {
		for (const connection of connections) await connection.close().catch(() => {});
		await fake.close();
	}
});

test("an instantly closed tunnel prepares once more and retries once", async () => {
	const fake = await fakeHub();
	fake.execEnv.HATCHWAY_DOOR_BIND = "127.0.0.1";
	const connections: Connection[] = [];
	try {
		const hub = hubClient({ config: fake.config });
		const door = doorOf({ hub, daemons: piEnvDaemons(), script: doorScript, port: await freePort() });
		const box = await hub.create({ name: "instant", key: "k-instant", provider: "hatchway" }, ctx);
		const home = fake.home(box.id);
		assert.ok(home !== undefined);
		const openConnection = (): Connection => {
			const connection = new Connection({
				transport: (token, events, signal) => door.open(box.id, token, events, withAbortSignal(signal, ctx)),
			});
			connections.push(connection);
			return connection;
		};
		const first = openConnection();
		await first.info();
		await first.close();
		// Without any secret file the door closes the handshake at once.
		rmSync(join(home, ".hatchway-door", "secrets"), { recursive: true, force: true });
		const execsBefore = fake.counts.execs;
		const second = openConnection();
		const info = await second.info();
		assert.equal(info.protocol, 1);
		assert.equal(fake.counts.execs, execsBefore + 1);
		await second.close();
	} finally {
		for (const connection of connections) await connection.close().catch(() => {});
		await fake.close();
	}
});

test("prepare says plainly when python3 or the system is missing", async () => {
	const bin = mkdtempSync(join(tmpdir(), "hatchway-fakebin-"));
	const uname = join(bin, "uname");
	try {
		symlinkSync("/usr/bin/uname", uname);
		const fake = await fakeHub();
		try {
			const hub = hubClient({ config: fake.config });
			const door = doorOf({ hub, daemons: piEnvDaemons(), script: doorScript, port: await freePort() });
			const box = await hub.create({ name: "nopy", key: "k-nopy", provider: "hatchway" }, ctx);
			fake.execEnv.PATH = bin;
			await assert.rejects(door.prepare(box.id, ctx), /python3/);
		} finally {
			await fake.close();
		}
		const script = join(bin, "uname-plan9");
		writeFileSync(script, '#!/bin/sh\nif [ "$1" = "-s" ]; then echo Plan9; else echo mips; fi\n', { mode: 0o755 });
		const bin2 = mkdtempSync(join(tmpdir(), "hatchway-fakebin2-"));
		try {
			symlinkSync(script, join(bin2, "uname"));
			const fake = await fakeHub();
			try {
				const hub = hubClient({ config: fake.config });
				const door = doorOf({ hub, daemons: piEnvDaemons(), script: doorScript, port: await freePort() });
				const box = await hub.create({ name: "bad-os", key: "k-bad-os", provider: "hatchway" }, ctx);
				fake.execEnv.PATH = `${bin2}:${process.env.PATH ?? ""}`;
				await assert.rejects(door.prepare(box.id, ctx), (error: unknown) => {
					assert.ok(error instanceof Error);
					assert.match(error.message, /doesn't support/);
					assert.match(error.message, /Plan9/);
					return true;
				});
			} finally {
				await fake.close();
			}
		} finally {
			rmSync(bin2, { recursive: true, force: true });
		}
	} finally {
		rmSync(bin, { recursive: true, force: true });
	}
});

test("two boxes in one fake hub each get their own door on the default port", async () => {
	const fake = await fakeHub();
	fake.execEnv.HATCHWAY_DOOR_BIND = "127.0.0.1";
	const connections: Connection[] = [];
	try {
		const hub = hubClient({ config: fake.config });
		const door = doorOf({ hub, daemons: piEnvDaemons(), script: doorScript });
		const one = await hub.create({ name: "one", key: "k-one", provider: "hatchway" }, ctx);
		const two = await hub.create({ name: "two", key: "k-two", provider: "hatchway" }, ctx);
		for (const box of [one, two]) {
			const connection = new Connection({
				transport: (token, events, signal) => door.open(box.id, token, events, withAbortSignal(signal, ctx)),
			});
			connections.push(connection);
			const info = await connection.info();
			assert.equal(info.protocol, 1);
		}
		assert.notEqual(
			readFileSync(join(fake.home(one.id) ?? "", ".hatchway-door", "door.pid"), "utf8").trim(),
			readFileSync(join(fake.home(two.id) ?? "", ".hatchway-door", "door.pid"), "utf8").trim(),
		);
	} finally {
		for (const connection of connections) await connection.close().catch(() => {});
		await fake.close();
	}
});

test("a stopped box is woken and prepared before the stream, without waiting on a hanging tunnel", async () => {
	const fake = await fakeHub();
	fake.execEnv.HATCHWAY_DOOR_BIND = "127.0.0.1";
	const connections: Connection[] = [];
	try {
		const hub = hubClient({ config: fake.config });
		const door = doorOf({ hub, daemons: piEnvDaemons(), script: doorScript, port: await freePort() });
		const box = await hub.create({ name: "cold", key: "k-cold", provider: "hatchway" }, ctx);
		const home = fake.home(box.id);
		assert.ok(home !== undefined);
		const openConnection = (): Connection => {
			const connection = new Connection({
				transport: (token, events, signal) => door.open(box.id, token, events, withAbortSignal(signal, ctx)),
			});
			connections.push(connection);
			return connection;
		};
		const first = openConnection();
		await first.info();
		await first.close();
		const record = fake.boxes.get(box.id);
		assert.ok(record !== undefined);
		if (record !== undefined) record.state = "stopped";
		const pid = readPid(join(home, ".hatchway-door"));
		assert.ok(pid !== undefined);
		if (pid !== undefined) killPid(pid);
		if (pid !== undefined) await waitUntil(() => !alive(pid), "the door stopped with the box");
		const second = openConnection();
		const info = await second.info();
		assert.equal(info.protocol, 1);
		assert.equal(fake.counts.starts, 1);
		assert.equal(fake.counts.resumes, 0);
		assert.equal((await hub.get(box.id, ctx))?.facts.state, "running");
		await second.close();
	} finally {
		for (const connection of connections) await connection.close().catch(() => {});
		await fake.close();
	}
});

test("a napping box is left to the tunnel without a wake", async () => {
	const fake = await fakeHub();
	fake.execEnv.HATCHWAY_DOOR_BIND = "127.0.0.1";
	const connections: Connection[] = [];
	try {
		const hub = hubClient({ config: fake.config });
		const door = doorOf({ hub, daemons: piEnvDaemons(), script: doorScript, port: await freePort() });
		const box = await hub.create({ name: "nap", key: "k-nap", provider: "hatchway" }, ctx);
		const openConnection = (): Connection => {
			const connection = new Connection({
				transport: (token, events, signal) => door.open(box.id, token, events, withAbortSignal(signal, ctx)),
			});
			connections.push(connection);
			return connection;
		};
		const first = openConnection();
		await first.info();
		await first.close();
		const record = fake.boxes.get(box.id);
		assert.ok(record !== undefined);
		if (record !== undefined) record.state = "suspended";
		const second = openConnection();
		const info = await second.info();
		assert.equal(info.protocol, 1);
		assert.equal(fake.counts.resumes, 0);
		assert.equal(fake.counts.starts, 0);
		await second.close();
	} finally {
		for (const connection of connections) await connection.close().catch(() => {});
		await fake.close();
	}
});

test("a deleted box fails with the gone message and an offline hub with offline, without preparing or tunneling", async () => {
	const fake = await fakeHub();
	try {
		const hub = hubClient({ config: fake.config });
		const door = doorOf({ hub, daemons: piEnvDaemons(), script: doorScript, port: await freePort() });
		const gone = await hub.create({ name: "gone", key: "k-gone", provider: "hatchway" }, ctx);
		await hub.remove(gone.id, ctx);
		const execs = fake.counts.execs;
		const tunnels = fake.counts.tunnelsOpened;
		await assert.rejects(door.open(gone.id, "ab".repeat(16), noEvents(), ctx), (error: unknown) => {
			assert.ok(error instanceof HubError);
			assert.equal(error.kind, "not-found");
			assert.equal(error.message, "This session's sandbox was deleted at Hatchway.");
			return true;
		});
		assert.equal(fake.counts.execs, execs);
		assert.equal(fake.counts.tunnelsOpened, tunnels);
		const offlineBox = await hub.create({ name: "offline", key: "k-offline", provider: "hatchway" }, ctx);
		fake.faults.offline = true;
		await assert.rejects(door.open(offlineBox.id, "ab".repeat(16), noEvents(), ctx), (error: unknown) => {
			assert.ok(error instanceof HubError);
			assert.equal(error.kind, "offline");
			return true;
		});
		assert.equal(fake.counts.execs, execs);
		assert.equal(fake.counts.tunnelsOpened, tunnels);
	} finally {
		await fake.close();
	}
});

test("a passing failure of the check goes on as before", async () => {
	const fake = await fakeHub();
	fake.execEnv.HATCHWAY_DOOR_BIND = "127.0.0.1";
	const connections: Connection[] = [];
	try {
		const hub = hubClient({ config: fake.config });
		let failures = 1;
		const flaky: Hub = {
			...hub,
			async get(box, context) {
				if (failures > 0) {
					failures -= 1;
					throw new HubError("unreachable", "A passing blip.");
				}
				return hub.get(box, context);
			},
		};
		const door = doorOf({ hub: flaky, daemons: piEnvDaemons(), script: doorScript, port: await freePort() });
		const box = await hub.create({ name: "flaky", key: "k-flaky", provider: "hatchway" }, ctx);
		const connection = new Connection({
			transport: (token, events, signal) => door.open(box.id, token, events, withAbortSignal(signal, ctx)),
		});
		connections.push(connection);
		const info = await connection.info();
		assert.equal(info.protocol, 1);
		assert.equal(failures, 0);
		assert.equal(fake.counts.execs, 1);
	} finally {
		for (const connection of connections) await connection.close().catch(() => {});
		await fake.close();
	}
});

test("a shared prepare keeps running under its own context when one caller leaves", async () => {
	const fake = await fakeHub();
	fake.execEnv.HATCHWAY_DOOR_BIND = "127.0.0.1";
	const gate = makeGate();
	let execs = 0;
	let execContext: Context | undefined;
	try {
		const hub = hubClient({ config: fake.config });
		const box = await hub.create({ name: "shared-prep", key: "k-shared-prep", provider: "hatchway" }, ctx);
		const slow: Hub = {
			...hub,
			async exec(b, command, stdin, context) {
				execs += 1;
				execContext = context;
				await gate.promise;
				return hub.exec(b, command, stdin, context);
			},
		};
		const door = doorOf({ hub: slow, daemons: piEnvDaemons(), script: doorScript, port: await freePort() });
		const first = withCancel(ctx);
		const waiting = door.prepare(box.id, first.context);
		waiting.catch(() => {});
		await waitUntil(() => execs === 1, "the shared prepare started");
		assert.equal(execContext?.abortSignal?.aborted, false);
		first.cancel();
		await assert.rejects(waiting);
		assert.equal(execContext?.abortSignal?.aborted, false);
		const second = door.prepare(box.id, ctx);
		second.catch(() => {});
		gate.release();
		await second;
		assert.equal(execs, 1);
		assert.equal(fake.counts.execs, 1);
	} finally {
		gate.release();
		await fake.close();
	}
});

test("a shared wake keeps running under its own context when one caller leaves", async () => {
	const fake = await fakeHub();
	fake.execEnv.HATCHWAY_DOOR_BIND = "127.0.0.1";
	const gate = makeGate();
	let wakes = 0;
	let wakeContext: Context | undefined;
	let transport: Transport | undefined;
	try {
		const hub = hubClient({ config: fake.config });
		const box = await hub.create({ name: "shared-wake", key: "k-shared-wake", provider: "hatchway" }, ctx);
		const record = fake.boxes.get(box.id);
		assert.ok(record !== undefined);
		if (record !== undefined) record.state = "stopped";
		const slow: Hub = {
			...hub,
			async wake(b, context) {
				wakes += 1;
				wakeContext = context;
				await gate.promise;
				return hub.wake(b, context);
			},
		};
		const door = doorOf({ hub: slow, daemons: piEnvDaemons(), script: doorScript, port: await freePort() });
		const first = withCancel(ctx);
		const token = "cd".repeat(16);
		const waiting = door.open(box.id, token, noEvents(), first.context);
		waiting.catch(() => {});
		await waitUntil(() => wakes === 1, "the shared wake started");
		assert.equal(wakeContext?.abortSignal?.aborted, false);
		first.cancel();
		await assert.rejects(waiting);
		assert.equal(wakeContext?.abortSignal?.aborted, false);
		const second = door.open(box.id, token, noEvents(), ctx);
		second.catch(() => {});
		gate.release();
		transport = await second;
		assert.equal(wakes, 1);
		assert.equal(fake.counts.starts, 1);
		assert.equal(fake.counts.resumes, 0);
		await transport.close();
		transport = undefined;
	} finally {
		gate.release();
		if (transport !== undefined) {
			try {
				await transport.close();
			} catch {
				// Closing is best effort in cleanup.
			}
		}
		await fake.close();
	}
});

test("the whole path runs a real pi-env daemon: hello, exec, files, a kept terminal across a reconnect, and no leftover command", async () => {
	const fake: FakeHub = await fakeHub();
	fake.execEnv.HATCHWAY_DOOR_BIND = "127.0.0.1";
	const connections: Connection[] = [];
	const scope = `door-test-${Date.now()}`;
	let keptId: string | undefined;
	let liveConnection: Connection | undefined;
	let openConnection: (() => Connection) | undefined;
	try {
		const hub = hubClient({ config: fake.config });
		const door = doorOf({ hub, daemons: piEnvDaemons(), script: doorScript, port: await freePort() });
		const box = await hub.create({ name: "pi-env", key: "k-pi-env", provider: "hatchway" }, ctx);
		const home = fake.home(box.id);
		assert.ok(home !== undefined);
		openConnection = (): Connection => {
			const connection = new Connection({
				transport: (token, events, signal) => door.open(box.id, token, events, withAbortSignal(signal, ctx)),
			});
			connections.push(connection);
			liveConnection = connection;
			return connection;
		};

		const connection = openConnection();
		const info = await connection.info();
		assert.equal(info.protocol, 1);
		assert.equal(info.os, process.platform === "darwin" ? "macos" : "linux");
		const env = new RemoteExecutionEnv({ connection, id: "door-test", cwd: home });

		const output: string[] = [];
		const ran = await env.exec("echo hi; printf there", { onOutput: (text) => output.push(text) }, ctx);
		assert.equal(ran.ok, true);
		if (ran.ok) assert.equal(ran.value.exitCode, 0);
		assert.equal(output.join(""), "hi\nthere");

		const file = join(home, "note.txt");
		const wrote = await env.writeFile(file, "from pi-env", ctx);
		assert.equal(wrote.ok, true);
		const read = await env.readTextFile(file, ctx);
		assert.equal(read.ok, true);
		if (read.ok) assert.equal(read.value, "from pi-env");

		let terminalOutput = "";
		const terminal = await openTerminal(connection, {
			cwd: home,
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

		const command = `echo $$ > '${join(home, "sleeper.pid")}'; exec /bin/sleep 30`;
		const started = second.request("exec", { command, cwd: home }, {});
		started.catch(() => {});
		const sleeperFile = join(home, "sleeper.pid");
		await waitUntil(() => existsSync(sleeperFile), "the command started");
		const sleeper = Number(readFileSync(sleeperFile, "utf8").trim());
		assert.ok(Number.isInteger(sleeper) && sleeper > 0);
		assert.ok(alive(sleeper), "the command is still running");

		await closeTerminal(second, scope, keptId);
		keptId = undefined;
		await second.close();
		await waitUntil(() => !alive(sleeper), "the command stopped when the connection ended", 10_000);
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
