// Proves hub-client.ts against a real local HTTP and WebSocket hub: sign-in read at each use, create with its
// idempotency key (pending, dropped answer, replay), lifecycle calls and what wakes, exec, the tunnel's framing,
// half-close, abort and single end, and the error kinds people see. Pure node:test over the real fake hub.

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { BACKGROUND_CONTEXT, withCancel } from "@earendil-works/pi-roam/v1";
import { HubError, hubClient } from "../hub-client.ts";
import { type FakeHub, fakeHub } from "./fake-hub.ts";

const ctx = BACKGROUND_CONTEXT;

async function withHub(run: (fake: FakeHub) => Promise<void>): Promise<void> {
	const fake = await fakeHub();
	try {
		await run(fake);
	} finally {
		await fake.close();
	}
}

function withTempConfig(): {
	dir: string;
	path: string;
	write: (value: unknown) => void;
	remove: () => void;
	cleanup: () => void;
} {
	const dir = mkdtempSync(join(tmpdir(), "hatchway-hub-test-"));
	const path = join(dir, "hub.json");
	return {
		dir,
		path,
		write: (value) => writeFileSync(path, JSON.stringify(value)),
		remove: () => {
			try {
				unlinkSync(path);
			} catch {
				// Already gone.
			}
		},
		cleanup: () => rmSync(dir, { recursive: true, force: true }),
	};
}

function sleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitUntil(check: () => boolean, what: string, ms = 10_000): Promise<void> {
	const deadline = Date.now() + ms;
	while (Date.now() < deadline) {
		if (check()) return;
		await sleep(5);
	}
	assert.ok(check(), what);
}

async function freePort(): Promise<number> {
	const server = createServer();
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
	const port = (server.address() as AddressInfo).port;
	await new Promise<void>((resolve) => server.close(() => resolve()));
	return port;
}

test("account is null signed out, the login signed in, and reads the file each time", async () => {
	await withHub(async (fake) => {
		const config = withTempConfig();
		try {
			const hub = hubClient({ config: config.path });
			assert.equal(await hub.account(ctx), null);
			config.write({ url: fake.url, token: fake.token, hubs: { [fake.url]: fake.token } });
			assert.equal(await hub.account(ctx), "cody");
			config.write({ url: fake.url, token: "wrong-token", hubs: { [fake.url]: "wrong-token" } });
			assert.equal(await hub.account(ctx), null);
			config.write({ url: fake.url, token: fake.token });
			assert.equal(await hub.account(ctx), "cody");
			config.remove();
			assert.equal(await hub.account(ctx), null);
		} finally {
			config.cleanup();
		}
	});
});

test("the config folder follows XDG_CONFIG_HOME when no path is given", async () => {
	await withHub(async (fake) => {
		const dir = mkdtempSync(join(tmpdir(), "hatchway-xdg-"));
		const previous = process.env.XDG_CONFIG_HOME;
		try {
			mkdirSync(join(dir, "hatchway"), { recursive: true });
			writeFileSync(join(dir, "hatchway", "hub.json"), JSON.stringify({ url: fake.url, token: fake.token }));
			process.env.XDG_CONFIG_HOME = dir;
			assert.equal(await hubClient().account(ctx), "cody");
		} finally {
			if (previous === undefined) delete process.env.XDG_CONFIG_HOME;
			else process.env.XDG_CONFIG_HOME = previous;
			rmSync(dir, { recursive: true, force: true });
		}
	});
});

test("create sends the agreed size, waits out pending answers, and recovers a dropped answer with the same key", async () => {
	await withHub(async (fake) => {
		const hub = hubClient({ config: fake.config });
		fake.faults.createPending = 2;
		const box = await hub.create({ name: "work", key: "key-1", provider: "hatchway" }, ctx);
		assert.equal(box.name, "work");
		assert.equal(box.facts.state, "running");
		assert.equal(box.facts.vcpus, 2);
		assert.equal(box.facts.memMib, 4096);
		assert.equal(box.facts.online, true);
		assert.equal(fake.counts.creates, 1);
		assert.equal(fake.boxes.size, 1);

		fake.faults.createDrops = 1;
		const second = await hub.create({ name: "second", key: "key-2", provider: "hatchway" }, ctx);
		assert.equal(second.name, "second");
		assert.equal(fake.counts.creates, 2);
		const replay = await hub.create({ name: "second", key: "key-2", provider: "hatchway" }, ctx);
		assert.equal(replay.id, second.id);
		assert.equal(fake.counts.creates, 2);
	});
});

