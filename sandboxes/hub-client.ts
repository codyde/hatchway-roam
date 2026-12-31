// The Hatchway hub over HTTP and WebSocket: Hub from hub.ts, on fetch and Node's WebSocket. It reads the CLI's login
// from hub.json at every use, and the token never appears in a message.

import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Context } from "@earendil-works/pi-roam/v1";
import type { BoxFacts } from "./contract.ts";
import type {
	Box,
	ExecAnswer,
	Exposure,
	ExposureVisibility,
	Hub,
	HubBox,
	HubMachine,
	HubWorkspace,
	HubWorkspaceState,
	Tunnel,
	WorkspaceSandbox,
} from "./hub.ts";

export type HubErrorKind = "signed-out" | "not-found" | "offline" | "limit" | "refused" | "unreachable";

/** A hub request that failed in a way a person can read. */
export class HubError extends Error {
	readonly kind: HubErrorKind;

	constructor(kind: HubErrorKind, message: string) {
		super(message);
		this.name = "HubError";
		this.kind = kind;
	}
}

export type HubClientOptions = {
	/** Path of hub.json; tests use it, otherwise the CLI's own file is read. */
	readonly config?: string;
};

const SIGNED_OUT = "This Mac isn't signed in to Hatchway. Run hatchway login, or sign in with Hatchway Desktop.";
const GET_TIMEOUT_MS = 30_000;
const ACTION_TIMEOUT_MS = 120_000;
const CREATE_TIMEOUT_MS = 300_000;
const EXEC_TIMEOUT_MS = 120_000;
const PENDING_EVERY_MS = 250;
const PENDING_TOTAL_MS = 60_000;
const WAKE_TOTAL_MS = 60_000;
const CHUNK = 256 * 1024;
const HIGH_WATER = 1024 * 1024;
const CREATE_VCPUS = 2;
const CREATE_MEM_MIB = 4096;
const MACHINE_OUTPUT_BYTES = 8 * 1024 * 1024;
const RAILWAY_NOT_CONNECTED = "Railway isn't connected at Hatchway. Connect it in Hatchway's settings.";
const MACHINE_OFFLINE = "That computer isn't connected to Hatchway right now.";
const WORKSPACES_OFF = "This Hatchway hub doesn't offer workspaces.";

type Login = { readonly url: string; readonly token: string };

type RawAnswer = { readonly status: number; readonly ok: boolean; readonly json: unknown; readonly text: string };

type HubRequest = {
	readonly method: "GET" | "POST" | "PATCH" | "DELETE";
	readonly path: string;
	readonly body?: string;
	readonly headers?: Record<string, string>;
	readonly timeoutMs: number;
};

/** A request that ran out of time: retrying it would only wait again. */
class TimeoutHubError extends HubError {}

