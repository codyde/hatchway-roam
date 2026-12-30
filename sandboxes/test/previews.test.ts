// The preview carrier on a fake hub: a private preview carried through the hub's tunnel over real loopback apps
// (HTTP, streaming, WebSocket, nothing listening, a waking sandbox, 100 parallel requests sharing the tunnels, a slow
// and a vanished client), the Host check, public links as hub exposures (a derived name, a taken name, a person's yes
// to an agent's ask, archive and restore, removal) and the ports the hub never exposes.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import http, { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, it } from "node:test";
import { BACKGROUND_CONTEXT as context, Request, type SessionId } from "@earendil-works/pi-roam/v1";
import { Http } from "@earendil-works/pi-roam/v1/server";
import { ForwardCarriers } from "@earendil-works/pi-roam/v1/server/ports";
import { Sandbox } from "../contract.ts";
import { ForwardStore } from "../forward-store.ts";
import { SandboxService } from "../own.ts";
import { MakePublicRequest } from "../public-request.ts";
import {
	archiveSession,
	eventually,
	type Running,
	removeSession,
	sandboxRow,
	sessionOnNewSandbox,
	startServer,
} from "./support.ts";

/** Session `session`'s sandbox ensured (made at the hub), answering its Sandbox thing. */
async function ensure(session: SessionId): Promise<{ sandbox: string; folder: string }> {
	return running.server.host.root(async (ctx) => {
		const service = await ctx.get(SandboxService, {});
		return service.ensure({ session, provider: "hatchway" }, ctx);
	}, context);
}

let running: Running;
beforeEach(async () => {
	running = await startServer();
});
afterEach(async () => {
	await running?.close();
});

type App = { readonly port: number; close(): Promise<void> };

/** A real local app: like a dev server inside a sandbox, but on this machine (the fake hub dials localhost). */
async function startApp(
	handler: (req: IncomingMessage, res: ServerResponse, body: Buffer) => unknown,
	upgrade?: (req: IncomingMessage, socket: import("node:stream").Duplex, head: Buffer) => unknown,
	port = 0,
): Promise<App> {
	const server: Server = createServer((req, res) => {
		const chunks: Buffer[] = [];
		req.on("data", (chunk: Buffer) => chunks.push(chunk));
		req.on("end", () => {
			void Promise.resolve()
				.then(() => handler(req, res, Buffer.concat(chunks)))
				.catch(() => res.destroy());
		});
	});
	if (upgrade !== undefined) server.on("upgrade", upgrade);
	await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", () => resolve()));
	const actual = (server.address() as AddressInfo).port;
	return {
		port: actual,
		close: async () => {
			server.closeAllConnections();
			await new Promise<void>((resolve) => server.close(() => resolve()));
		},
	};
}

/** A port with nothing listening on it now. */
async function freePort(): Promise<number> {
	const server = createServer();
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
	const port = (server.address() as AddressInfo).port;
	await new Promise<void>((resolve) => server.close(() => resolve()));
	return port;
}

/** The Sandbox kind's forward carrier from the plugin's server registry. */
async function carrier() {
	const registry = await running.server.host.registry(ForwardCarriers, context);
	const found = registry.value.get(Sandbox.name);
	assert.ok(found !== undefined, "the Sandbox kind's forward carrier is contributed");
	return found.value;
}

/** A session with a real sandbox at the fake hub: its id, Sandbox thing and box. */
async function sessionWithSandbox(name?: string) {
	const { session, owner } = await sessionOnNewSandbox(running.server, name === undefined ? {} : { name });
	const made = await ensure(session);
	const row = await sandboxRow(running.server, session);
	assert.ok(row !== null);
	return { session, thing: made.sandbox, box: row.box, owner };
}

/** Opens a forward through the carrier as a session's agent. */
async function openForward(
	thing: string,
	port: number,
	options: { session: SessionId; name?: string; public?: boolean },
) {
	const forward = await (await carrier()).open(
		thing as never,
		{
			port,
			...(options.name === undefined ? {} : { name: options.name }),
			...(options.public === undefined ? {} : { public: options.public }),
			opened: { kind: "agent", session: options.session, conversation: "1" as never },
		},
		context,
	);
	return forward;
}

/** The stored row of port `port` on Sandbox thing `thing`. */
async function rowOf(thing: string, port: number) {
	return running.server.host.root(async (ctx) => {
		const store = await ctx.get(ForwardStore, {});
		return store.get({ machine: thing, forward: `p${port}` }, ctx);
	}, context);
}