test("get never wakes a napping box, nap suspends, and wake resumes it", async () => {
	await withHub(async (fake) => {
		const hub = hubClient({ config: fake.config });
		const box = await hub.create({ name: "sleepy", key: "k-sleep", provider: "hatchway" }, ctx);
		await hub.nap(box.id, ctx);
		assert.equal(fake.counts.naps, 1);
		const napping = await hub.get(box.id, ctx);
		assert.equal(napping?.facts.state, "napping");
		assert.equal(fake.counts.resumes, 0);
		await hub.wake(box.id, ctx);
		assert.equal(fake.counts.resumes, 1);
		assert.equal(fake.counts.starts, 0);
		assert.equal((await hub.get(box.id, ctx))?.facts.state, "running");
		const record = fake.boxes.get(box.id);
		assert.ok(record !== undefined);
		if (record !== undefined) record.state = "stopped";
		await hub.wake(box.id, ctx);
		assert.equal(fake.counts.starts, 1);
		assert.equal((await hub.get(box.id, ctx))?.facts.state, "running");
		assert.equal(await hub.get("no-such-box", ctx), undefined);
	});
});

test("remove goes through the trash, falls back to a permanent delete, and forgets a gone box", async () => {
	await withHub(async (fake) => {
		const hub = hubClient({ config: fake.config });
		const box = await hub.create({ name: "trash", key: "k-trash", provider: "hatchway" }, ctx);
		fake.faults.trashUnsupported = true;
		await hub.remove(box.id, ctx);
		assert.equal(fake.boxes.size, 0);
		assert.equal(fake.counts.removes, 1);
		await hub.remove(box.id, ctx);
		assert.equal(fake.counts.removes, 1);
	});
});

test("exec runs in the box home with stdin and reports code and streams; it wakes a napping box", async () => {
	await withHub(async (fake) => {
		const hub = hubClient({ config: fake.config });
		const box = await hub.create({ name: "shell", key: "k-exec", provider: "hatchway" }, ctx);
		const home = fake.home(box.id);
		assert.ok(home !== undefined);
		const answer = await hub.exec(box.id, 'printf "%s|" "$HOME"; cat; echo oops >&2', Buffer.from("hello"), ctx);
		assert.equal(answer.code, 0);
		assert.equal(answer.stdout, `${home}|hello`);
		assert.equal(answer.stderr, "oops\n");
		const failed = await hub.exec(box.id, "exit 7", undefined, ctx);
		assert.equal(failed.code, 7);
		await hub.nap(box.id, ctx);
		await hub.exec(box.id, "true", undefined, ctx);
		assert.equal((await hub.get(box.id, ctx))?.facts.state, "running");
	});
});

test("errors carry the agreed kinds and plain messages, never the token", async () => {
	await withHub(async (fake) => {
		const config = withTempConfig();
		try {
			const signedOut = hubClient({ config: config.path });
			await assert.rejects(signedOut.get("b", ctx), (error: unknown) => {
				assert.ok(error instanceof HubError);
				assert.equal(error.kind, "signed-out");
				assert.ok(!error.message.includes(fake.token));
				return true;
			});
			config.write({ url: "http://example.com", token: "secret-token-value" });
			const refused = hubClient({ config: config.path });
			await assert.rejects(refused.get("b", ctx), (error: unknown) => {
				assert.ok(error instanceof HubError);
				assert.equal(error.kind, "refused");
				assert.ok(!error.message.includes("secret-token-value"));
				return true;
			});
			const hub = hubClient({ config: fake.config });
			await assert.rejects(hub.exec("missing", "true", undefined, ctx), (error: unknown) => {
				assert.ok(error instanceof HubError);
				assert.equal(error.kind, "not-found");
				return true;
			});
			const box = await hub.create({ name: "kinds", key: "k-kinds", provider: "hatchway" }, ctx);
			fake.faults.offline = true;
			await assert.rejects(hub.get(box.id, ctx), (error: unknown) => {
				assert.ok(error instanceof HubError);
				assert.equal(error.kind, "offline");
				return true;
			});
			await assert.rejects(hub.exec(box.id, "true", undefined, ctx), (error: unknown) => {
				assert.ok(error instanceof HubError);
				assert.equal(error.kind, "offline");
				return true;
			});
			fake.faults.offline = false;
			fake.faults.limit = 1;
			await assert.rejects(hub.get(box.id, ctx), (error: unknown) => {
				assert.ok(error instanceof HubError);
				assert.equal(error.kind, "limit");
				return true;
			});
			await assert.rejects(
				hub.create({ name: "other", key: "k-kinds", provider: "hatchway" }, ctx),
				(error: unknown) => {
					assert.ok(error instanceof HubError);
					assert.equal(error.kind, "refused");
					assert.ok(!error.message.includes(fake.token));
					return true;
				},
			);
			const dead = await freePort();
			const unreachable = hubClient({ config: join(config.dir, "dead.json") });
			writeFileSync(
				join(config.dir, "dead.json"),
				JSON.stringify({ url: `http://127.0.0.1:${dead}`, token: "another-secret" }),
			);
			await assert.rejects(unreachable.get("b", ctx), (error: unknown) => {
				assert.ok(error instanceof HubError);
				assert.equal(error.kind, "unreachable");
				assert.ok(!error.message.includes("another-secret"));
				return true;
			});
		} finally {
			config.cleanup();
		}
	});
});

