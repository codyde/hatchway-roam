// The door into a sandbox: prepares the box (door.py, a secret of this server's, the pi-env helper) and opens pi-env
// byte streams through the hub's tunnel to port 47600.

import { createHash, randomBytes } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { awaitWithContext, BACKGROUND_CONTEXT, type Context, withAbortSignal } from "@earendil-works/pi-roam/v1";
import type { PiEnvDaemons, Transport, TransportEvents } from "@earendil-works/pi-roam/v1/server";
import type { Box, Hub, Tunnel, TunnelEvents } from "./hub.ts";
import { HubError } from "./hub-client.ts";

/** Where door.py listens in a sandbox. */
export const DOOR_PORT = 47600;

const DOOR_DIR = "$HOME/.hatchway-door";
// A sandbox on Railway can take about 10 s to wake from a nap: the first byte gets a full minute.
const FIRST_DATA_TIMEOUT_MS = 60_000;
/** How long a box found ready is taken to be so by the next connection to one of its ports. */
const READY_FOR_MS = 15_000;
const PUT_TIMEOUT_MS = 60_000;
const JOB_TIMEOUT_MS = 90_000;
const GONE_MESSAGE = "This session's sandbox was deleted at Hatchway.";
const MARKER = /^HW_([A-Z_]+)=(.*)$/;
const HEREDOC_END = "HW_DOOR_PY_7f3a9c";

type SandboxSystem = {
	readonly key: string;
	readonly platform: "linux" | "darwin";
	readonly arch: "x64" | "arm64";
	readonly uname: readonly string[];
};

const SYSTEMS: readonly SandboxSystem[] = [
	{ key: "linux_x64", platform: "linux", arch: "x64", uname: ["Linux:x86_64", "Linux:amd64"] },
	{ key: "linux_arm64", platform: "linux", arch: "arm64", uname: ["Linux:aarch64", "Linux:arm64"] },
	{ key: "darwin_arm64", platform: "darwin", arch: "arm64", uname: ["Darwin:arm64"] },
	{ key: "darwin_x64", platform: "darwin", arch: "x64", uname: ["Darwin:x86_64"] },
];

export type DoorOptions = {
	readonly hub: Hub;
	readonly daemons: PiEnvDaemons;
	/** The text of door/door.py: the facet reads it with `pluginFile`, which only a plugin's build knows. */
	readonly script: () => string;
	/** The port door.py listens on in a sandbox; 47600 unless a test gives another. */
	readonly port?: number;
};

export type Door = {
	/** Installs the door, this server's secret and, when needed, the helper. Shared per box while it runs. */
	prepare(box: string, context: Context): Promise<void>;
	/**
	 * A stream to 127.0.0.1:`port` inside `box`, so also to a server that listens on localhost only; rejects with a
	 * HubError `refused` when nothing listens there.
	 */
	openPort(box: string, port: number, events: TunnelEvents, context: Context): Promise<Tunnel>;
	/** Whether public links to `port` also reach a server on localhost only (door.py's shares). */
	sharePort(box: string, port: number, on: boolean, context: Context): Promise<void>;
	/** A pi-env Transport through the door to `box`, with `token` as the daemon's token. */
	open(box: string, token: string, events: TransportEvents, context: Context): Promise<Transport>;
};