/** The hub over the real wire. */
export function hubClient(options: HubClientOptions = {}): Hub {
	const config = () => readLogin(options);

	const loginOrThrow = (): Login => {
		const login = config();
		if (login === undefined) throw new HubError("signed-out", SIGNED_OUT);
		return login;
	};

	const safe = (login: Login, init: HubRequest, context: Context): Promise<RawAnswer> =>
		sendWithRetry(login, init, context, true);

	const once = (login: Login, init: HubRequest, context: Context): Promise<RawAnswer> =>
		sendWithRetry(login, init, context, false);

	const getWith = async (login: Login, box: string, context: Context): Promise<Box | undefined> => {
		const answer = await safe(
			login,
			{ method: "GET", path: `/api/boxes/${encodeURIComponent(box)}`, timeoutMs: GET_TIMEOUT_MS },
			context,
		);
		if (answer.status === 404 && codeOf(answer) === "box_not_found") return undefined;
		if (!answer.ok) throw errorFrom(answer);
		return parseBox(answer.json);
	};

	return {
		async account(context) {
			let login: Login | undefined;
			try {
				login = config();
			} catch (error) {
				if (error instanceof HubError && error.kind === "refused") return null;
				throw error;
			}
			if (login === undefined) return null;
			const answer = await safe(login, { method: "GET", path: "/api/me", timeoutMs: GET_TIMEOUT_MS }, context);
			if (answer.status === 401) return null;
			if (!answer.ok) throw errorFrom(answer);
			const user = isRecord(answer.json) && isRecord(answer.json.user) ? answer.json.user : undefined;
			if (user === undefined || typeof user.login !== "string" || user.login === "") {
				throw new HubError("unreachable", "Hatchway gave an unexpected answer.");
			}
			return user.login;
		},

		async create(createOptions, context) {
			const login = loginOrThrow();
			const payload: Record<string, unknown> = {
				name: createOptions.name,
				vcpus: CREATE_VCPUS,
				mem_mib: CREATE_MEM_MIB,
				ephemeral: false,
			};
			if (createOptions.provider === "railway") payload.provider = "railway";
			const body = JSON.stringify(payload);
			const deadline = Date.now() + PENDING_TOTAL_MS;
			while (true) {
				const answer = await safe(
					login,
					{
						method: "POST",
						path: "/api/boxes",
						body,
						headers: { "idempotency-key": createOptions.key },
						timeoutMs: CREATE_TIMEOUT_MS,
					},
					context,
				);
				if (answer.status === 202 && isRecord(answer.json) && answer.json.pending === true) {
					if (Date.now() >= deadline) {
						throw new HubError("unreachable", "Hatchway is still making the sandbox. Try again shortly.");
					}
					await pause(PENDING_EVERY_MS, context);
					continue;
				}
				if (!answer.ok) throw errorFrom(answer);
				return parseBox(answer.json);
			}
		},

		async get(box, context) {
			const login = loginOrThrow();
			return getWith(login, box, context);
		},

		async boxes(context) {
			const answer = await safe(
				loginOrThrow(),
				{ method: "GET", path: "/api/boxes", timeoutMs: GET_TIMEOUT_MS },
				context,
			);
			if (!answer.ok) throw errorFrom(answer);
			if (!Array.isArray(answer.json)) throw new HubError("unreachable", "Hatchway gave an unexpected answer.");
			return answer.json
				.filter((raw) => isRecord(raw) && textOf(raw.id) !== undefined)
				.map((raw: Record<string, unknown>): HubBox => {
					const workspace = isRecord(raw.workspace) ? raw.workspace : undefined;
					return {
						...parseBox(raw),
						provider: raw.provider === "railway" ? "railway" : "hatchway",
						recoverable: raw.trash === true,
						template: workspace?.role === "template" ? (textOf(workspace.name) ?? "?") : "",
					};
				});
		},

		async nap(box, context) {
			const login = loginOrThrow();
			const answer = await once(
				login,
				{ method: "POST", path: `/api/boxes/${encodeURIComponent(box)}/nap`, timeoutMs: ACTION_TIMEOUT_MS },
				context,
			);
			if (!answer.ok) throw errorFrom(answer);
		},

		async wake(box, context) {
			const login = loginOrThrow();
			const current = await getWith(login, box, context);
			if (current === undefined) throw new HubError("not-found", "The sandbox doesn't exist anymore.");
			if (current.facts.state === "running") return;
			if (current.facts.state === "gone") throw new HubError("not-found", "The sandbox doesn't exist anymore.");
			let action: "resume" | "start" | "wait";
			if (current.facts.state === "napping") action = "resume";
			else if (current.facts.state === "stopped") action = "start";
			else if (current.facts.state === "starting") action = "wait";
			else throw new HubError("refused", "The sandbox can't be woken now.");
			if (action !== "wait") {
				const answer = await once(
					login,
					{
						method: "POST",
						path: `/api/boxes/${encodeURIComponent(box)}/${action}`,
						timeoutMs: ACTION_TIMEOUT_MS,
					},
					context,
				);
				if (!answer.ok) throw errorFrom(answer);
			}
			const deadline = Date.now() + WAKE_TOTAL_MS;
			let delay = 100;
			while (Date.now() < deadline) {
				const latest = await getWith(login, box, context);
				if (latest === undefined) throw new HubError("not-found", "The sandbox doesn't exist anymore.");
				if (latest.facts.state === "running") return;
				if (latest.facts.state === "unknown") throw new HubError("refused", "The sandbox can't be woken now.");
				await pause(delay, context);
				delay = Math.min(delay * 2, 1000);
			}
			throw new HubError("unreachable", "The sandbox didn't wake in time. Try again shortly.");
		},

		async remove(box, context) {
			const login = loginOrThrow();
			const base = `/api/boxes/${encodeURIComponent(box)}`;
			let answer = await safe(
				login,
				{ method: "DELETE", path: `${base}?force=true&trash=1`, timeoutMs: ACTION_TIMEOUT_MS },
				context,
			);
			if (answer.status === 409 && codeOf(answer) === "trash_unsupported") {
				answer = await safe(
					login,
					{ method: "DELETE", path: `${base}?force=true`, timeoutMs: ACTION_TIMEOUT_MS },
					context,
				);
			}
			if (answer.status === 404 && (codeOf(answer) === "box_not_found" || codeOf(answer) === undefined)) return;
			if (!answer.ok) throw errorFrom(answer);
		},

		async exec(box, command, stdin, context): Promise<ExecAnswer> {
			const login = loginOrThrow();
			const payload: Record<string, unknown> = { command, timeout_ms: EXEC_TIMEOUT_MS };
			if (stdin !== undefined) payload.stdin_b64 = Buffer.from(stdin).toString("base64");
			const answer = await once(
				login,
				{
					method: "POST",
					path: `/api/boxes/${encodeURIComponent(box)}/exec`,
					body: JSON.stringify(payload),
					timeoutMs: EXEC_TIMEOUT_MS + 15_000,
				},
				context,
			);
			if (!answer.ok) throw errorFrom(answer);
			const record = isRecord(answer.json) ? answer.json : {};
			return {
				code: typeof record.exit_code === "number" ? record.exit_code : null,
				stdout: typeof record.stdout === "string" ? record.stdout : "",
				stderr: typeof record.stderr === "string" ? record.stderr : "",
			};
		},

		async railway(context) {
			let login: Login | undefined;
			try {
				login = config();
			} catch (error) {
				if (error instanceof HubError && error.kind === "refused") return null;
				throw error;
			}
			if (login === undefined) return null;
			const answer = await safe(
				login,
				{ method: "GET", path: "/api/integrations/railway", timeoutMs: GET_TIMEOUT_MS },
				context,
			);
			if (answer.status === 401) return null;
			if (answer.status === 404) return null;
			if (!answer.ok) throw errorFrom(answer);
			if (!isRecord(answer.json) || answer.json.connected !== true) return null;
			const account = isRecord(answer.json.account) ? answer.json.account : undefined;
			const name = textOf(account?.name);
			const email = textOf(account?.email);
			if (answer.json.status === "ok") return name ?? email ?? null;
			return email ?? null;
		},

		async machines(context) {
			const login = loginOrThrow();
			const answer = await safe(login, { method: "GET", path: "/api/machines", timeoutMs: GET_TIMEOUT_MS }, context);
			if (!answer.ok) throw errorFrom(answer);
			if (!isRecord(answer.json) || !Array.isArray(answer.json.machines)) {
				throw new HubError("unreachable", "Hatchway gave an unexpected answer.");
			}
			const list = answer.json.machines;
			const machines: HubMachine[] = [];
			for (const raw of list) {
				if (!isRecord(raw)) continue;
				if (raw.box_id !== null && raw.box_id !== undefined) continue;
				const id = textOf(raw.id);
				if (id === undefined) continue;
				const status = textOf(raw.status) ?? "";
				machines.push({
					id,
					name: textOf(raw.name) ?? id,
					platform: textOf(raw.platform) ?? "",
					version: textOf(raw.version) ?? "",
					online: status === "ready" || status === "working",
				});
			}
			return machines;
		},

		async machineExec(machine, command, stdin, timeoutMs, context): Promise<ExecAnswer> {
			const login = loginOrThrow();
			const payload: Record<string, unknown> = {
				command,
				timeout_ms: timeoutMs,
				max_output_bytes: MACHINE_OUTPUT_BYTES,
			};
			if (stdin !== undefined) payload.stdin_b64 = Buffer.from(stdin).toString("base64");
			const answer = await once(
				login,
				{
					method: "POST",
					path: `/api/machines/${encodeURIComponent(machine)}/v1/exec`,
					body: JSON.stringify(payload),
					timeoutMs: timeoutMs + 15_000,
				},
				context,
			);
			if (!answer.ok) throw errorFrom(answer);
			const record = isRecord(answer.json) ? answer.json : {};
			return {
				code: typeof record.exit_code === "number" ? record.exit_code : null,
				stdout: typeof record.stdout === "string" ? record.stdout : "",
				stderr: typeof record.stderr === "string" ? record.stderr : "",
			};
		},

		async models(context) {
			const answer = await safe(
				loginOrThrow(),
				{ method: "GET", path: "/v1/models", timeoutMs: GET_TIMEOUT_MS },
				context,
			);
			if (!answer.ok) throw errorFrom(answer);
			return answer.json;
		},

		login: () => config(),

		async exposures(context) {
			const login = loginOrThrow();
			const answer = await safe(
				login,
				{ method: "GET", path: "/api/exposures", timeoutMs: GET_TIMEOUT_MS },
				context,
			);
			if (!answer.ok) throw errorFrom(answer);
			if (!Array.isArray(answer.json)) throw new HubError("unreachable", "Hatchway gave an unexpected answer.");
			const rows: Exposure[] = [];
			for (const raw of answer.json) {
				const row = parseExposure(raw);
				if (row !== undefined) rows.push(row);
			}
			return rows;
		},

		async createExposure(request, context) {
			const login = loginOrThrow();
			const payload: Record<string, unknown> = {
				box: request.box,
				port: request.port,
				name: request.name,
				visibility: request.visibility,
			};
			const answer = await safe(
				login,
				{
					method: "POST",
					path: "/api/exposures",
					body: JSON.stringify(payload),
					headers: { "idempotency-key": request.key },
					timeoutMs: ACTION_TIMEOUT_MS,
				},
				context,
			);
			if (!answer.ok) throw errorFrom(answer);
			const row = parseExposure(answer.json);
			if (row === undefined) throw new HubError("unreachable", "Hatchway gave an unexpected answer.");
			return row;
		},

		async patchExposure(id, change, context) {
			const login = loginOrThrow();
			const payload: Record<string, unknown> = {};
			if (change.port !== undefined) payload.port = change.port;
			if (change.visibility !== undefined) payload.visibility = change.visibility;
			const answer = await safe(
				login,
				{
					method: "PATCH",
					path: `/api/exposures/${encodeURIComponent(id)}`,
					body: JSON.stringify(payload),
					timeoutMs: ACTION_TIMEOUT_MS,
				},
				context,
			);
			if (!answer.ok) throw errorFrom(answer);
			const row = parseExposure(answer.json);
			if (row === undefined) throw new HubError("unreachable", "Hatchway gave an unexpected answer.");
			return row;
		},

		async removeExposure(id, context) {
			const login = loginOrThrow();
			const answer = await safe(
				login,
				{
					method: "DELETE",
					path: `/api/exposures/${encodeURIComponent(id)}`,
					timeoutMs: ACTION_TIMEOUT_MS,
				},
				context,
			);
			if (answer.status === 404 && codeOf(answer) === "preview_not_found") return;
			if (!answer.ok) throw errorFrom(answer);
		},

		async workspaces(context) {
			const login = loginOrThrow();
			const answer = await safe(
				login,
				{ method: "GET", path: "/api/workspaces", timeoutMs: GET_TIMEOUT_MS },
				context,
			);
			if (!answer.ok) throw errorFrom(answer);
			if (!isRecord(answer.json) || !Array.isArray(answer.json.workspaces)) {
				throw new HubError("unreachable", "Hatchway gave an unexpected answer.");
			}
			const workspaces: HubWorkspace[] = [];
			for (const raw of answer.json.workspaces) {
				const parsed = parseWorkspace(raw);
				if (parsed !== undefined) workspaces.push(parsed);
			}
			return workspaces;
		},

		async workspaceSandbox(workspace, options, context) {
			const login = loginOrThrow();
			const body = JSON.stringify({ name: options.name, provider: "hatchway" });
			const deadline = Date.now() + PENDING_TOTAL_MS;
			while (true) {
				const answer = await safe(
					login,
					{
						method: "POST",
						path: `/api/workspaces/${encodeURIComponent(workspace)}/sandboxes`,
						body,
						headers: { "idempotency-key": options.key },
						timeoutMs: CREATE_TIMEOUT_MS,
					},
					context,
				);
				if (answer.status === 202 && isRecord(answer.json) && answer.json.pending === true) {
					if (Date.now() >= deadline) {
						throw new HubError("unreachable", "Hatchway is still making the sandbox. Try again shortly.");
					}
					await pause(PENDING_EVERY_MS, context);
					continue;
				}
				if (!answer.ok) throw errorFrom(answer);
				return parseWorkspaceSandbox(answer.json);
			}
		},

		async workspaceRefresh(workspace, context) {
			const login = loginOrThrow();
			const answer = await once(
				login,
				{
					method: "POST",
					path: `/api/workspaces/${encodeURIComponent(workspace)}/refresh`,
					timeoutMs: ACTION_TIMEOUT_MS,
				},
				context,
			);
			if (!answer.ok) throw errorFrom(answer);
			const parsed = isRecord(answer.json) ? parseWorkspace(answer.json.workspace) : undefined;
			if (parsed === undefined) throw new HubError("unreachable", "Hatchway gave an unexpected answer.");
			return parsed;
		},

		async tunnel(box, port, events, context): Promise<Tunnel> {
			const login = loginOrThrow();
			const outer = context.abortSignal;
			if (outer?.aborted) throw abortReason(outer);
			const wsBase = login.url.startsWith("https://")
				? `wss://${login.url.slice("https://".length)}`
				: `ws://${login.url.slice("http://".length)}`;
			const target = joinUrl(
				wsBase,
				`/ws/tunnel?box=${encodeURIComponent(box)}&port=${encodeURIComponent(String(port))}`,
			);
			const Socket = WebSocket as unknown as new (
				url: string,
				options: { headers: Record<string, string> },
			) => WebSocket;
			const ws = new Socket(target, { headers: { authorization: `Bearer ${login.token}` } });
			ws.binaryType = "arraybuffer";

			let ended = false;
			let writeClosed = false;
			let halfSent = false;
			let queue: Uint8Array<ArrayBuffer>[] = [];
			let drainTimer: ReturnType<typeof setTimeout> | undefined;

			const stopTimer = (): void => {
				if (drainTimer === undefined) return;
				clearTimeout(drainTimer);
				drainTimer = undefined;
			};
			const finish = (reason: string): void => {
				if (ended) return;
				ended = true;
				stopTimer();
				queue = [];
				outer?.removeEventListener("abort", onAbort);
				try {
					events.end(reason);
				} catch {
					// A listener's failure must not keep the tunnel open.
				}
			};
			const onAbort = (): void => {
				finish("The tunnel was stopped.");
				try {
					ws.close();
				} catch {
					// Already closing.
				}
			};

			try {
				await new Promise<void>((resolve, reject) => {
					let settled = false;
					const done = (): void => {
						ws.removeEventListener("open", onOpen);
						ws.removeEventListener("error", onError);
						ws.removeEventListener("close", onClose);
						outer?.removeEventListener("abort", onAbortBeforeOpen);
					};
					const onOpen = (): void => {
						if (settled) return;
						settled = true;
						done();
						resolve();
					};
					const onError = (): void => {
						if (settled) return;
						settled = true;
						done();
						reject(new HubError("unreachable", "Couldn't open a tunnel to the sandbox."));
					};
					const onClose = (): void => {
						if (settled) return;
						settled = true;
						done();
						reject(new HubError("unreachable", "Couldn't open a tunnel to the sandbox."));
					};
					const onAbortBeforeOpen = (): void => {
						if (settled) return;
						settled = true;
						done();
						try {
							ws.close();
						} catch {
							// Already closing.
						}
						reject(
							outer === undefined
								? new DOMException("The tunnel was stopped.", "AbortError")
								: abortReason(outer),
						);
					};
					ws.addEventListener("open", onOpen);
					ws.addEventListener("error", onError);
					ws.addEventListener("close", onClose);
					outer?.addEventListener("abort", onAbortBeforeOpen, { once: true });
				});
			} catch (error) {
				try {
					ws.close();
				} catch {
					// Already closing.
				}
				throw error;
			}
			if (outer?.aborted) {
				onAbort();
				throw abortReason(outer);
			}

			const emit = (bytes: Uint8Array): void => {
				if (ended) return;
				try {
					events.data(bytes);
				} catch {
					finish("The tunnel failed.");
				}
			};
			ws.addEventListener("message", (event: MessageEvent) => {
				if (ended) return;
				const data: unknown = event.data;
				if (typeof data === "string") {
					const bytes = new TextEncoder().encode(data);
					if (bytes.byteLength > 0) emit(bytes);
					return;
				}
				if (data instanceof ArrayBuffer) {
					if (data.byteLength > 0) emit(new Uint8Array(data));
					return;
				}
				if (ArrayBuffer.isView(data)) {
					const view = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
					if (view.byteLength > 0) emit(view);
				}
			});
			ws.addEventListener("close", (event: CloseEvent) => {
				const reason =
					typeof event.reason === "string" && event.reason.trim() !== ""
						? event.reason.trim()
						: "The tunnel closed.";
				finish(reason);
			});
			ws.addEventListener("error", () => finish("The tunnel failed."));
			outer?.addEventListener("abort", onAbort, { once: true });

			const pump = (): void => {
				if (ended) return;
				stopTimer();
				if (ws.readyState !== WebSocket.OPEN) return;
				while (queue.length > 0 && ws.bufferedAmount < HIGH_WATER) {
					const chunk = queue.shift();
					if (chunk === undefined) break;
					try {
						ws.send(chunk);
					} catch {
						queue.unshift(chunk);
						finish("The tunnel failed.");
						return;
					}
				}
				// Everything handed to the socket: an empty binary frame is the half close.
				if (queue.length === 0 && writeClosed && !halfSent) {
					halfSent = true;
					try {
						ws.send(new Uint8Array(0));
					} catch {
						finish("The tunnel failed.");
						return;
					}
				}
				if (queue.length > 0 && ws.readyState === WebSocket.OPEN) {
					drainTimer = setTimeout(pump, 4);
				}
			};

			return {
				write(data: Uint8Array) {
					if (ended || writeClosed || data.byteLength === 0) return;
					for (let offset = 0; offset < data.byteLength; offset += CHUNK) {
						const end = Math.min(offset + CHUNK, data.byteLength);
						const copy = new Uint8Array(end - offset);
						copy.set(data.subarray(offset, end));
						queue.push(copy);
					}
					pump();
				},
				close() {
					if (ended) return;
					writeClosed = true;
					if (ws.readyState === WebSocket.OPEN) pump();
					else if (ws.readyState !== WebSocket.CONNECTING) finish("The tunnel closed.");
				},
				destroy() {
					if (ended) return;
					finish("The tunnel was closed.");
					try {
						ws.close();
					} catch {
						// Already closing.
					}
				},
			};
		},
	};
}

