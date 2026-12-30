// The post box: a pi-env Transport on one of the account's connected computers, reached only through the hub's
// machine exec. `door/post.py` keeps one detached keeper and one `pi-env serve` per connection there; this side makes
// every send and take with offsets so a repeated or lost-answered call is harmless, with one take always waiting
// (25 s) and writes batched while a send is under way. Nothing is installed on the computer until its first use.

import { createHash, randomBytes } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { awaitWithContext, BACKGROUND_CONTEXT, type Context, withAbortSignal } from "@earendil-works/pi-roam/v1";
import type { PiEnvDaemons, Transport, TransportEvents } from "@earendil-works/pi-roam/v1/server";
import type { ExecAnswer, Hub } from "./hub.ts";
import { HubError } from "./hub-client.ts";

export type PostBoxOptions = {
	readonly hub: Hub;
	readonly daemons: PiEnvDaemons;
	/** The text of door/post.py: the facet reads it with `pluginFile`, which only a plugin's build knows. */
	readonly script: () => string;
};

export type PostBox = {
	/** A pi-env Transport to connected computer `machine`, with `token` as the daemon's token. */
	open(machine: string, token: string, events: TransportEvents, context: Context): Promise<Transport>;
};

const DIR = "$HOME/.hatchway-roam";
const HEREDOC_END = "HATCHWAY_ROAM_POST_PY_7a1c9e";
const MARKER = /^HW_([A-Z_]+)=(.*)$/;
const PREPARE_TIMEOUT_MS = 60_000;
const PUT_TIMEOUT_MS = 60_000;
const SEND_TIMEOUT_MS = 60_000;
const TAKE_WAIT_SECONDS = 25;
const TAKE_TIMEOUT_MS = 35_000;
const END_TIMEOUT_MS = 12_000;
const JOB_TIMEOUT_MS = 240_000;
// Both the hub relay and the agent server cap an exec body at 33 MiB and its output at 8 MiB; 2 MiB helper chunks and
// 512 KiB sends stay far below that, and a take answers at most 1 MiB of raw bytes (about 1.4 MiB of base64 text).
const HELPER_CHUNK = 2 * 1024 * 1024;
const SEND_MAX = 512 * 1024;

type System = {
	readonly key: string;
	readonly platform: "linux" | "darwin";
	readonly arch: "x64" | "arm64";
	readonly uname: readonly string[];
};

const SYSTEMS: readonly System[] = [
	{ key: "linux_x64", platform: "linux", arch: "x64", uname: ["Linux:x86_64", "Linux:amd64"] },
	{ key: "linux_arm64", platform: "linux", arch: "arm64", uname: ["Linux:aarch64", "Linux:arm64"] },
	{ key: "darwin_arm64", platform: "darwin", arch: "arm64", uname: ["Darwin:arm64"] },
	{ key: "darwin_x64", platform: "darwin", arch: "x64", uname: ["Darwin:x86_64"] },
];

type Ready = { readonly helper: string };