/** The local port of a forward's private address. */
function portOf(url: string | null): number {
	assert.ok(url !== null, "the forward has a private address");
	const match = /^http:\/\/127\.0\.0\.1:(\d+)\/$/.exec(url);
	assert.ok(match !== null, `a loopback address, got ${url}`);
	return Number(match[1]);
}

/** A plain HTTP request to the proxy at `port` with headers `headers`. */
function ask(
	port: number,
	path: string,
	options: {
		method?: string;
		headers?: Record<string, string>;
		body?: Buffer | string;
	} = {},
): Promise<{ status: number; headers: Record<string, string>; body: Buffer }> {
	return new Promise((resolve, reject) => {
		const req = connectTo(port, path, options, (res) => {
			const chunks: Buffer[] = [];
			res.on("data", (chunk: Buffer) => chunks.push(chunk));
			res.on("end", () =>
				resolve({
					status: res.statusCode ?? 0,
					headers: res.headers as Record<string, string>,
					body: Buffer.concat(chunks),
				}),
			);
			res.on("error", reject);
		});
		req.on("error", reject);
		if (options.body !== undefined) req.write(options.body);
		req.end();
	});
}

function connectTo(
	port: number,
	path: string,
	options: { method?: string; headers?: Record<string, string> },
	onResponse: (res: IncomingMessage) => void,
): import("node:http").ClientRequest {
	return http.request(
		{ host: "127.0.0.1", port, path, method: options.method ?? "GET", headers: options.headers },
		onResponse,
	);
}