/** Makes the door for one server's lifetime: its secret per box lives only in this closure. */
export function doorOf(options: DoorOptions): Door {
	const { hub, daemons } = options;
	const port = options.port ?? DOOR_PORT;
	const secrets = new Map<string, { readonly value: string; readonly name: string }>();
	const prepared = new Set<string>();
	const preparing = new Map<string, Promise<void>>();
	const waking = new Map<string, Promise<void>>();
	const scriptText: { value?: string } = {};
	const hashes = new Map<string, string>();
	const helperBytes = new Map<string, Buffer>();

	const doorScript = (): string => {
		scriptText.value ??= options.script();
		return scriptText.value;
	};

	const secretFor = (box: string): { readonly value: string; readonly name: string } => {
		let secret = secrets.get(box);
		if (secret === undefined) {
			secret = { value: randomBytes(32).toString("hex"), name: `secret-${randomBytes(8).toString("hex")}` };
			secrets.set(box, secret);
		}
		return secret;
	};

	const sha256Of = (path: string): string | undefined => {
		const known = hashes.get(path);
		if (known !== undefined) return known;
		try {
			if (!statSync(path).isFile()) return undefined;
		} catch {
			return undefined;
		}
		let bytes: Buffer;
		try {
			bytes = readFileSync(path);
		} catch {
			return undefined;
		}
		const hash = createHash("sha256").update(bytes).digest("hex");
		hashes.set(path, hash);
		return hash;
	};

	const helperOf = (system: SandboxSystem): { readonly path: string; readonly hash: string } | undefined => {
		const path = daemons.for({ platform: system.platform, arch: system.arch });
		if (path === undefined) return undefined;
		const hash = sha256Of(path);
		if (hash === undefined) return undefined;
		return { path, hash };
	};

	const scriptFor = (secret: { readonly value: string; readonly name: string }): string => {
		const lines: string[] = [];
		lines.push("umask 077");
		lines.push(`D="${DOOR_DIR}"`);
		lines.push('if [ -z "$HOME" ]; then echo "HW_ERROR=no-home"; exit 0; fi');
		lines.push("OS=$(uname -s 2>/dev/null || echo unknown)");
		lines.push("ARCH=$(uname -m 2>/dev/null || echo unknown)");
		lines.push('SYS="$OS:$ARCH"');
		lines.push('case "$SYS" in');
		for (const system of SYSTEMS) {
			const hash = helperOf(system)?.hash ?? "-";
			lines.push(`  ${system.uname.join("|")}) KEY=${system.key}; HASH=${hash} ;;`);
		}
		lines.push('  *) echo "HW_ERROR=system"; echo "HW_SYSTEM=$SYS"; exit 0 ;;');
		lines.push("esac");
		lines.push('if [ "$HASH" = "-" ]; then echo "HW_ERROR=no-daemon"; echo "HW_SYSTEM=$KEY"; exit 0; fi');
		lines.push('if ! command -v python3 >/dev/null 2>&1; then echo "HW_ERROR=no-python"; exit 0; fi');
		lines.push("PY=$(python3 -c 'import sys; print(sys.version.split()[0])' 2>/dev/null) || PY=''");
		lines.push('if [ -z "$PY" ]; then echo "HW_ERROR=no-python"; exit 0; fi');
		lines.push('mkdir -p "$D/secrets" "$D/helpers/$HASH" 2>/dev/null || { echo "HW_ERROR=write"; exit 0; }');
		lines.push("HELPER=no");
		lines.push('if [ -x "$D/helpers/$HASH/pi-env" ]; then HELPER=yes; fi');
		lines.push(`cat > "$D/door.py.new" <<'${HEREDOC_END}'`);
		lines.push(doorScript());
		lines.push(HEREDOC_END);
		lines.push('mv "$D/door.py.new" "$D/door.py" || { echo "HW_ERROR=write"; exit 0; }');
		lines.push('IFS= read -r HW_SECRET || HW_SECRET=""');
		lines.push('if [ -z "$HW_SECRET" ]; then echo "HW_ERROR=write"; exit 0; fi');
		lines.push(
			`printf '%s\\n' "$HW_SECRET" > "$D/secrets/${secret.name}.new" && mv "$D/secrets/${secret.name}.new" "$D/secrets/${secret.name}" || { echo "HW_ERROR=write"; exit 0; }`,
		);
		lines.push('HW_SECRET=""');
		lines.push(`if ! python3 "$D/door.py" --port ${port} --check </dev/null >/dev/null 2>&1; then`);
		lines.push(`  python3 "$D/door.py" --port ${port} --start </dev/null >/dev/null 2>&1 || true`);
		lines.push("fi");
		lines.push(
			`if python3 "$D/door.py" --port ${port} --check </dev/null >/dev/null 2>&1; then DOOR=ready; else DOOR=down; fi`,
		);
		lines.push('echo "HW_SYSTEM=$KEY"');
		lines.push('echo "HW_PYTHON=$PY"');
		lines.push('echo "HW_HELPER=$HELPER"');
		lines.push('echo "HW_DOOR=$DOOR"');
		return `${lines.join("\n")}\n`;
	};

	const putHelper = async (
		box: string,
		secret: { readonly value: string },
		bytes: Buffer,
		context: Context,
	): Promise<void> => {
		let tunnel: Tunnel | undefined;
		let settled = false;
		let output = "";
		let timer: ReturnType<typeof setTimeout> | undefined;
		let resolveOk!: () => void;
		let rejectOk!: (error: unknown) => void;
		const ok = new Promise<void>((resolve, reject) => {
			resolveOk = resolve;
			rejectOk = reject;
		});
		ok.catch(() => {});
		const finish = (error?: unknown): void => {
			if (settled) return;
			settled = true;
			if (timer !== undefined) clearTimeout(timer);
			timer = undefined;
			if (error === undefined) resolveOk();
			else rejectOk(error);
		};
		try {
			tunnel = await hub.tunnel(
				box,
				port,
				{
					data(chunk) {
						if (settled) return;
						output = `${output}${Buffer.from(chunk).toString("utf8")}`.slice(-16);
						if (output.includes("ok")) {
							finish();
							tunnel?.close();
						}
					},
					end(reason) {
						finish(new Error(reason || "The helper upload tunnel closed."));
					},
				},
				context,
			);
			timer = setTimeout(() => {
				finish(new Error("The helper upload didn't finish."));
				tunnel?.close();
			}, PUT_TIMEOUT_MS);
			tunnel.write(Buffer.from(`${secret.value} put ${bytes.length}\n`, "utf8"));
			tunnel.write(bytes);
			await ok;
		} catch (error) {
			finish(error);
			tunnel?.close();
			throw error;
		} finally {
			if (timer !== undefined) clearTimeout(timer);
		}
	};

	const runPrepare = async (box: string, context: Context): Promise<void> => {
		const secret = secretFor(box);
		const answer = await hub.exec(box, scriptFor(secret), Buffer.from(`${secret.value}\n`, "utf8"), context);
		if (answer.code !== 0) {
			const detail = firstLine(answer.stderr) || firstLine(answer.stdout);
			throw new Error(
				answer.code === null
					? "The sandbox didn't finish setting up the door."
					: `Couldn't set up the sandbox${detail === "" ? "." : `: ${detail}`}`,
			);
		}
		const fields = new Map<string, string>();
		for (const line of answer.stdout.split(/\r?\n/)) {
			const match = MARKER.exec(line);
			if (match !== null) fields.set(match[1] ?? "", match[2] ?? "");
		}
		const problem = fields.get("ERROR");
		if (problem !== undefined) {
			if (problem === "no-python") {
				throw new Error("Hatchway Sandboxes needs python3 in the sandbox, and this one doesn't have it.");
			}
			if (problem === "system") {
				throw new Error(
					`Hatchway Sandboxes doesn't support this sandbox's system (${fields.get("SYSTEM") ?? "unknown"}).`,
				);
			}
			if (problem === "no-daemon") {
				throw new Error(
					`Hatchway Sandboxes has no helper for this sandbox's system (${fields.get("SYSTEM") ?? "unknown"}).`,
				);
			}
			if (problem === "no-home") throw new Error("The sandbox didn't say where its home folder is.");
			throw new Error("Couldn't write the door files in the sandbox.");
		}
		if (fields.get("DOOR") !== "ready") {
			const detail = firstLine(answer.stderr);
			throw new Error(`The sandbox's door didn't start${detail === "" ? "." : `: ${detail}`}`);
		}
		if (fields.get("HELPER") === "no") {
			const key = fields.get("SYSTEM");
			const system = SYSTEMS.find((candidate) => candidate.key === key);
			const helper = system === undefined ? undefined : helperOf(system);
			if (helper === undefined) {
				throw new Error(`Hatchway Sandboxes has no helper for this sandbox's system (${key ?? "unknown"}).`);
			}
			let bytes = helperBytes.get(helper.path);
			if (bytes === undefined) {
				bytes = readFileSync(helper.path);
				helperBytes.set(helper.path, bytes);
			}
			await putHelper(box, secret, bytes, context);
		}
	};

	const shared = <T>(
		jobs: Map<string, Promise<T>>,
		box: string,
		start: (context: Context) => Promise<T>,
		slowMessage: string,
	): Promise<T> => {
		const running = jobs.get(box);
		if (running !== undefined) return running;
		const jobContext = withAbortSignal(AbortSignal.timeout(JOB_TIMEOUT_MS), BACKGROUND_CONTEXT);
		const job = start(jobContext)
			.catch((error: unknown) => {
				if (jobContext.abortSignal?.aborted) throw new Error(slowMessage);
				throw error;
			})
			.finally(() => {
				if (jobs.get(box) === job) jobs.delete(box);
			});
		void job.catch(() => {});
		jobs.set(box, job);
		return job;
	};

	const prepare = async (box: string, context: Context): Promise<void> => {
		await awaitWithContext(
			shared(
				preparing,
				box,
				(jobContext) =>
					runPrepare(box, jobContext).then(() => {
						prepared.add(box);
					}),
				"Setting up the sandbox took too long.",
			),
			context,
		);
	};

	const wakeBox = async (box: string, context: Context): Promise<void> => {
		await awaitWithContext(
			shared(waking, box, (jobContext) => hub.wake(box, jobContext), "Waking the sandbox took too long."),
			context,
		);
	};

	const openOnce = async (
		box: string,
		token: string,
		events: TransportEvents,
		context: Context,
	): Promise<Transport> => {
		const secret = secretFor(box);
		const outer = context.abortSignal;
		if (outer?.aborted) throw abortReason(outer);
		let tunnel: Tunnel | undefined;
		let confirmed = false;
		let firstChunk: Uint8Array | undefined;
		const buffered: Uint8Array[] = [];
		let resolveFirst!: () => void;
		let rejectFirst!: (error: unknown) => void;
		const first = new Promise<void>((resolve, reject) => {
			resolveFirst = resolve;
			rejectFirst = reject;
		});
		first.catch(() => {});
		let timer: ReturnType<typeof setTimeout> | undefined;
		let stopCalled = false;
		let closed = false;
		let emitting = false;
		let endReason: string | undefined;
		let resolveEnd!: () => void;
		const endPromise = new Promise<void>((resolve) => {
			resolveEnd = resolve;
		});

		const clearTimer = (): void => {
			if (timer === undefined) return;
			clearTimeout(timer);
			timer = undefined;
		};
		const emitNow = (chunk: Uint8Array): void => {
			if (stopCalled) return;
			try {
				events.data(chunk);
			} catch {
				stopCalled = true;
				clearTimer();
				try {
					events.end("The tunnel failed.");
				} catch {
					// Nothing more to tell.
				}
				resolveEnd();
			}
		};
		const finish = (reason: string): void => {
			if (stopCalled) return;
			stopCalled = true;
			clearTimer();
			try {
				events.end(reason);
			} catch {
				// Nothing more to tell.
			}
			resolveEnd();
		};

		try {
			tunnel = await hub.tunnel(
				box,
				port,
				{
					data(chunk) {
						if (stopCalled) return;
						if (!confirmed) {
							confirmed = true;
							clearTimer();
							firstChunk = chunk;
							resolveFirst();
							return;
						}
						if (!emitting) {
							buffered.push(chunk);
							return;
						}
						emitNow(chunk);
					},
					end(reason) {
						if (stopCalled) return;
						clearTimer();
						if (!confirmed) {
							if (outer?.aborted) rejectFirst(abortReason(outer));
							else
								rejectFirst(
									new TunnelAttemptError(
										new HubError("refused", "The door in the sandbox closed the connection."),
										true,
									),
								);
							return;
						}
						endReason = reason;
						if (emitting) finish(reason);
					},
				},
				context,
			);
		} catch (error) {
			if (outer?.aborted) throw abortReason(outer);
			const final =
				error instanceof Error ? error : new HubError("unreachable", "Couldn't open a tunnel to the sandbox.");
			const retryable = !(error instanceof HubError) || (error.kind !== "signed-out" && error.kind !== "limit");
			throw new TunnelAttemptError(final, retryable);
		}
		if (outer?.aborted) {
			tunnel.close();
			throw abortReason(outer);
		}
		timer = setTimeout(() => {
			if (confirmed) return;
			clearTimer();
			tunnel?.close();
			rejectFirst(new TunnelAttemptError(new HubError("unreachable", "The sandbox's door didn't answer."), false));
		}, FIRST_DATA_TIMEOUT_MS);
		try {
			tunnel.write(Buffer.from(`${secret.value} serve ${token}\n`, "utf8"));
			await first;
		} catch (error) {
			clearTimer();
			tunnel.close();
			throw error;
		}
		clearTimer();
		const transport: Transport = {
			write(data: Uint8Array): void {
				if (closed) return;
				tunnel?.write(data);
			},
			close(): Promise<void> {
				if (!closed) {
					closed = true;
					tunnel?.close();
				}
				return endPromise;
			},
		};
		setImmediate(() => {
			emitting = true;
			if (firstChunk !== undefined) emitNow(firstChunk);
			for (const chunk of buffered.splice(0)) emitNow(chunk);
			if (endReason !== undefined) finish(endReason);
		});
		return transport;
	};

	/** Has `box` up with its door open: refused at once for one deleted or offline, woken when stopped. */
	const ready = async (box: string, context: Context): Promise<void> => {
		let found: Box | undefined;
		let deleted = false;
		try {
			found = await hub.get(box, context);
			deleted = found === undefined;
		} catch (error) {
			if (context.abortSignal?.aborted) throw abortReason(context.abortSignal);
			if (error instanceof HubError && (error.kind === "offline" || error.kind === "signed-out")) throw error;
			// A passing failure of the check leaves the stream to open as it always did.
			found = undefined;
		}
		if (deleted) throw new HubError("not-found", GONE_MESSAGE);
		if (found !== undefined && (found.facts.state === "stopped" || found.facts.state === "starting")) {
			await wakeBox(box, context);
			await prepare(box, context);
		}
		if (!prepared.has(box)) await prepare(box, context);
		readyAt.set(box, Date.now());
	};
	/** When each box was last found ready: a page's many connections ask the hub once. */
	const readyAt = new Map<string, number>();

	/** One try at `order` (door.py's words) for a port through the door; `undefined` when the door itself didn't answer. */
	const portOnce = async (
		box: string,
		order: "port" | "share" | "unshare",
		port_: number,
		events: TunnelEvents,
		context: Context,
	): Promise<Tunnel | undefined> => {
		const answer = Promise.withResolvers<"ok" | "no" | "gone">();
		let head = Buffer.alloc(0);
		let open = false;
		const tunnel = await hub
			.tunnel(
				box,
				port,
				{
					data(chunk) {
						if (open) return events.data(chunk);
						head = Buffer.concat([head, chunk]);
						const end = head.indexOf("\n");
						if (end < 0) return;
						const word = head.subarray(0, end).toString("latin1");
						if (word !== "ok") return answer.resolve(word === "no" ? "no" : "gone");
						open = true;
						answer.resolve("ok");
						const rest = head.subarray(end + 1);
						if (rest.length > 0) events.data(rest);
					},
					end(reason) {
						if (open) events.end(reason);
						else answer.resolve("gone");
					},
				},
				context,
			)
			.catch((error: unknown) => {
				if (context.abortSignal?.aborted) throw abortReason(context.abortSignal);
				if (error instanceof HubError && (error.kind === "signed-out" || error.kind === "limit")) throw error;
				return undefined;
			});
		if (tunnel === undefined) return undefined;
		tunnel.write(Buffer.from(`${secretFor(box).value} ${order} ${port_}\n`, "utf8"));
		const timer = setTimeout(() => answer.resolve("gone"), FIRST_DATA_TIMEOUT_MS);
		const word = await answer.promise;
		clearTimeout(timer);
		if (word === "ok") return tunnel;
		tunnel.close();
		if (word === "no") throw new HubError("refused", `Nothing is listening on port ${port_}.`);
		return undefined;
	};

	const orderPort = async (
		box: string,
		order: "port" | "share" | "unshare",
		wanted: number,
		events: TunnelEvents,
		context: Context,
	): Promise<Tunnel> => {
		if (Date.now() - (readyAt.get(box) ?? 0) > READY_FOR_MS) await ready(box, context);
		const first = await portOnce(box, order, wanted, events, context);
		if (first !== undefined) return first;
		await ready(box, context);
		await prepare(box, context);
		const second = await portOnce(box, order, wanted, events, context);
		if (second === undefined) throw new HubError("unreachable", "The sandbox's door didn't answer.");
		return second;
	};

	return {
		prepare,
		async openPort(box, wanted, events, context) {
			return orderPort(box, "port", wanted, events, context);
		},
		async sharePort(box, wanted, on, context) {
			const tunnel = await orderPort(box, on ? "share" : "unshare", wanted, { data() {}, end() {} }, context);
			tunnel.close();
		},
		async open(box, token, events, context) {
			await ready(box, context);
			let retried = false;
			while (true) {
				try {
					return await openOnce(box, token, events, context);
				} catch (error) {
					if (error instanceof TunnelAttemptError) {
						if (error.retryable && !retried && !context.abortSignal?.aborted) {
							retried = true;
							await prepare(box, context);
							continue;
						}
						throw error.final;
					}
					throw error;
				}
			}
		},
	};
}

class TunnelAttemptError extends Error {
	readonly final: Error;
	readonly retryable: boolean;

	constructor(final: Error, retryable: boolean) {
		super(final.message);
		this.name = "TunnelAttemptError";
		this.final = final;
		this.retryable = retryable;
	}
}

function firstLine(text: string): string {
	for (const line of text.split(/\r?\n/)) {
		const trimmed = line.trim();
		if (trimmed !== "") return trimmed.length > 240 ? `${trimmed.slice(0, 237)}...` : trimmed;
	}
	return "";
}

function abortReason(signal: AbortSignal): unknown {
	return signal.reason ?? new DOMException("The request was stopped.", "AbortError");
}