function readLogin(options: HubClientOptions): Login | undefined {
	const envUrl = process.env.HATCHWAY_HUB_URL;
	const envToken = process.env.HATCHWAY_HUB_TOKEN;
	if (envUrl !== undefined && envToken !== undefined && envUrl !== "" && envToken !== "") {
		return checkedLogin(envUrl, envToken);
	}
	const text = readConfig(options);
	if (text === undefined) return undefined;
	let doc: unknown;
	try {
		doc = JSON.parse(text);
	} catch {
		return undefined;
	}
	if (!isRecord(doc)) return undefined;
	const url = typeof doc.url === "string" ? doc.url : undefined;
	let token = typeof doc.token === "string" ? doc.token : undefined;
	if (token === undefined && url !== undefined && isRecord(doc.hubs)) {
		const fromHubs = doc.hubs[url];
		if (typeof fromHubs === "string") token = fromHubs;
	}
	if (url === undefined || token === undefined || url.trim() === "" || token.trim() === "") return undefined;
	return checkedLogin(url, token);
}

function readConfig(options: HubClientOptions): string | undefined {
	let path = options.config;
	if (path === undefined) {
		const xdg = process.env.XDG_CONFIG_HOME;
		const base = xdg !== undefined && xdg !== "" ? xdg : join(process.env.HOME ?? homedir(), ".config");
		path = join(base, "hatchway", "hub.json");
	}
	try {
		return readFileSync(path, "utf8");
	} catch {
		return undefined;
	}
}