/** A WebSocket echo server: answers the handshake, then echoes text and binary frames. */
function wsUpgrade(req: IncomingMessage, socket: import("node:stream").Duplex, _head: Buffer): void {
	const key = req.headers["sec-websocket-key"];
	if (typeof key !== "string") {
		socket.destroy();
		return;
	}
	const accept = createHash("sha1").update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");
	socket.write(
		`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
	);
	let buf = Buffer.alloc(0);
	const frame = (opcode: number, payload: Buffer): Buffer => {
		const head =
			payload.length < 126
				? Buffer.from([0x80 | opcode, payload.length])
				: Buffer.from([0x80 | opcode, 126, payload.length >> 8, payload.length & 0xff]);
		return Buffer.concat([head, payload]);
	};
	socket.on("data", (chunk: Buffer) => {
		buf = Buffer.concat([buf, chunk]);
		while (buf.length >= 2) {
			const opcode = buf[0]! & 0x0f;
			const masked = (buf[1]! & 0x80) !== 0;
			let length = buf[1]! & 0x7f;
			let offset = 2;
			if (length === 126) {
				if (buf.length < 4) return;
				length = buf.readUInt16BE(2);
				offset = 4;
			}
			const maskAt = masked ? offset : -1;
			const dataAt = offset + (masked ? 4 : 0);
			if (buf.length < dataAt + length) return;
			const payload = Buffer.from(buf.subarray(dataAt, dataAt + length));
			if (masked) {
				const mask = buf.subarray(maskAt, maskAt + 4);
				for (let i = 0; i < payload.length; i += 1) payload[i] = payload[i]! ^ mask[i % 4]!;
			}
			buf = buf.subarray(dataAt + length);
			if (opcode === 0x8) {
				socket.end(frame(0x8, Buffer.alloc(0)));
				return;
			}
			if (opcode === 0x1 || opcode === 0x2) socket.write(frame(opcode, payload));
		}
	});
	socket.on("error", () => {});
}

it("opens a private preview, carries HTTP both ways (the app's own cookies only, no Pi headers), lists and closes it", async () => {
	const { session, thing } = await sessionWithSandbox();
	const app = await startApp((req, res, body) => {
		if (req.url === "/stream") {
			res.writeHead(200, { "content-type": "text/plain", "transfer-encoding": "chunked" });
			res.write("one;");
			setTimeout(() => {
				res.write("two;");
				res.end("three");
			}, 30);
			return;
		}
		res.writeHead(200, {
			"content-type": "application/json",
			"set-cookie": "sid=from-app; Path=/; Secure; HttpOnly; Domain=localhost",
			"x-frame-options": "DENY",
		});
		res.end(
			JSON.stringify({
				method: req.method,
				url: req.url,
				host: req.headers.host,
				cookie: req.headers.cookie ?? null,
				origin: req.headers.origin ?? null,
				forwarded: req.headers["x-forwarded-for"] ?? null,
				xffHost: req.headers["x-forwarded-host"] ?? null,
				realIp: req.headers["x-real-ip"] ?? null,
				body: body.toString("utf8"),
			}),
		);
	});
	try {
		const before = running.fake.tunnels();
		const forward = await openForward(thing, app.port, { session, name: "Shop" });
		assert.equal(forward.forward, `p${app.port}`);
		assert.equal(forward.port, app.port);
		assert.equal(forward.name, "Shop");
		assert.equal(forward.public, false);
		assert.equal(forward.publicUrl, null);
		assert.equal(forward.opened?.kind, "agent");
		const proxyPort = portOf(forward.url);

		const got = await ask(proxyPort, "/hello?x=1", {
			headers: { cookie: "pi_session=secret", "x-forwarded-for": "9.9.9.9", "x-real-ip": "9.9.9.9" },
		});
		assert.equal(got.status, 200);
		const kept = String(got.headers["set-cookie"]);
		assert.match(
			kept,
			/^hwp-[0-9a-f]{12}-sid=from-app; Path=\/; HttpOnly$/,
			"the app's cookie, under a name of its own",
		);
		assert.equal(got.headers["x-frame-options"], undefined, "the person's own app shows beside the conversation");
		const echoed = JSON.parse(got.body.toString("utf8"));
		assert.equal(echoed.method, "GET");
		assert.equal(echoed.url, "/hello?x=1");
		assert.equal(echoed.host, `127.0.0.1:${app.port}`, "the app sees its own loopback address");
		assert.equal(echoed.cookie, null, "no cookie reaches the app");
		assert.equal(echoed.forwarded, null, "no forwarded headers are added or passed");
		assert.equal(echoed.xffHost, null);
		assert.equal(echoed.realIp, null);

		const posted = await ask(proxyPort, "/post", {
			method: "POST",
			headers: { cookie: "pi_session=secret", origin: "https://evil.example" },
			body: "a=1&b=2",
		});
		const echoedPost = JSON.parse(posted.body.toString("utf8"));
		assert.equal(echoedPost.body, "a=1&b=2");
		assert.equal(echoedPost.cookie, null, "a cross-site post carries no Pi cookie to the app");
		assert.equal(echoedPost.origin, "https://evil.example", "another site's origin stays its own");
		const own = await ask(proxyPort, "/post", {
			method: "POST",
			headers: {
				cookie: `pi_session=secret; ${kept.split(";")[0]}; hwp-000000000000-other=x`,
				origin: `http://127.0.0.1:${proxyPort}`,
			},
			body: "",
		});
		const echoedOwn = JSON.parse(own.body.toString("utf8"));
		assert.equal(echoedOwn.cookie, "sid=from-app", "its own cookie comes back, and nobody else's");
		assert.equal(echoedOwn.origin, `http://127.0.0.1:${app.port}`, "its own page is same-origin to the app");
		const chunked = await ask(proxyPort, "/chunked", {
			method: "POST",
			headers: { "transfer-encoding": "chunked" },
			body: "",
		});
		assert.equal(JSON.parse(chunked.body.toString("utf8")).body, "");

		const streamed = await ask(proxyPort, "/stream");
		assert.equal(streamed.body.toString("utf8"), "one;two;three");

		const listed = await (await carrier()).read(thing as never, context);
		assert.equal(listed.status.kind, "ready");
		assert.equal(listed.forwards.length, 1);
		assert.equal(listed.forwards[0]?.url, forward.url);
		// The Pi page's CSP allows framing only this proxy's address.
		const router = (await running.server.host.registry(Http, context)).value;
		const frameSources = router.csp.get("frame-src") ?? [];
		assert.ok(
			frameSources.includes(`http://127.0.0.1:${proxyPort}`),
			`frame-src has the proxy: ${frameSources.join(",")}`,
		);
		assert.ok(!frameSources.some((source) => source.includes("hatchway.run")));

		await (await carrier()).close(thing as never, `p${app.port}` as never, context);
		const after = (await running.server.host.registry(Http, context)).value;
		assert.equal(after.csp.get("frame-src")?.includes(`http://127.0.0.1:${proxyPort}`) ?? false, false);
		assert.equal((await (await carrier()).read(thing as never, context)).forwards.length, 0);
		await assert.rejects(ask(proxyPort, "/"));
		await eventually(() => running.fake.tunnels() === before);
	} finally {
		await app.close();
	}
});