test("the tunnel echoes bytes, splits big writes, half-closes to one end, and aborts with the context", async () => {
	await withHub(async (fake) => {
		const hub = hubClient({ config: fake.config });
		const box = await hub.create({ name: "tunnel", key: "k-tunnel", provider: "hatchway" }, ctx);
		const echo = createServer((socket) => {
			socket.on("data", (chunk) => socket.write(chunk));
			socket.on("end", () => socket.end());
			socket.on("error", () => {});
		});
		await new Promise<void>((resolve) => echo.listen(0, "127.0.0.1", () => resolve()));
		const port = (echo.address() as AddressInfo).port;
		try {
			const received: Buffer[] = [];
			let receivedBytes = 0;
			let ends = 0;
			let reason = "";
			let resolveEnd: () => void = () => {};
			const ended = new Promise<void>((resolve) => {
				resolveEnd = resolve;
			});
			const tunnel = await hub.tunnel(
				box.id,
				port,
				{
					data: (chunk) => {
						received.push(Buffer.from(chunk));
						receivedBytes += chunk.byteLength;
					},
					end: (why) => {
						ends += 1;
						reason = why;
						resolveEnd();
					},
				},
				ctx,
			);
			const big = Buffer.alloc(4 * 1024 * 1024 + 1234);
			for (let i = 0; i < big.length; i += 1) big[i] = i % 251;
			tunnel.write(big);
			tunnel.write(Buffer.from("tail"));
			await waitUntil(() => receivedBytes === big.length + 4, "all echoed bytes arrive");
			const echoed = Buffer.concat(received);
			assert.ok(echoed.subarray(0, big.length).equals(big));
			assert.equal(echoed.subarray(big.length).toString(), "tail");
			assert.equal(ends, 0);
			tunnel.close();
			await ended;
			assert.equal(ends, 1);
			assert.ok(reason.length > 0);
			await waitUntil(() => fake.tunnels() === 0, "the tunnel closed at the hub");
			tunnel.close();
			assert.equal(ends, 1);

			const cancelled = withCancel(ctx);
			const seen: string[] = [];
			let cancelEnds = 0;
			const cancelledTunnel = await hub.tunnel(
				box.id,
				port,
				{
					data: () => {},
					end: (why) => {
						cancelEnds += 1;
						seen.push(why);
					},
				},
				cancelled.context,
			);
			cancelled.cancel();
			await waitUntil(() => cancelEnds === 1, "the aborted tunnel ended once");
			assert.equal(cancelEnds, 1);
			assert.equal(seen[0], "The tunnel was stopped.");
			await waitUntil(() => fake.tunnels() === 0, "the aborted tunnel closed at the hub");
			cancelledTunnel.close();
			assert.equal(cancelEnds, 1);

			const closed = await freePort();
			await assert.rejects(
				hub.tunnel(box.id, closed, { data: () => {}, end: () => {} }, ctx),
				(error: unknown) => error instanceof HubError && error.kind === "unreachable",
			);
		} finally {
			await new Promise<void>((resolve) => echo.close(() => resolve()));
		}
	});
});

test("create sends provider only for railway, waits out pending, and turns Railway refusals into plain words", async () => {
	await withHub(async (fake) => {
		const hub = hubClient({ config: fake.config });
		const plain = await hub.create({ name: "plain", key: "k-plain", provider: "hatchway" }, ctx);
		assert.equal(fake.createBodies.at(-1)?.provider, undefined);
		assert.equal(fake.boxes.get(plain.id)?.provider, "hatchway");

		const message = "Railway isn't connected at Hatchway. Connect it in Hatchway's settings.";
		fake.railway.connected = false;
		await assert.rejects(hub.create({ name: "rw-1", key: "k-rw-1", provider: "railway" }, ctx), (error: unknown) => {
			assert.ok(error instanceof HubError);
			assert.equal(error.kind, "refused");
			assert.equal(error.message, message);
			return true;
		});
		fake.railway.connected = true;
		fake.railway.status = "expired";
		await assert.rejects(hub.create({ name: "rw-2", key: "k-rw-2", provider: "railway" }, ctx), (error: unknown) => {
			assert.ok(error instanceof HubError);
			assert.equal(error.kind, "refused");
			assert.equal(error.message, message);
			return true;
		});
		fake.railway.configured = false;
		fake.railway.status = "ok";
		await assert.rejects(hub.create({ name: "rw-3", key: "k-rw-3", provider: "railway" }, ctx), (error: unknown) => {
			assert.ok(error instanceof HubError);
			assert.equal(error.kind, "refused");
			assert.equal(error.message, message);
			return true;
		});
		assert.equal(fake.counts.creates, 1);

		fake.railway.configured = true;
		fake.faults.createPending = 1;
		const made = await hub.create({ name: "rw-ok", key: "k-rw-ok", provider: "railway" }, ctx);
		assert.equal(fake.createBodies.at(-1)?.provider, "railway");
		assert.equal(fake.boxes.get(made.id)?.provider, "railway");
		assert.equal(made.name, "rw-ok");
		assert.equal(fake.counts.creates, 2);
	});
});