function checkedLogin(rawUrl: string, rawToken: string): Login {
	const url = rawUrl.trim().replace(/\/+$/, "");
	let parsed: URL;
	try {
		parsed = new URL(url);
	} catch {
		throw new HubError("refused", "The saved Hatchway address isn't valid. Run hatchway login again.");
	}
	if (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && isLoopback(parsed.hostname))) {
		throw new HubError("refused", "The saved Hatchway address must use https.");
	}
	return { url, token: rawToken.trim() };
}

function isLoopback(hostname: string): boolean {
	const host = hostname.toLowerCase();
	if (host === "localhost" || host === "::1" || host === "[::1]") return true;
	return /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host);
}

function joinUrl(base: string, path: string): string {
	const head = base.replace(/\/+$/, "");
	const tail = path.replace(/^\/+/, "");
	return tail === "" ? head : `${head}/${tail}`;
}

function abortReason(signal: AbortSignal): unknown {
	return signal.reason ?? new DOMException("The request was stopped.", "AbortError");
}

async function pause(ms: number, context: Context): Promise<void> {
	const signal = context.abortSignal;
	if (signal?.aborted) throw abortReason(signal);
	await new Promise<void>((resolve, reject) => {
		const timer = setTimeout(() => {
			signal?.removeEventListener("abort", onAbort);
			resolve();
		}, ms);
		const onAbort = (): void => {
			clearTimeout(timer);
			reject(signal === undefined ? new DOMException("Aborted", "AbortError") : abortReason(signal));
		};
		signal?.addEventListener("abort", onAbort, { once: true });
	});
}

