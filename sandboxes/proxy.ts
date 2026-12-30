// The private preview proxy: a small HTTP server on 127.0.0.1, one per forward, carrying HTTP and WebSocket to a
// sandbox's port through the hub's tunnel. Many browser connections share a few tunnels (the hub allows 16 per
// account): each pooled tunnel keeps an HTTP/1.1 connection alive for a few seconds after its last use, then closes so
// nobody holds the sandbox awake. Requests beyond the tunnels wait in line, first come first served.
//
// What it trusts: only an HTTP request whose `Host` is exactly `127.0.0.1:<its port>` (so a page elsewhere reaching
// 127.0.0.1 by a DNS trick is refused). It adds nothing of Pi's or its own to what the sandbox's app sees: hop-by-hop
// headers, `Host` (the app's own loopback address goes instead), incoming `x-forwarded-*`, `forwarded` and `x-real-ip`
// are dropped, no `x-forwarded-*` is added, and only the app's own cookies cross, kept apart from Pi's and every other
// preview's (`proxy-headers.ts`). The app's own `Authorization` header passes untouched; the proxy adds no credential at all.

import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { Duplex } from "node:stream";
import type { Tunnel, TunnelEvents } from "./hub.ts";
import { cookieJar, type Ends, requestHeader, responseHeader } from "./proxy-headers.ts";

/** Why a request couldn't go through, as the plain page says. */
export type DownReason = "gone" | "offline" | "signed-out" | "nothing" | "failed";

/** What the proxy carries to: opens a tunnel now, and says why one didn't open. */
export type ProxyCarry = {
	/** Opens a tunnel to the sandbox's port, with its bytes going to `events`. */
	open(events: TunnelEvents, signal: AbortSignal): Promise<Tunnel>;
	why(): Promise<Exclude<DownReason, "failed">>;
	/** The sandbox port, for the pages' words. */
	readonly port: number;
};

/** The most tunnels all proxies together hold open: the hub's 16 less room for the door and other tools. */
export const MAX_TUNNELS = 8;

/** How long an unused pooled tunnel stays open for the next request before closing. */
const KEEP_MS = 5_000;

/** How long the app has to answer with response headers before the proxy gives up. */
const HEAD_TIMEOUT_MS = 120_000;

/** The longest response or request head the proxy reads (bytes). */
const HEAD_LIMIT = 1024 * 1024;

/** Request headers never passed to the sandbox's app (see the file's head). */
const DROPPED_REQUEST: ReadonlySet<string> = new Set([
	"host",
	"connection",
	"keep-alive",
	"proxy-authenticate",
	"proxy-authorization",
	"proxy-connection",
	"te",
	"trailer",
	"transfer-encoding",
	"upgrade",
	"expect",
	"forwarded",
	"x-real-ip",
]);

/** Response headers never passed to the browser: hop-by-hop. What changes in the others: `proxy-headers.ts`. */
const DROPPED_RESPONSE: ReadonlySet<string> = new Set([
	"connection",
	"keep-alive",
	"proxy-authenticate",
	"proxy-authorization",
	"proxy-connection",
	"te",
	"trailer",
	"transfer-encoding",
	"upgrade",
]);

/** One end of a tunnel as a readable stream of bytes. */
class Stream {
	#tunnel: Tunnel | undefined;
	#buf: Buffer = Buffer.alloc(0);
	#ended = false;
	#reason = "";
	#wake: (() => void) | undefined;

	attach(tunnel: Tunnel): void {
		this.#tunnel = tunnel;
	}

	get ended(): boolean {
		return this.#ended;
	}

	get reason(): string {
		return this.#reason;
	}

	/** The tunnel is gone: don't reuse it. */
	get broken(): boolean {
		return this.#ended;
	}