test("railway reads the link: name while ok, email otherwise, null when not connected", async () => {
	await withHub(async (fake) => {
		const hub = hubClient({ config: fake.config });
		fake.railway.connected = false;
		assert.equal(await hub.railway(ctx), null);
		fake.railway.connected = true;
		fake.railway.status = "ok";
		fake.railway.name = "Cody";
		fake.railway.email = "cody@example.com";
		assert.equal(await hub.railway(ctx), "Cody");
		fake.railway.name = "";
		assert.equal(await hub.railway(ctx), "cody@example.com");
		fake.railway.name = "Cody";
		fake.railway.status = "expired";
		assert.equal(await hub.railway(ctx), "cody@example.com");
		fake.railway.status = "ok";
		const config = withTempConfig();
		try {
			const signedOut = hubClient({ config: config.path });
			assert.equal(await signedOut.railway(ctx), null);
		} finally {
			config.cleanup();
		}
	});
});

test("machines lists the account's computers, online for ready or working, leaving sandbox rows out", async () => {
	await withHub(async (fake) => {
		const hub = hubClient({ config: fake.config });
		const ready = fake.addMachine({ id: "m-ready", name: "studio", platform: "macos", version: "2.1.0" });
		const working = fake.addMachine({ id: "m-working", name: "lab", status: "working" });
		const asleep = fake.addMachine({ id: "m-asleep", name: "attic", status: "offline" });
		fake.addMachine({ id: "m-sandbox", name: "sandbox-1", kind: "sandbox", boxId: "bx-9", status: "ready" });
		const listed = await hub.machines(ctx);
		assert.deepEqual(
			listed.map((machine) => machine.id),
			[ready.id, working.id, asleep.id],
		);
		assert.equal(listed[0]?.name, "studio");
		assert.equal(listed[0]?.platform, "macos");
		assert.equal(listed[0]?.version, "2.1.0");
		assert.equal(listed[0]?.online, true);
		assert.equal(listed[1]?.online, true);
		assert.equal(listed[2]?.online, false);
	});
});

test("machineExec runs a real shell command with its own home, respects timeouts, and reports offline plainly", async () => {
	await withHub(async (fake) => {
		const hub = hubClient({ config: fake.config });
		const machine = fake.addMachine({ id: "m-exec", name: "work" });
		const answer = await hub.machineExec(
			machine.id,
			'printf "%s|" "$HOME"; cat; echo oops >&2',
			Buffer.from("hello"),
			5_000,
			ctx,
		);
		assert.equal(answer.code, 0);
		assert.equal(answer.stdout, `${machine.home}|hello`);
		assert.equal(answer.stderr, "oops\n");
		const failed = await hub.machineExec(machine.id, "exit 7", undefined, 5_000, ctx);
		assert.equal(failed.code, 7);
		const started = Date.now();
		const killed = await hub.machineExec(machine.id, "sleep 5", undefined, 200, ctx);
		assert.equal(killed.code, null);
		assert.ok(Date.now() - started < 3_000, "a timed out command ends promptly");

		fake.faults.machineOffline = true;
		await assert.rejects(hub.machineExec(machine.id, "true", undefined, 5_000, ctx), (error: unknown) => {
			assert.ok(error instanceof HubError);
			assert.equal(error.kind, "offline");
			assert.ok(!error.message.includes(fake.token));
			return true;
		});
		fake.faults.machineOffline = false;
		machine.status = "offline";
		await assert.rejects(hub.machineExec(machine.id, "true", undefined, 5_000, ctx), (error: unknown) => {
			assert.ok(error instanceof HubError);
			assert.equal(error.kind, "offline");
			return true;
		});
		machine.status = "ready";
		await assert.rejects(hub.machineExec("no-such-machine", "true", undefined, 5_000, ctx), (error: unknown) => {
			assert.ok(error instanceof HubError);
			assert.equal(error.kind, "not-found");
			return true;
		});
	});
});