/** Makes the post box for one server's lifetime: what it has prepared on each computer stays in this closure. */
export function postBoxOf(options: PostBoxOptions): PostBox {
	const { hub, daemons } = options;
	const prepared = new Map<string, Ready>();
	const preparing = new Map<string, Promise<Ready>>();
	const hashes = new Map<string, string>();
	const helperBytes = new Map<string, Buffer>();
	const scriptText: { value?: string } = {};
	let scriptHash = "";

	const script = (): { readonly body: string; readonly hash: string } => {
		const text = options.script();
		const body = text.endsWith("\n") ? text : `${text}\n`;
		if (scriptText.value === undefined) {
			scriptText.value = body;
			scriptHash = createHash("sha256").update(body).digest("hex");
		}
		return { body, hash: scriptHash };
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
		const digest = createHash("sha256").update(bytes).digest("hex");
		hashes.set(path, digest);
		return digest;
	};

	const helperOf = (system: System): { readonly path: string; readonly hash: string } | undefined => {
		const path = daemons.for({ platform: system.platform, arch: system.arch });
		if (path === undefined) return undefined;
		const hash = sha256Of(path);
		if (hash === undefined) return undefined;
		return { path, hash };
	};

	const helperBytesOf = (path: string): Buffer => {
		let bytes = helperBytes.get(path);
		if (bytes === undefined) {
			bytes = readFileSync(path);
			helperBytes.set(path, bytes);
		}
		return bytes;
	};

	const prepareCommand = (): string => {
		const scriptTextNow = script();
		const lines: string[] = [];
		lines.push("umask 077");
		lines.push(`D="${DIR}"`);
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
		lines.push(
			`PY=$(python3 -c 'import sys; sys.stdout.write("%d.%d" % sys.version_info[:2])' 2>/dev/null) || PY=''`,
		);
		lines.push('if [ -z "$PY" ]; then echo "HW_ERROR=no-python"; exit 0; fi');
		lines.push(
			`if ! python3 -c 'import sys; sys.exit(0 if sys.version_info >= (3,8) else 1)' >/dev/null 2>&1; then echo "HW_ERROR=python-old"; echo "HW_PYTHON=$PY"; exit 0; fi`,
		);
		lines.push('mkdir -p "$D/c" "$D/helpers" 2>/dev/null || { echo "HW_ERROR=write"; exit 0; }');
		lines.push('chmod 700 "$D" "$D/c" "$D/helpers" 2>/dev/null || { echo "HW_ERROR=write"; exit 0; }');
		lines.push("HAVE_SCRIPT=no");
		lines.push('if [ -f "$D/post.py" ]; then');
		lines.push(
			`  SH=$(python3 -c 'import hashlib,sys; sys.stdout.write(hashlib.sha256(open(sys.argv[1],"rb").read()).hexdigest())' "$D/post.py" 2>/dev/null) || SH=""`,
		);
		lines.push(`  if [ "$SH" = "${scriptTextNow.hash}" ]; then HAVE_SCRIPT=yes; fi`);
		lines.push("fi");
		const before = lines.join("\n");
		const after = [
			'if [ -x "$D/helpers/$HASH/pi-env" ]; then HELPER=yes; else HELPER=no; fi',
			'echo "HW_SYSTEM=$KEY"',
			'echo "HW_PYTHON=$PY"',
			'echo "HW_SCRIPT=$HAVE_SCRIPT"',
			'echo "HW_HELPER=$HELPER"',
		].join("\n");
		return `${before}\nif [ "$HAVE_SCRIPT" = no ]; then\ncat > "$D/post.py.new" <<'${HEREDOC_END}'\n${scriptTextNow.body}${HEREDOC_END}\nchmod 600 "$D/post.py.new" && mv "$D/post.py.new" "$D/post.py" || { echo "HW_ERROR=write"; exit 0; }\nfi\n${after}\n`;
	};

	const post = `python3 "${DIR}/post.py"`;

	const delay = async (ms: number, context: Context): Promise<void> => {
		if (context.abortSignal?.aborted) throw abortReason(context.abortSignal);
		await new Promise<void>((resolve) => setTimeout(resolve, ms));
		if (context.abortSignal?.aborted) throw abortReason(context.abortSignal);
	};

	const execOn = async (
		machine: string,
		command: string,
		stdin: Uint8Array | undefined,
		timeoutMs: number,
		context: Context,
		attempts = 3,
	): Promise<ExecAnswer> => {
		let last: unknown;
		for (let attempt = 0; attempt < attempts; attempt += 1) {
			if (context.abortSignal?.aborted) throw abortReason(context.abortSignal);
			try {
				return await hub.machineExec(machine, command, stdin, timeoutMs, context);
			} catch (error) {
				last = error;
				const retryable = error instanceof HubError && error.kind === "unreachable";
				if (!retryable || attempt + 1 >= attempts) throw error;
				await delay(150 * (attempt + 1), context);
			}
		}
		throw last instanceof Error ? last : new Error("The computer didn't answer.");
	};

	const parseObject = (text: string): Record<string, unknown> | undefined => {
		const trimmed = text.trim();
		if (trimmed === "") return undefined;
		try {
			const value = JSON.parse(trimmed) as unknown;
			return isRecord(value) ? value : undefined;
		} catch {
			return undefined;
		}
	};

	const firstLine = (text: string): string => {
		for (const line of text.split(/\r?\n/)) {
			const trimmed = line.trim();
			if (trimmed !== "") return trimmed.length > 240 ? `${trimmed.slice(0, 237)}...` : trimmed;
		}
		return "";
	};

	const uploadHelper = async (machine: string, system: System, hash: string, context: Context): Promise<void> => {
		const helper = helperOf(system);
		if (helper === undefined) {
			throw new Error(`Hatchway Sandboxes has no helper for this computer's system (${system.key}).`);
		}
		const bytes = helperBytesOf(helper.path);
		for (let restart = 0; restart < 2; restart += 1) {
			try {
				for (let offset = 0; offset < bytes.length; offset += HELPER_CHUNK) {
					const chunk = bytes.subarray(offset, Math.min(offset + HELPER_CHUNK, bytes.length));
					const command = `${post} put ${hash} ${offset} ${bytes.length}`;
					const answer = await execOn(
						machine,
						command,
						Buffer.from(chunk.toString("base64"), "utf8"),
						PUT_TIMEOUT_MS,
						context,
					);
					const parsed = parseObject(answer.stdout);
					if (parsed !== undefined && parsed.ok === false) {
						const message = typeof parsed.error === "string" ? parsed.error : "the helper upload failed";
						if (message.includes("missing part") && restart === 0 && offset > 0) throw new MissingPartError();
						throw new Error(`Couldn't upload the helper to the computer: ${message}`);
					}
					if (answer.code !== 0 || parsed === undefined || parsed.ok !== true) {
						const detail = firstLine(answer.stderr) || firstLine(answer.stdout);
						throw new Error(`Couldn't upload the helper to the computer${detail === "" ? "." : `: ${detail}`}`);
					}
					const last = offset + chunk.length >= bytes.length;
					if (last ? parsed.done !== true : parsed.done === true) {
						throw new Error("The helper upload finished at the wrong moment.");
					}
				}
				return;
			} catch (error) {
				if (error instanceof MissingPartError && restart === 0) continue;
				throw error;
			}
		}
	};

	const runPrepare = async (machine: string, context: Context): Promise<Ready> => {
		const answer = await execOn(machine, prepareCommand(), undefined, PREPARE_TIMEOUT_MS, context);
		if (answer.code !== 0) {
			const detail = firstLine(answer.stderr) || firstLine(answer.stdout);
			throw new Error(
				answer.code === null
					? "The computer didn't finish setting up the post box."
					: `Couldn't set up the post box on the computer${detail === "" ? "." : `: ${detail}`}`,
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
				throw new Error("Hatchway Sandboxes needs python3 on this computer, and it doesn't have it.");
			}
			if (problem === "python-old") {
				throw new Error("Hatchway Sandboxes needs Python 3.8 or newer on this computer.");
			}
			if (problem === "system") {
				throw new Error(
					`Hatchway Sandboxes doesn't support this computer's system (${fields.get("SYSTEM") ?? "unknown"}).`,
				);
			}
			if (problem === "no-daemon") {
				throw new Error(
					`Hatchway Sandboxes has no helper for this computer's system (${fields.get("SYSTEM") ?? "unknown"}).`,
				);
			}
			if (problem === "no-home") throw new Error("The computer didn't say where its home folder is.");
			throw new Error("Couldn't write the post box files on the computer.");
		}
		const key = fields.get("SYSTEM");
		const system = SYSTEMS.find((candidate) => candidate.key === key);
		if (system === undefined) throw new Error("The computer didn't say what system it is.");
		const helper = helperOf(system);
		if (helper === undefined) {
			throw new Error(`Hatchway Sandboxes has no helper for this computer's system (${key ?? "unknown"}).`);
		}
		if (fields.get("HELPER") === "no") {
			await uploadHelper(machine, system, helper.hash, context);
		}
		return { helper: helper.hash };
	};

	const shared = <T>(
		jobs: Map<string, Promise<T>>,
		machine: string,
		start: (context: Context) => Promise<T>,
		slowMessage: string,
	): Promise<T> => {
		const running = jobs.get(machine);
		if (running !== undefined) return running;
		const jobContext = withAbortSignal(AbortSignal.timeout(JOB_TIMEOUT_MS), BACKGROUND_CONTEXT);
		const job = start(jobContext)
			.catch((error: unknown) => {
				if (jobContext.abortSignal?.aborted) throw new Error(slowMessage);
				throw error;
			})
			.finally(() => {
				if (jobs.get(machine) === job) jobs.delete(machine);
			});
		void job.catch(() => {});
		jobs.set(machine, job);
		return job;
	};

	const prepare = async (machine: string, context: Context): Promise<Ready> => {
		const ready = prepared.get(machine);
		if (ready !== undefined) return ready;
		let job = preparing.get(machine);
		if (job === undefined) {
			job = shared(
				preparing,
				machine,
				(jobContext) => runPrepare(machine, jobContext),
				"Setting up the computer took too long.",
			);
			const current = job;
			void current
				.then((value) => {
					if (preparing.get(machine) === current) prepared.set(machine, value);
				})
				.catch(() => {});
		}
		return awaitWithContext(job, context);
	};

	const open = async (
		machine: string,
		token: string,
		events: TransportEvents,
		context: Context,
	): Promise<Transport> => {
		const outer = context.abortSignal;
		if (outer?.aborted) throw abortReason(outer);
		const ready = await prepare(machine, context);
		if (outer?.aborted) throw abortReason(outer);
		const id = randomBytes(8).toString("hex");
		const meta = Buffer.from(JSON.stringify({ token, helper: ready.helper }), "utf8").toString("base64");

		let closed = false;
		let ended = false;
		let started = false;
		let firstSendPending = true;
		let sendOffset = 0;
		let takeOffset = 0;
		let sending = false;
		let taking = false;
		const queue: Buffer[] = [];
		let queuedBytes = 0;
		const life = new AbortController();
		let closePromise: Promise<void> | undefined;

		const callContext = (): Context => withAbortSignal(life.signal, BACKGROUND_CONTEXT);

		const invalidateIfMissing = (message: string): void => {
			if (/post\.py|can't open file|No such file|helper is missing|python3/i.test(message)) {
				prepared.delete(machine);
			}
		};

		const finish = (reason: string): void => {
			if (closed || ended) return;
			ended = true;
			invalidateIfMissing(reason);
			try {
				life.abort(new Error(reason));
			} catch {
				// Already stopped.
			}
			try {
				events.end(reason);
			} catch {
				// A listener's failure must not keep the stream open.
			}
		};

		const takeBatch = (max: number): Buffer => {
			const parts: Buffer[] = [];
			let left = max;
			while (left > 0 && queue.length > 0) {
				const head = queue[0];
				if (head === undefined) break;
				if (head.length <= left) {
					parts.push(head);
					queue.shift();
					left -= head.length;
					queuedBytes -= head.length;
				} else {
					parts.push(head.subarray(0, left));
					queue[0] = head.subarray(left);
					queuedBytes -= left;
					left = 0;
				}
			}
			return Buffer.concat(parts);
		};

		const startTakeLoop = (): void => {
			if (taking) return;
			taking = true;
			void (async () => {
				try {
					while (!closed && !ended) {
						const offset = takeOffset;
						const answer = await execOn(
							machine,
							`${post} take ${id} ${offset} ${TAKE_WAIT_SECONDS}`,
							undefined,
							TAKE_TIMEOUT_MS,
							callContext(),
							3,
						);
						if (closed || ended) return;
						const parsed = parseObject(answer.stdout);
						if (parsed !== undefined && parsed.ok === false) {
							finish(typeof parsed.error === "string" ? parsed.error : "The connection ended.");
							return;
						}
						if (answer.code !== 0 || parsed === undefined || parsed.ok !== true) {
							const detail = firstLine(answer.stderr) || firstLine(answer.stdout);
							finish(detail === "" ? "The post box didn't answer." : detail);
							return;
						}
						const returned = typeof parsed.offset === "number" ? parsed.offset : -1;
						if (returned !== offset) {
							finish("The post box lost its place in the stream.");
							return;
						}
						const data = typeof parsed.data === "string" ? Buffer.from(parsed.data, "base64") : Buffer.alloc(0);
						if (data.length > 0) {
							takeOffset += data.length;
							try {
								events.data(data);
							} catch {
								finish("The connection failed.");
								return;
							}
							if (closed || ended) return;
						}
						if (parsed.ended === true && data.length === 0) {
							finish("The connection on the computer ended.");
							return;
						}
					}
				} catch (error) {
					if (!closed && !ended) finish(errorText(error));
				} finally {
					taking = false;
				}
			})();
		};

		const pumpSends = (): void => {
			if (sending || closed || ended) return;
			sending = true;
			void (async () => {
				try {
					while (!closed && !ended && queuedBytes > 0) {
						const batch = takeBatch(SEND_MAX);
						if (batch.length === 0) break;
						const offset = sendOffset;
						const withMeta = firstSendPending;
						const command = `${post} send ${id} ${offset}${withMeta ? ` '${meta}'` : ""}`;
						const answer = await execOn(
							machine,
							command,
							Buffer.from(batch.toString("base64"), "utf8"),
							SEND_TIMEOUT_MS,
							callContext(),
							4,
						);
						if (closed || ended) return;
						const parsed = parseObject(answer.stdout);
						if (parsed !== undefined && parsed.ok === false) {
							finish(typeof parsed.error === "string" ? parsed.error : "The post box didn't take the data.");
							return;
						}
						if (answer.code !== 0 || parsed === undefined || parsed.ok !== true) {
							const detail = firstLine(answer.stderr) || firstLine(answer.stdout);
							finish(detail === "" ? "The post box didn't take the data." : detail);
							return;
						}
						sendOffset += batch.length;
						if (withMeta) {
							firstSendPending = false;
							startTakeLoop();
						}
					}
				} catch (error) {
					if (!closed && !ended) finish(errorText(error));
				} finally {
					sending = false;
					if (!closed && !ended && queuedBytes > 0) pumpSends();
				}
			})();
		};

		const endKeeper = async (): Promise<void> => {
			const timeout = AbortSignal.timeout(END_TIMEOUT_MS + 2000);
			const endContext = withAbortSignal(timeout, BACKGROUND_CONTEXT);
			try {
				await hub.machineExec(machine, `${post} end ${id}`, undefined, END_TIMEOUT_MS, endContext);
			} catch {
				// Best effort: the keeper also ends by itself when nobody calls for 90 s.
			}
		};

		const close = (): Promise<void> => {
			if (closePromise !== undefined) return closePromise;
			closePromise = (async () => {
				closed = true;
				ended = true;
				outer?.removeEventListener("abort", onOuterAbort);
				try {
					life.abort(new Error("The connection was stopped."));
				} catch {
					// Already stopped.
				}
				queue.length = 0;
				queuedBytes = 0;
				if (started) await endKeeper();
			})();
			return closePromise;
		};

		const onOuterAbort = (): void => {
			void close();
		};
		outer?.addEventListener("abort", onOuterAbort, { once: true });

		const transport: Transport = {
			write(data: Uint8Array) {
				if (closed || ended || data.byteLength === 0) return;
				const copy = Buffer.from(data);
				queue.push(copy);
				queuedBytes += copy.length;
				if (!started) {
					started = true;
					pumpSends();
				} else if (!sending) {
					pumpSends();
				}
			},
			close,
		};
		return transport;
	};

	return { open };
}

class MissingPartError extends Error {
	constructor() {
		super("missing part");
		this.name = "MissingPartError";
	}
}

function errorText(error: unknown): string {
	if (error instanceof Error && error.message !== "") return error.message;
	if (typeof error === "string" && error !== "") return error;
	return "The connection on the computer failed.";
}

function abortReason(signal: AbortSignal): unknown {
	return signal.reason ?? new DOMException("The request was stopped.", "AbortError");
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