it("refuses a request whose Host is not the proxy's own address", async () => {
	const { session, thing } = await sessionWithSandbox();
	const app = await startApp((_req, res) => res.end("ok"));
	try {
		const forward = await openForward(thing, app.port, { session });
		const proxyPort = portOf(forward.url);
		const refused = await ask(proxyPort, "/", { headers: { host: `evil.example:${proxyPort}` } });
		assert.equal(refused.status, 403);
		assert.equal(refused.body.toString("utf8"), "Wrong address for this preview.");
		const wrongPort = await ask(proxyPort, "/", { headers: { host: "127.0.0.1:1" } });
		assert.equal(wrongPort.status, 403);
		const right = await ask(proxyPort, "/");
		assert.equal(right.status, 200);
	} finally {
		await app.close();
	}
});

it("says plainly when nothing is listening, tries again, and wakes a napping sandbox", async () => {
	const { session, thing, box } = await sessionWithSandbox();
	const port = await freePort();
	let app: App | undefined;
	try {
		const forward = await openForward(thing, port, { session });
		const proxyPort = portOf(forward.url);
		const nothing = await ask(proxyPort, "/");
		assert.equal(nothing.status, 502);
		const html = nothing.body.toString("utf8");
		assert.match(html, new RegExp(`Nothing is listening on port ${port} yet`));
		assert.match(html, /http-equiv="refresh"/);
		assert.ok(!html.includes(running.fake.token), "no hub token in a plain page");

		// The app starts listening: the next request reaches it.
		app = await startApp((_req, res) => res.end("up now"), undefined, port);
		const up = await ask(proxyPort, "/");
		assert.equal(up.status, 200);
		assert.equal(up.body.toString("utf8"), "up now");

		// A new forward after the sandbox naps: the next request wakes it through the hub's tunnel.
		await (await carrier()).close(thing as never, `p${port}` as never, context);
		const again = await openForward(thing, port, { session });
		const engine = running.fake.boxes.get(box);
		assert.ok(engine !== undefined);
		engine.state = "suspended";
		const woke = await ask(portOf(again.url), "/");
		assert.equal(woke.status, 200);
		assert.equal(woke.body.toString("utf8"), "up now");
		assert.equal(engine.state, "running", "the tunnel woke the napping sandbox");
	} finally {
		await app?.close();
	}
});

it("carries 100 parallel requests within the hub's 16 tunnels, reusing connections", async () => {
	const { session, thing } = await sessionWithSandbox();
	const app = await startApp((req, res) => {
		res.end(`ok ${req.url}`);
	});
	try {
		const before = running.fake.tunnels();
		const openedBefore = running.fake.counts.tunnelsOpened;
		const forward = await openForward(thing, app.port, { session });
		const proxyPort = portOf(forward.url);
		let most = 0;
		const watch = setInterval(() => {
			most = Math.max(most, running.fake.tunnels());
		}, 5);
		const answers = await Promise.all(Array.from({ length: 100 }, (_each, at) => ask(proxyPort, `/one/${at}`)));
		clearInterval(watch);
		for (const [at, answer] of answers.entries()) {
			assert.equal(answer.status, 200);
			assert.equal(answer.body.toString("utf8"), `ok /one/${at}`);
		}
		assert.ok(most <= 16, `at most the hub's 16 tunnels at once, saw ${most}`);
		assert.ok(
			running.fake.counts.tunnelsOpened - openedBefore <= 16,
			`reused tunnels: ${running.fake.counts.tunnelsOpened - openedBefore} opened`,
		);
		await (await carrier()).close(thing as never, `p${app.port}` as never, context);
		await eventually(() => running.fake.tunnels() === before);
	} finally {
		await app.close();
	}
});