	write(data: Uint8Array): void {
		if (this.#ended) return;
		try {
			this.#tunnel?.write(data);
		} catch {
			this.end("write failed");
		}
	}

	close(): void {
		if (this.#ended) return;
		if (this.#tunnel?.destroy !== undefined) {
			this.end("closed");
			try {
				this.#tunnel.destroy();
			} catch {
				// Already closing.
			}
			return;
		}
		this.end("closed");
		try {
			this.#tunnel?.close();
		} catch {
			// Already closing.
		}
	}

	push(chunk: Uint8Array): void {
		if (this.#ended) return;
		this.#buf = this.#buf.length === 0 ? Buffer.from(chunk) : Buffer.concat([this.#buf, chunk]);
		this.#signal();
	}

	end(reason: string): void {
		if (this.#ended) return;
		this.#ended = true;
		this.#reason = reason;
		this.#signal();
	}

	#signal(): void {
		const wake = this.#wake;
		this.#wake = undefined;
		wake?.();
	}

	async #wait(signal: AbortSignal): Promise<void> {
		signal.throwIfAborted();
		await new Promise<void>((resolve, reject) => {
			const onAbort = (): void => {
				this.#wake = undefined;
				reject(signal.reason ?? new Error("aborted"));
			};
			signal.addEventListener("abort", onAbort, { once: true });
			this.#wake = () => {
				signal.removeEventListener("abort", onAbort);
				resolve();
			};
		});
	}

	/** Up to `max` bytes now; `null` at the end with nothing buffered. */
	async readSome(max: number, signal: AbortSignal): Promise<Buffer | null> {
		while (this.#buf.length === 0) {
			if (this.#ended) return null;
			await this.#wait(signal);
		}
		const out = Buffer.from(this.#buf.subarray(0, max));
		this.#buf = this.#buf.subarray(out.length);
		return out;
	}

	/** Exactly `n` bytes; rejects when the stream ends first. */
	async readExact(n: number, signal: AbortSignal): Promise<Buffer> {
		while (this.#buf.length < n) {
			if (this.#ended) throw new Error(`the stream ended after ${this.#buf.length} of ${n} bytes`);
			await this.#wait(signal);
		}
		const out = Buffer.from(this.#buf.subarray(0, n));
		this.#buf = this.#buf.subarray(n);
		return out;
	}

	/** One CRLF-terminated line (without its CRLF); `null` if the stream ends before any byte of it. */
	async readLine(signal: AbortSignal, limit = HEAD_LIMIT): Promise<string | null> {
		for (;;) {
			const at = this.#buf.indexOf("\r\n");
			if (at >= 0) {
				const line = this.#buf.subarray(0, at).toString("latin1");
				this.#buf = this.#buf.subarray(at + 2);
				return line;
			}
			if (this.#buf.length > limit) throw new Error("the line is too long");
			if (this.#ended) {
				if (this.#buf.length === 0) return null;
				throw new Error("the stream ended inside a line");
			}
			await this.#wait(signal);
		}
	}

	/** Bytes already buffered and not yet read (a WebSocket's first frames). */
	takeBuffered(): Buffer {
		const out = Buffer.from(this.#buf);
		this.#buf = Buffer.alloc(0);
		return out;
	}
}

/** One tunnel, checked out to one request or WebSocket at a time. */
type Conn = {
	readonly key: string;
	readonly stream: Stream;
	idleTimer: ReturnType<typeof setTimeout> | undefined;
};

function resetIdle(conn: Conn): void {
	if (conn.idleTimer === undefined) return;
	clearTimeout(conn.idleTimer);
	conn.idleTimer = undefined;
}

type OpenConn = (events: TunnelEvents, signal: AbortSignal) => Promise<Tunnel>;

/** The tunnels every proxy shares, capped at `max` open at once. */
export class TunnelPool {
	readonly #max: number;
	readonly #idle = new Map<string, Conn[]>();
	readonly #all = new Map<string, Set<Conn>>();
	readonly #waiters: (() => void)[] = [];
	#open = 0;
	#closed = false;

	constructor(max = MAX_TUNNELS) {
		this.#max = max;
	}

	/** A tunnel to `key` for one request, opening one if capacity allows, else waiting for one to free. */
	async acquire(key: string, open: OpenConn): Promise<Conn> {
		for (;;) {
			if (this.#closed) throw new OpenFailed("the preview closed");
			const idle = this.#idle.get(key);
			while (idle !== undefined && idle.length > 0) {
				const conn = idle.pop();
				if (conn === undefined) break;
				resetIdle(conn);
				if (conn.stream.broken) {
					this.#drop(conn);
					continue;
				}
				return conn;
			}
			if (this.#open < this.#max) {
				this.#open += 1;
				const stream = new Stream();
				let tunnel: Tunnel;
				try {
					tunnel = await open(
						{ data: (chunk) => stream.push(chunk), end: (reason) => stream.end(reason) },
						AbortSignal.timeout(60_000),
					);
				} catch (error) {
					this.#open -= 1;
					this.#wakeOne();
					throw error;
				}
				stream.attach(tunnel);
				const conn: Conn = { key, stream, idleTimer: undefined };
				let set = this.#all.get(key);
				if (set === undefined) {
					set = new Set();
					this.#all.set(key, set);
				}
				set.add(conn);
				return conn;
			}
			await new Promise<void>((resolve) => this.#waiters.push(resolve));
		}
	}

	/** Hands a tunnel back: kept for a moment when `keep`, else closed. */
	release(conn: Conn, keep: boolean): void {
		if (!keep || conn.stream.broken || this.#closed) {
			this.#drop(conn);
			return;
		}
		let list = this.#idle.get(conn.key);
		if (list === undefined) {
			list = [];
			this.#idle.set(conn.key, list);
		}
		if (!list.includes(conn)) list.push(conn);
		conn.idleTimer = setTimeout(() => {
			conn.idleTimer = undefined;
			const current = this.#idle.get(conn.key);
			const at = current?.indexOf(conn) ?? -1;
			if (at >= 0) current?.splice(at, 1);
			this.#drop(conn);
		}, KEEP_MS);
		conn.idleTimer.unref?.();
		this.#wakeOne();
	}

	/** Closes every tunnel to `key` (the forward closed, the session archived). */
	closeKey(key: string): void {
		const idle = this.#idle.get(key);
		if (idle !== undefined) {
			for (const conn of [...idle]) this.#drop(conn);
			this.#idle.delete(key);
		}
		for (const conn of [...(this.#all.get(key) ?? [])]) this.#drop(conn);
	}

	/** Closes every tunnel and refuses new ones. */
	closeAll(): void {
		this.#closed = true;
		for (const key of [...this.#all.keys()]) this.closeKey(key);
		for (const wake of this.#waiters.splice(0)) wake();
	}

	/** How many tunnels are open now (tests). */
	get open(): number {
		return this.#open;
	}

	#drop(conn: Conn): void {
		resetIdle(conn);
		const set = this.#all.get(conn.key);
		if (set !== undefined) {
			if (!set.delete(conn)) return;
			if (set.size === 0) this.#all.delete(conn.key);
		}
		const idle = this.#idle.get(conn.key);
		const at = idle?.indexOf(conn) ?? -1;
		if (at >= 0) idle?.splice(at, 1);
		conn.stream.close();
		this.#open -= 1;
		this.#wakeOne();
	}

	#wakeOne(): void {
		const wake = this.#waiters.shift();
		wake?.();
	}
}

/** A tunnel that couldn't be opened (so the proxy says why in its plain page). */
export class OpenFailed extends Error {}

type Head = {
	readonly version: string;
	readonly status: number;
	readonly statusText: string;
	readonly headers: [string, string][];
};

/** Reads one HTTP response head from `stream`; `null` if the stream ended before any byte of it. */
async function readResponseHead(stream: Stream, signal: AbortSignal): Promise<Head | null> {
	const statusLine = await stream.readLine(signal);
	if (statusLine === null) return null;
	const match = /^HTTP\/(\d\.\d) (\d{3}) ?(.*)$/.exec(statusLine);
	if (match === null) throw new Error("the app didn't answer with HTTP");
	const version = match[1] ?? "1.1";
	const status = Number(match[2]);
	const statusText = match[3] ?? "";
	const headers: [string, string][] = [];
	let size = statusLine.length;
	for (;;) {
		const line = await stream.readLine(signal);
		if (line === null) throw new Error("the answer ended inside its headers");
		if (line === "") break;
		size += line.length;
		if (size > HEAD_LIMIT) throw new Error("the answer's headers are too big");
		const colon = line.indexOf(":");
		if (colon <= 0) continue;
		headers.push([line.slice(0, colon).trim().toLowerCase(), line.slice(colon + 1).trim()]);
	}
	return { version, status, statusText, headers };
}

function headerValues(headers: readonly [string, string][], name: string): string[] {
	return headers.filter(([key]) => key === name).map(([, value]) => value);
}

/** Whether `headers` say the connection closes. */
function saysClose(headers: readonly [string, string][], version = "1.1"): boolean {
	const values = headerValues(headers, "connection").join(",").toLowerCase();
	if (values.includes("close")) return true;
	if (version === "1.0" && !values.includes("keep-alive")) return true;
	return false;
}

type Writable = {
	write(data: Buffer): boolean;
	once(event: "drain", listener: () => void): unknown;
	off(event: "drain", listener: () => void): unknown;
};

/** Writes `data` to a response or socket and waits when its buffer is full. */
async function writeOut(out: Writable, data: Buffer, signal: AbortSignal): Promise<void> {
	signal.throwIfAborted();
	if (data.length === 0) return;
	if (out.write(data)) return;
	await new Promise<void>((resolve, reject) => {
		const onAbort = (): void => {
			out.off("drain", onDrain);
			reject(signal.reason ?? new Error("aborted"));
		};
		const onDrain = (): void => {
			signal.removeEventListener("abort", onAbort);
			resolve();
		};
		out.once("drain", onDrain);
		signal.addEventListener("abort", onAbort, { once: true });
	});
}

function escapeHtml(text: string): string {
	return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

const PAGE_STYLE =
	"body{margin:0;min-height:100vh;display:grid;place-items:center;background:#f6f6f4;color:#1c1c1a;" +
	"font:15px/1.5 system-ui,sans-serif}main{max-width:26rem;padding:2rem;text-align:center}" +
	"h1{font-size:1.1rem;font-weight:600;margin:0 0 .5rem}p{margin:0;color:#5c5c57}" +
	"@media (prefers-color-scheme:dark){body{background:#141413;color:#f1f1ed}p{color:#a3a39c}}";

/** The plain HTML page for a reason no request could go through. */
export function plainPage(reason: DownReason, port: number): { status: number; html: string } {
	const page = (title: string, line: string, retry: boolean): string =>
		`<!doctype html><html lang="en"><head><meta charset="utf-8">` +
		`<meta name="viewport" content="width=device-width, initial-scale=1">` +
		(retry ? `<meta http-equiv="refresh" content="2">` : "") +
		`<title>${escapeHtml(title)}</title><style>${PAGE_STYLE}</style></head>` +
		`<body><main><h1>${escapeHtml(title)}</h1><p>${escapeHtml(line)}</p></main></body></html>`;
	switch (reason) {
		case "nothing":
			return {
				status: 502,
				html: page(`Nothing is listening on port ${port} yet`, "This page tries again every 2 seconds.", true),
			};
		case "gone":
			return {
				status: 404,
				html: page("This sandbox was deleted at Hatchway", "Its previews don't work anymore.", false),
			};
		case "offline":
			return {
				status: 503,
				html: page("The sandbox isn't reachable right now", "This page tries again every 2 seconds.", true),
			};
		case "signed-out":
			return {
				status: 502,
				html: page("This Mac isn't signed in to Hatchway", "Sign in to Hatchway and reload this page.", false),
			};
		case "failed":
			return { status: 502, html: page("The app didn't answer", "This page tries again every 2 seconds.", true) };
	}
}

/** The proxy of one preview: its own loopback listener, its own tunnel key. */
export class PreviewProxy {
	readonly #carry: ProxyCarry;
	readonly #pool: TunnelPool;
	readonly #server: Server;
	readonly #key: string;
	readonly #jar: string;
	#port = 0;
	#closed = false;

	constructor(carry: ProxyCarry, pool: TunnelPool, key: string) {
		this.#carry = carry;
		this.#pool = pool;
		this.#key = key;
		this.#jar = cookieJar(key);
		this.#server = createServer((req, res) => {
			void this.#http(req, res).catch(() => {
				if (!res.headersSent && !res.destroyed) {
					res.writeHead(502, { "content-type": "text/plain; charset=utf-8" });
				}
				if (!res.writableEnded && !res.destroyed) res.end("The preview failed.");
			});
		});
		this.#server.on("upgrade", (req, socket, head) => {
			void this.#upgrade(req, socket, head);
		});
		this.#server.on("clientError", (_error, socket) => {
			socket.destroy();
		});
	}

	/** Starts listening on 127.0.0.1 at a free port; answers the port. */
	async start(): Promise<number> {
		await new Promise<void>((resolve, reject) => {
			this.#server.once("error", reject);
			this.#server.listen(0, "127.0.0.1", () => resolve());
		});
		const address = this.#server.address();
		if (address === null || typeof address === "string") throw new Error("the preview proxy has no port");
		this.#port = address.port;
		return this.#port;
	}

	get port(): number {
		return this.#port;
	}

	/** The address the browser opens. */
	get url(): string {
		return `http://127.0.0.1:${this.#port}/`;
	}

	#ends(): Ends {
		return { jar: this.#jar, proxyPort: this.#port, appPort: this.#carry.port };
	}

	/** Stops listening and closes every tunnel of this preview. */
	async stop(): Promise<void> {
		if (this.#closed) return;
		this.#closed = true;
		this.#pool.closeKey(this.#key);
		this.#server.closeAllConnections();
		await new Promise<void>((resolve) => this.#server.close(() => resolve()));
	}

	/** Opens one tunnel for this preview, its abort closing when the preview closes or the caller leaves. */
	async #open(events: TunnelEvents, signal: AbortSignal): Promise<Tunnel> {
		if (this.#closed) throw new OpenFailed("the preview closed");
		try {
			return await this.#carry.open(events, signal);
		} catch (error) {
			if (signal.aborted) throw error;
			throw new OpenFailed(error instanceof Error ? error.message : String(error));
		}
	}

	/** Whether `req` names this proxy's own address (see the file's head). */
	#rightHost(req: IncomingMessage): boolean {
		const host = req.headers.host;
		return typeof host === "string" && host.toLowerCase() === `127.0.0.1:${this.#port}`;
	}

	async #down(res: ServerResponse, req: IncomingMessage): Promise<void> {
		let reason: DownReason = "nothing";
		try {
			reason = await this.#carry.why();
		} catch {
			reason = "offline";
		}
		if (res.destroyed) return;
		const answer = plainPage(reason, this.#carry.port);
		res.writeHead(answer.status, {
			"content-type": "text/html; charset=utf-8",
			"cache-control": "no-store",
		});
		res.end(req.method === "HEAD" ? undefined : answer.html);
	}

	async #http(req: IncomingMessage, res: ServerResponse): Promise<void> {
		if (!this.#rightHost(req)) {
			res.writeHead(403, { "content-type": "text/plain; charset=utf-8" });
			res.end("Wrong address for this preview.");
			return;
		}
		const method = (req.method ?? "GET").toUpperCase();
		const path = req.url ?? "/";
		if (!path.startsWith("/")) {
			res.writeHead(400, { "content-type": "text/plain; charset=utf-8" });
			res.end("Bad request.");
			return;
		}
		const abort = new AbortController();
		res.once("close", () => {
			if (!res.writableFinished) abort.abort(new Error("the client left"));
		});
		req.once("error", () => abort.abort(new Error("the client left")));
		let conn: Conn | undefined;
		let reusable = false;
		try {
			const bodyMode = requestBodyMode(req);
			conn = await this.#pool.acquire(this.#key, (events, signal) =>
				this.#open(events, AbortSignal.any([abort.signal, signal])),
			);
			const head: string[] = [`${method} ${path} HTTP/1.1`, `host: 127.0.0.1:${this.#carry.port}`];
			for (let i = 0; i < req.rawHeaders.length; i += 2) {
				const name = req.rawHeaders[i] ?? "";
				const value = req.rawHeaders[i + 1] ?? "";
				const lower = name.toLowerCase();
				if (DROPPED_REQUEST.has(lower) || lower.startsWith("x-forwarded-")) continue;
				const kept = requestHeader(lower, value, this.#ends());
				if (kept !== undefined) head.push(`${lower}: ${kept}`);
			}
			if (bodyMode === "chunked") head.push("transfer-encoding: chunked");
			head.push("connection: keep-alive");
			conn.stream.write(Buffer.from(`${head.join("\r\n")}\r\n\r\n`, "latin1"));

			if (bodyMode === "chunked") {
				for await (const chunk of req) {
					const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
					if (bytes.length === 0) continue;
					conn.stream.write(Buffer.from(`${bytes.length.toString(16)}\r\n`, "latin1"));
					conn.stream.write(bytes);
					conn.stream.write(Buffer.from("\r\n", "latin1"));
				}
				conn.stream.write(Buffer.from("0\r\n\r\n", "latin1"));
			} else if (bodyMode === "length") {
				for await (const chunk of req) {
					const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
					conn.stream.write(bytes);
				}
			}

			const answered = conn;
			const answer = await withTimeout(readResponseHead(answered.stream, abort.signal), HEAD_TIMEOUT_MS, () => {
				abort.abort(new Error("the app didn't answer in time"));
			});
			if (answer === null) {
				this.#pool.release(answered, false);
				conn = undefined;
				if (!res.headersSent) {
					const html = plainPage("failed", this.#carry.port);
					res.writeHead(html.status, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
					res.end(method === "HEAD" ? undefined : html.html);
				}
				return;
			}
			const status = answer.status;
			const noBody = method === "HEAD" || status === 204 || status === 304 || status < 200;
			const chunked = headerValues(answer.headers, "transfer-encoding").join(",").toLowerCase().includes("chunked");
			const rawLength = headerValues(answer.headers, "content-length").at(-1);
			const length = rawLength !== undefined && /^\d+$/.test(rawLength) ? Number(rawLength) : undefined;
			const untilClose = !noBody && !chunked && length === undefined;
			const upstreamKeeps = !saysClose(answer.headers, answer.version);
			const outHeaders: [string, string][] = [];
			for (const [name, value] of answer.headers) {
				if (DROPPED_RESPONSE.has(name)) continue;
				if ((chunked || untilClose) && name === "content-length") continue;
				const kept = responseHeader(name, value, this.#ends());
				if (kept !== undefined) outHeaders.push([name, kept]);
			}
			res.writeHead(status, answer.statusText, outHeaders);
			if (!noBody) {
				if (chunked) {
					for (;;) {
						const sizeLine = await answered.stream.readLine(abort.signal);
						if (sizeLine === null) break;
						const size = Number.parseInt(sizeLine.split(";")[0]?.trim() ?? "", 16);
						if (!Number.isFinite(size) || size < 0) throw new Error("bad chunk size");
						if (size === 0) {
							for (;;) {
								const trailer = await answered.stream.readLine(abort.signal);
								if (trailer === null || trailer === "") break;
							}
							break;
						}
						let left = size;
						while (left > 0) {
							const piece = await answered.stream.readSome(Math.min(left, 64 * 1024), abort.signal);
							if (piece === null) throw new Error("the stream ended inside a chunk");
							left -= piece.length;
							await writeOut(res, piece, abort.signal);
						}
						const crlf = await answered.stream.readLine(abort.signal);
						if (crlf !== "") throw new Error("bad chunk ending");
					}
				} else if (length !== undefined) {
					let left = length;
					while (left > 0) {
						const piece = await answered.stream.readSome(Math.min(left, 64 * 1024), abort.signal);
						if (piece === null) throw new Error("the stream ended inside the body");
						left -= piece.length;
						await writeOut(res, piece, abort.signal);
					}
				} else {
					for (;;) {
						const piece = await answered.stream.readSome(64 * 1024, abort.signal);
						if (piece === null) break;
						await writeOut(res, piece, abort.signal);
					}
				}
			}
			if (!res.writableEnded) res.end();
			reusable = upstreamKeeps && !untilClose && !answered.stream.broken && !abort.signal.aborted;
		} catch (error) {
			if (conn !== undefined) {
				this.#pool.release(conn, false);
				conn = undefined;
			}
			if (abort.signal.aborted) {
				if (!res.destroyed) res.destroy();
				return;
			}
			if (error instanceof OpenFailed) {
				await this.#down(res, req);
				return;
			}
			if (!res.headersSent && !res.destroyed) {
				const answer = plainPage("failed", this.#carry.port);
				res.writeHead(answer.status, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
				res.end(method === "HEAD" ? undefined : answer.html);
			} else if (!res.destroyed) {
				res.destroy();
			}
		} finally {
			if (conn !== undefined) this.#pool.release(conn, reusable);
		}
	}

	async #upgrade(req: IncomingMessage, socket: Duplex, head: Buffer): Promise<void> {
		const refuse = (status: number, text: string): void => {
			if (socket.destroyed) return;
			socket.end(
				`HTTP/1.1 ${status} ${status === 403 ? "Forbidden" : "Bad Gateway"}\r\ncontent-type: text/plain; charset=utf-8\r\ncontent-length: ${Buffer.byteLength(text)}\r\nconnection: close\r\n\r\n${text}`,
			);
		};
		if (!this.#rightHost(req)) {
			refuse(403, "Wrong address for this preview.");
			return;
		}
		const path = req.url ?? "/";
		if (!path.startsWith("/")) {
			refuse(400, "Bad request.");
			return;
		}
		const abort = new AbortController();
		socket.once("close", () => abort.abort(new Error("the client left")));
		socket.once("error", () => abort.abort(new Error("the client left")));
		let conn: Conn | undefined;
		try {
			conn = await this.#pool.acquire(this.#key, (events, signal) =>
				this.#open(events, AbortSignal.any([abort.signal, signal])),
			);
			const answered = conn;
			const lines: string[] = [`${req.method ?? "GET"} ${path} HTTP/1.1`, `host: 127.0.0.1:${this.#carry.port}`];
			for (let i = 0; i < req.rawHeaders.length; i += 2) {
				const name = req.rawHeaders[i] ?? "";
				const value = req.rawHeaders[i + 1] ?? "";
				const lower = name.toLowerCase();
				if (DROPPED_REQUEST.has(lower) || lower.startsWith("x-forwarded-")) continue;
				const kept = requestHeader(lower, value, this.#ends());
				if (kept !== undefined) lines.push(`${lower}: ${kept}`);
			}
			lines.push("connection: Upgrade");
			lines.push(`upgrade: ${req.headers.upgrade ?? "websocket"}`);
			answered.stream.write(Buffer.from(`${lines.join("\r\n")}\r\n\r\n`, "latin1"));
			if (head.length > 0) answered.stream.write(head);
			const answer = await withTimeout(readResponseHead(answered.stream, abort.signal), HEAD_TIMEOUT_MS, () =>
				abort.abort(new Error("the app didn't answer in time")),
			);
			if (answer === null) {
				this.#pool.release(answered, false);
				conn = undefined;
				refuse(502, "Nothing answered there.");
				return;
			}
			const headers =
				answer.status === 101 ? answer.headers : answer.headers.filter(([name]) => !DROPPED_RESPONSE.has(name));
			socket.write(
				`HTTP/1.1 ${answer.status}${answer.statusText === "" ? "" : ` ${answer.statusText}`}\r\n${headers
					.map(([name, value]) => `${name}: ${value}`)
					.join("\r\n")}\r\n\r\n`,
			);
			if (answer.status !== 101) {
				const lengthText = headerValues(headers, "content-length").at(-1);
				const chunked = headerValues(headers, "transfer-encoding").join(",").toLowerCase().includes("chunked");
				if (lengthText !== undefined && /^\d+$/.test(lengthText)) {
					let left = Number(lengthText);
					while (left > 0 && !socket.destroyed) {
						const piece = await answered.stream.readSome(Math.min(left, 64 * 1024), abort.signal);
						if (piece === null) break;
						left -= piece.length;
						await writeOut(socket, piece, abort.signal);
					}
				} else if (chunked) {
					for (;;) {
						const sizeLine = await answered.stream.readLine(abort.signal);
						if (sizeLine === null) break;
						const size = Number.parseInt(sizeLine.split(";")[0]?.trim() ?? "", 16);
						if (!Number.isFinite(size) || size <= 0) break;
						const piece = await answered.stream.readExact(size, abort.signal);
						await writeOut(socket, piece, abort.signal);
						await answered.stream.readLine(abort.signal);
					}
				} else {
					for (;;) {
						const piece = await answered.stream.readSome(64 * 1024, abort.signal);
						if (piece === null) break;
						await writeOut(socket, piece, abort.signal);
					}
				}
				socket.end();
				this.#pool.release(answered, false);
				conn = undefined;
				return;
			}
			// Upgraded: the tunnel carries the WebSocket's bytes both ways until either side closes.
			const first = answered.stream.takeBuffered();
			if (first.length > 0) socket.write(first);
			let closed = false;
			const finish = (): void => {
				if (closed) return;
				closed = true;
				abort.abort(new Error("the WebSocket closed"));
				if (!socket.destroyed) socket.end();
				if (conn !== undefined) {
					this.#pool.release(conn, false);
					conn = undefined;
				}
			};
			socket.on("data", (chunk: Buffer) => {
				if (closed) return;
				answered.stream.write(chunk);
			});
			socket.once("close", finish);
			socket.once("error", finish);
			void pump(socket, answered.stream, abort.signal).then(finish, finish);
		} catch (error) {
			if (conn !== undefined) {
				this.#pool.release(conn, false);
				conn = undefined;
			}
			if (!abort.signal.aborted) {
				if (error instanceof OpenFailed) refuse(502, "Nothing is listening there yet.");
				else if (!socket.destroyed && !socket.writableEnded) refuse(502, "The app didn't answer.");
			}
		}
	}
}

/** Pumps a stream to a socket until either ends. */
async function pump(socket: Duplex, stream: Stream, signal: AbortSignal): Promise<void> {
	for (;;) {
		const piece = await stream.readSome(64 * 1024, signal);
		if (piece === null) return;
		if (socket.destroyed) return;
		await writeOut(socket, piece, signal);
	}
}

/** Request body framing: `length` when Content-Length was given, `chunked` when the client chunked it, else none. */
function requestBodyMode(req: IncomingMessage): "none" | "length" | "chunked" {
	const te = req.headers["transfer-encoding"];
	if (te !== undefined && String(te).toLowerCase().includes("chunked")) return "chunked";
	const length = req.headers["content-length"];
	if (length !== undefined && Number(length) > 0) return "length";
	return "none";
}

/** Runs `promise` with a time limit; `onTimeout` ends what waits. */
async function withTimeout<T>(promise: Promise<T>, ms: number, onTimeout: () => void): Promise<T> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		return await Promise.race([
			promise,
			new Promise<never>((_resolve, reject) => {
				timer = setTimeout(() => {
					onTimeout();
					reject(new Error("timed out"));
				}, ms);
			}),
		]);
	} finally {
		if (timer !== undefined) clearTimeout(timer);
	}
}