async function sendWithRetry(login: Login, init: HubRequest, context: Context, retry: boolean): Promise<RawAnswer> {
	const attempts = retry ? 3 : 1;
	let last: unknown;
	for (let attempt = 0; attempt < attempts; attempt += 1) {
		if (context.abortSignal?.aborted) throw abortReason(context.abortSignal);
		try {
			const answer = await sendOnce(login, init, context);
			if (retry && (answer.status === 502 || answer.status === 504) && attempt + 1 < attempts) {
				await pause(100 * (attempt + 1), context);
				continue;
			}
			return answer;
		} catch (error) {
			last = error;
			if (error instanceof TimeoutHubError) throw error;
			if (
				!(error instanceof HubError) ||
				error.kind === "signed-out" ||
				error.kind === "refused" ||
				error.kind === "limit"
			)
				throw error;
			if (attempt + 1 >= attempts) throw error;
			await pause(100 * (attempt + 1), context);
		}
	}
	throw last instanceof Error
		? last
		: new HubError("unreachable", "Hatchway can't be reached. Check the connection and try again.");
}

async function sendOnce(login: Login, init: HubRequest, context: Context): Promise<RawAnswer> {
	const outer = context.abortSignal;
	const timeout = AbortSignal.timeout(init.timeoutMs);
	const signal = outer === undefined ? timeout : AbortSignal.any([outer, timeout]);
	const headers: Record<string, string> = {
		authorization: `Bearer ${login.token}`,
		accept: "application/json",
		...(init.headers ?? {}),
	};
	if (init.body !== undefined) headers["content-type"] = "application/json";
	let response: Response;
	try {
		response = await fetch(joinUrl(login.url, init.path), {
			method: init.method,
			headers,
			...(init.body === undefined ? {} : { body: init.body }),
			signal,
		});
	} catch {
		if (outer?.aborted) throw abortReason(outer);
		if (timeout.aborted) throw new TimeoutHubError("unreachable", "Hatchway didn't answer in time. Try again.");
		throw new HubError("unreachable", "Hatchway can't be reached. Check the connection and try again.");
	}
	let text: string;
	try {
		text = await response.text();
	} catch {
		if (outer?.aborted) throw abortReason(outer);
		if (timeout.aborted) throw new TimeoutHubError("unreachable", "Hatchway didn't answer in time. Try again.");
		throw new HubError("unreachable", "Hatchway's answer was cut off. Try again.");
	}
	let json: unknown;
	if (text.trim() !== "") {
		try {
			json = JSON.parse(text);
		} catch {
			if (response.ok) throw new HubError("unreachable", "Hatchway gave an unexpected answer.");
		}
	}
	return { status: response.status, ok: response.ok, json, text };
}