it("a vanished client and a slow client don't block other requests", async () => {
	const { session, thing } = await sessionWithSandbox();
	const app = await startApp((req, res) => {
		if (req.url === "/slow") {
			res.writeHead(200, { "content-type": "text/plain" });
			let n = 0;
			const timer = setInterval(() => {
				n += 1;
				res.write(`part-${n};`);
				if (n === 8) {
					clearInterval(timer);
					res.end("done");
				}
			}, 25);
			res.on("close", () => clearInterval(timer));
			return;
		}
		res.end("fast");
	});
	try {
		const forward = await openForward(thing, app.port, { session });
		const proxyPort = portOf(forward.url);
		// A vanished client: starts a slow response, then destroys its socket after the first bytes.
		await new Promise<void>((resolve) => {
			const req = connectTo(proxyPort, "/slow", {}, (res) => {
				res.once("data", () => {
					req.destroy();
					resolve();
				});
			});
			req.on("error", () => resolve());
			req.end();
		});
		// A slow client: pauses its response stream while another request runs.
		const slow = await new Promise<{ res: IncomingMessage; req: import("node:http").ClientRequest }>((resolve) => {
			const req = connectTo(proxyPort, "/slow", {}, (res) => resolve({ res, req }));
			req.end();
		});
		slow.res.pause();
		await new Promise((resolve) => setTimeout(resolve, 150));
		const fast = await ask(proxyPort, "/fast");
		assert.equal(fast.status, 200);
		assert.equal(fast.body.toString("utf8"), "fast");
		const chunks: Buffer[] = [];
		slow.res.on("data", (chunk: Buffer) => chunks.push(chunk));
		slow.res.resume();
		await new Promise<void>((resolve, reject) => {
			slow.res.on("end", () => resolve());
			slow.res.on("error", reject);
		});
		assert.equal(
			Buffer.concat(chunks).toString("utf8"),
			"part-1;part-2;part-3;part-4;part-5;part-6;part-7;part-8;done",
		);
		const after = await ask(proxyPort, "/fast");
		assert.equal(after.status, 200);
	} finally {
		await app.close();
	}
});

it("streams a WebSocket both ways through the tunnel", async () => {
	const { session, thing } = await sessionWithSandbox();
	const app = await startApp((_req, res) => res.end("http"), wsUpgrade);
	try {
		const forward = await openForward(thing, app.port, { session });
		const proxyPort = portOf(forward.url);
		const echoed = await new Promise<{ text: string; binary: string }>((resolve, reject) => {
			const ws = new WebSocket(`ws://127.0.0.1:${proxyPort}/socket`);
			ws.binaryType = "arraybuffer";
			const timer = setTimeout(() => reject(new Error("the WebSocket didn't answer")), 5000);
			ws.addEventListener("open", () => ws.send("hello"));
			let text = "";
			ws.addEventListener("message", (event) => {
				if (typeof event.data === "string") {
					text = event.data;
					ws.send(new Uint8Array([1, 2, 3]));
					return;
				}
				const binary = Buffer.from(event.data as ArrayBuffer).toString("hex");
				clearTimeout(timer);
				ws.close();
				resolve({ text, binary });
			});
			ws.addEventListener("error", () => {
				clearTimeout(timer);
				reject(new Error("the WebSocket failed"));
			});
		});
		assert.equal(echoed.text, "hello");
		assert.equal(echoed.binary, "010203");
	} finally {
		await app.close();
	}
});

it("make public derives a name from the session, handles a taken name, and make private deletes it", async () => {
	const first = await sessionWithSandbox();
	const second = await sessionWithSandbox();
	const app = await startApp((_req, res) => res.end("ok"));
	try {
		const one = await openForward(first.thing, app.port, { session: first.session });
		const madePublic = await (await carrier()).setPublic(
			first.thing as never,
			{ forward: `p${app.port}` as never, public: true },
			context,
		);
		assert.equal(madePublic.public, true);
		assert.match(madePublic.publicUrl ?? "", /^https:\/\/sandbox-session-\d+-[0-9a-f]{8}\.[a-z]+\.run\/$/);
		assert.equal(running.fake.exposures.size, 1);
		const exposure = [...running.fake.exposures.values()][0]!;
		assert.equal(exposure.port, app.port);
		assert.equal(exposure.visibility, "public");
		assert.equal(madePublic.publicUrl, `https://${exposure.hostname}/`);
		assert.equal(one.public, false);

		// The name of a second session's link is taken: the carrier draws another.
		running.fake.names.refuse = 1;
		const two = await openForward(second.thing, app.port, { session: second.session });
		const alsoPublic = await (await carrier()).setPublic(
			second.thing as never,
			{ forward: `p${app.port}` as never, public: true },
			context,
		);
		assert.equal(alsoPublic.public, true);
		const secondExposure = [...running.fake.exposures.values()].find((each) => each.id !== exposure.id);
		assert.ok(secondExposure !== undefined);
		assert.notEqual(secondExposure.name, exposure.name);
		assert.match(secondExposure.name, /^sandbox-session-\d+-[0-9a-f]{8}$/);
		assert.equal(two.public, false);

		const hidden = await (await carrier()).setPublic(
			first.thing as never,
			{ forward: `p${app.port}` as never, public: false },
			context,
		);
		assert.equal(hidden.public, false);
		assert.equal(hidden.publicUrl, null);
		assert.equal(running.fake.exposures.has(exposure.id), false);
	} finally {
		await app.close();
	}
});