function codeOf(answer: RawAnswer): string | undefined {
	if (!isRecord(answer.json)) return undefined;
	return typeof answer.json.code === "string" ? answer.json.code : undefined;
}

function errorFrom(answer: RawAnswer): HubError {
	const body = isRecord(answer.json) ? answer.json : {};
	const code = typeof body.code === "string" ? body.code : undefined;
	const hubMessage = typeof body.error === "string" ? shortText(body.error) : undefined;
	const status = answer.status;
	if (status === 401) return new HubError("signed-out", SIGNED_OUT);
	if (status === 404) {
		if (code === "workspaces_disabled") return new HubError("refused", WORKSPACES_OFF);
		if (code === "railway_not_configured") return new HubError("refused", RAILWAY_NOT_CONNECTED);
		if (code === "box_not_found") return new HubError("not-found", "The sandbox doesn't exist anymore.");
		if (code === "preview_not_found") return new HubError("not-found", "That public link doesn't exist anymore.");
		return new HubError("not-found", hubMessage ?? "The hub couldn't find that.");
	}
	if (status === 409 && code === "railway_not_connected") return new HubError("refused", RAILWAY_NOT_CONNECTED);
	if (status === 429)
		return new HubError("limit", "Hatchway is getting too many requests. Wait a moment and try again.");
	if (status === 503) {
		if (code === "machine_not_connected" || hubMessage === "machine is not connected")
			return new HubError("offline", MACHINE_OFFLINE);
		if (code === "runner_offline")
			return new HubError("offline", "The sandbox's host is offline. Try again in a bit.");
		if (code === "no_runners")
			return new HubError("offline", "Hatchway has no host connected right now. Try again in a bit.");
		if (code === "no_capacity")
			return new HubError("limit", "Hatchway has no room for a sandbox right now. Try again shortly.");
		if (code === "all_draining")
			return new HubError("offline", "Hatchway's hosts are busy right now. Try again in a bit.");
		return new HubError("unreachable", "Hatchway is briefly unavailable. Try again shortly.");
	}
	if (status === 504) return new HubError("unreachable", "The sandbox's host didn't answer. Try again shortly.");
	if (status === 502) return new HubError("unreachable", "Hatchway's host answered badly. Try again shortly.");
	if (status >= 500) return new HubError("unreachable", "Hatchway hit a problem. Try again shortly.");
	return new HubError("refused", hubMessage ?? "Hatchway refused the request.");
}

function textOf(value: unknown): string | undefined {
	if (typeof value !== "string") return undefined;
	const trimmed = value.trim();
	return trimmed === "" ? undefined : trimmed;
}

function shortText(text: string): string {
	const line = text.trim().split("\n")[0] ?? "";
	return line.length > 240 ? `${line.slice(0, 237)}...` : line;
}

function parseBox(value: unknown): Box {
	const record = isRecord(value) ? value : {};
	const id = typeof record.id === "string" ? record.id : "";
	if (id === "") throw new HubError("unreachable", "Hatchway gave an unexpected answer.");
	const display =
		typeof record.display_name === "string" && record.display_name !== ""
			? record.display_name
			: typeof record.name === "string" && record.name !== ""
				? record.name
				: id;
	const state = mapState(typeof record.state === "string" ? record.state : "");
	const vcpus = typeof record.vcpus === "number" ? Math.trunc(record.vcpus) : 0;
	const memMib = typeof record.mem_mib === "number" ? Math.trunc(record.mem_mib) : 0;
	const runner = typeof record.runner === "string" ? record.runner : "";
	const offlineSince = record.runner_offline_since;
	const online = record.unavailable !== true && (offlineSince === null || offlineSince === undefined);
	return { id, name: display, facts: { state, vcpus, memMib, runner, online } };
}