it("an agent's public ask opens privately, raises a request, and a person's yes makes it public; archive takes links down and restore keeps only private ones", async () => {
	const { session, thing, box, owner } = await sessionWithSandbox();
	const app = await startApp((_req, res) => res.end("app is up"));
	try {
		const forward = await openForward(thing, app.port, { session, public: true });
		assert.equal(forward.public, false, "an agent's ask opens private first");
		assert.equal(forward.publicUrl, null);
		assert.equal(running.fake.exposures.size, 0);
		const row = await rowOf(thing, app.port);
		assert.ok(row !== null && row.request !== "", "a request asks the session's people");
		const requestId = row.request as never;

		const client = await running.server.client(owner, context);
		const request = await client.get(Request, { request: requestId }, context);
		try {
			const view = await request.read!({}, context);
			assert.equal(view.type, MakePublicRequest.name);
			assert.match(
				view.description,
				new RegExp(`Make port ${app.port} public\\? Anyone with the link can open it\\.`),
			);
			await request.answer!({ answer: {} }, context);
		} finally {
			request.release();
		}
		await eventually(() => running.fake.exposures.size === 1);
		await eventually(async () => (await rowOf(thing, app.port))?.public === true);
		const listed = await (await carrier()).read(thing as never, context);
		const nowPublic = listed.forwards.find((each) => each.port === app.port);
		assert.equal(nowPublic?.public, true);
		assert.match(nowPublic?.publicUrl ?? "", /^https:\/\//);
		const exposure = [...running.fake.exposures.values()][0]!;

		// Archiving stops the proxy and takes the public link down.
		const proxyPort = portOf(nowPublic?.url ?? null);
		await archiveSession(running.server, session, true);
		await eventually(() => running.fake.exposures.size === 0);
		await eventually(async () => (await rowOf(thing, app.port))?.archived === true);
		await assert.rejects(ask(proxyPort, "/"));
		assert.equal(running.fake.exposures.has(exposure.id), false);

		// Restoring brings back the private preview only, never the public link.
		await archiveSession(running.server, session, false);
		await eventually(async () => (await rowOf(thing, app.port))?.archived === false);
		const restored = await (await carrier()).read(thing as never, context);
		const back = restored.forwards.find((each) => each.port === app.port);
		assert.ok(back !== undefined, "the restored session has its private preview back");
		assert.equal(back.public, false);
		assert.equal(back.publicUrl, null);
		assert.ok(back.url !== null);
		const answer = await ask(portOf(back.url), "/");
		assert.equal(answer.status, 200);
		assert.equal(answer.body.toString("utf8"), "app is up");

		// Public again, then the session is removed for good: the link goes too.
		await (await carrier()).setPublic(thing as never, { forward: `p${app.port}` as never, public: true }, context);
		assert.equal(running.fake.exposures.size, 1);
		await removeSession(running.server, session);
		await eventually(() => running.fake.exposures.size === 0);
		await eventually(async () => (await rowOf(thing, app.port)) === null);
		assert.ok(box !== undefined);
	} finally {
		await app.close();
	}
});

it("refuses the ports the hub never exposes publicly with its words", async () => {
	const { session, thing } = await sessionWithSandbox();
	await assert.rejects(openForward(thing, 22, { session, public: true }), (error: Error) => {
		assert.match(error.message, /port 22 \(SSH\) can't be exposed public/);
		return true;
	});
	// A private forward of 22 is fine; making it public is refused with the same words.
	const forward = await openForward(thing, 22, { session });
	assert.equal(forward.public, false);
	await assert.rejects(
		(await carrier()).setPublic(thing as never, { forward: "p22" as never, public: true }, context),
		(error: Error) => {
			assert.match(error.message, /port 22 \(SSH\) can't be exposed public/);
			return true;
		},
	);
});