/** A hub exposure row as the plugin uses it; `undefined` for a row without an id. */
function parseExposure(value: unknown): Exposure | undefined {
	if (!isRecord(value)) return undefined;
	const id = textOf(value.id);
	if (id === undefined) return undefined;
	const name = textOf(value.name) ?? id;
	const hostname = textOf(value.hostname) ?? "";
	const port = typeof value.port === "number" ? Math.trunc(value.port) : 0;
	const visibility: ExposureVisibility = value.visibility === "public" ? "public" : "private";
	const url = visibility === "public" && typeof value.url === "string" && value.url !== "" ? value.url : null;
	return {
		id,
		name,
		hostname,
		url,
		port,
		visibility,
		box: textOf(value.box) ?? "",
		boxId: textOf(value.box_id) ?? "",
		runnerOnline: value.runner_online !== false,
	};
}

function mapState(state: string): BoxFacts["state"] {
	switch (state) {
		case "running":
			return "running";
		case "suspended":
		case "napping":
			return "napping";
		case "stopped":
			return "stopped";
		case "creating":
		case "starting":
			return "starting";
		case "gone":
		case "deleted":
			return "gone";
		default:
			return "unknown";
	}
}

/** A workspace as `GET /api/workspaces` lists it; `undefined` for a row without an id. */
function parseWorkspace(value: unknown): HubWorkspace | undefined {
	if (!isRecord(value)) return undefined;
	const id = textOf(value.id);
	if (id === undefined) return undefined;
	const repos: string[] = [];
	if (Array.isArray(value.repos)) {
		for (const raw of value.repos) {
			if (!isRecord(raw)) continue;
			const repo = textOf(raw.repo);
			if (repo !== undefined) repos.push(repo);
		}
	}
	const repo = textOf(value.repo) ?? repos[0] ?? "";
	if (repos.length === 0 && repo !== "") repos.push(repo);
	const template = isRecord(value.template) ? value.template : undefined;
	const builtAt = typeof template?.built_at === "number" ? Math.trunc(template.built_at) : null;
	const error = typeof value.error === "string" && value.error.trim() !== "" ? shortText(value.error) : "";
	return {
		id,
		name: textOf(value.name) ?? id,
		description: typeof value.description === "string" ? shortText(value.description) : "",
		repo,
		repos,
		repoDir: textOf(value.repo_dir) ?? "",
		notesPath: textOf(value.notes_path) ?? "",
		state: mapWorkspaceState(typeof value.state === "string" ? value.state : ""),
		ready: value.ready === true,
		error,
		step: textOf(value.step) ?? "",
		behind: typeof value.behind === "number" ? Math.trunc(value.behind) : null,
		rebuildNeeded: value.rebuild_needed === true,
		vcpus: typeof value.vcpus === "number" ? Math.trunc(value.vcpus) : 0,
		memMib: typeof value.mem_mib === "number" ? Math.trunc(value.mem_mib) : 0,
		diskMib: typeof value.disk_mib === "number" ? Math.trunc(value.disk_mib) : 0,
		builtAt,
		commit: textOf(template?.commit) ?? "",
		sandboxes: typeof value.sandboxes === "number" ? Math.trunc(value.sandboxes) : 0,
	};
}

function mapWorkspaceState(state: string): HubWorkspaceState {
	switch (state) {
		case "provisioning":
			return "provisioning";
		case "ready":
			return "ready";
		case "refreshing":
			return "refreshing";
		case "deleting":
			return "deleting";
		default:
			// The hub fails towards error for values it doesn't know.
			return "failed";
	}
}

/** A workspace sandbox as `POST /api/workspaces/:id/sandboxes` answers it. */
function parseWorkspaceSandbox(value: unknown): WorkspaceSandbox {
	const record = isRecord(value) ? value : {};
	const box = parseBox(record.box);
	const repoDir = textOf(record.repo_dir) ?? "";
	if (repoDir === "") throw new HubError("unreachable", "Hatchway gave an unexpected answer.");
	const syncError =
		typeof record.sync_error === "string" && record.sync_error.trim() !== "" ? record.sync_error : null;
	return {
		box,
		repoDir,
		commit: textOf(record.commit) ?? null,
		synced: record.synced === true && syncError === null,
		syncError,
	};
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
