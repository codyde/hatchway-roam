// A real local hub for tests: an HTTP server with the handful of /api routes this plugin uses, a WebSocket tunnel that
// dials real local ports, and in-memory boxes whose `exec` runs for real on this machine in a temporary home folder.
// Switches and counters let tests make the hub fail the ways the real one can (an offline runner, limits, creates that
// answer late or drop their answer).
//
// Used by the other agents' tests too, so its interface stays small: `fakeHub()` gives `url`, `token`, `config` (a
// hub.json for `hubClient`), `faults`, `counts`, `boxes`, `home`, `tunnels()` and `close()`. A box whose state is set to
// `stopped` hangs tunnel requests until it is started again, as a cold-stopped box does.

import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { type AddressInfo, connect, createServer as createTcpServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Duplex } from "node:stream";

/** Failure switches; change them while the server runs. */
export type FakeFaults = {
	/** Box operations answer 503 runner_offline. */
	offline: boolean;
	/** Each new create answers 202 {"pending":true} this many times before it makes the box. */
	createPending: number;
	/** The next create makes its box and then drops the connection without answering. */
	createDrops: number;
	/** How long a create takes before it answers. */
	createDelayMs: number;
	/** How many requests still answer 429. */
	limit: number;
	/** DELETE with trash=1 answers 409 trash_unsupported (the box stays). */
	trashUnsupported: boolean;
	/** Machine relay calls answer 503 "machine is not connected". */
	machineOffline: boolean;
	/** The next N machine exec requests run and then drop the connection without answering. */
	machineDrops: number;
	/** Workspace routes answer 404 workspaces_disabled, as a hub with workspaces off does. */
	workspacesDisabled: boolean;
};

/** Request and operation counters, live. */
export type FakeCounts = {
	requests: number;
	creates: number;
	gets: number;
	execs: number;
	naps: number;
	starts: number;
	resumes: number;
	removes: number;
	tunnelsOpened: number;
	tunnelsClosed: number;
	tunnelsRefused: number;
	machineExecs: number;
	exposuresCreated: number;
	exposuresChanged: number;
	exposuresRemoved: number;
	workspaceSandboxes: number;
	workspaceRefreshes: number;
};

/** One public exposure of a box's port, as the hub keeps it. */
export type FakeExposure = {
	readonly id: string;
	readonly name: string;
	readonly hostname: string;
	readonly url: string | null;
	port: number;
	visibility: "public" | "private";
	readonly boxId: string;
	readonly boxName: string;
};

export type FakeBox = {
	readonly id: string;
	readonly name: string;
	/** The box's HOME folder on this machine; exec and the pi-env daemon see it as `~`. */
	readonly home: string;
	state: "running" | "suspended" | "stopped" | "error";
	readonly vcpus: number;
	readonly memMib: number;
	readonly runner: string;
	readonly provider: "hatchway" | "railway";
	/** The workspace this box is a copy of, if any. */
	readonly workspace: string | null;
};

/** One of the account's connected computers; machine exec runs for real with `home` as HOME. */
export type FakeMachine = {
	readonly id: string;
	readonly name: string;
	readonly platform: string;
	readonly version: string;
	status: string;
	readonly kind: string;
	readonly boxId: string | null;
	/** The machine's HOME folder on this machine. */
	readonly home: string;
};

/** The Railway link the hub reports and checks on a Railway create. */
export type FakeGateway = {
	models: Record<string, unknown>[];
	readonly asked: { readonly model: string; readonly body: Record<string, unknown>; readonly headers: string[] }[];
	refusal: { readonly status: number; readonly message: string } | undefined;
	/** Answers whose caller left before their end. */
	stopped: number;
};

export type FakeRailway = {
	configured: boolean;
	connected: boolean;
	status: string;
	name: string;
	email: string;
};

/** One of the account's workspaces: its template's standing and the notes a sandbox of it starts with. */
export type FakeWorkspace = {
	readonly id: string;
	name: string;
	description: string;
	readonly repo: string;
	repos: readonly string[];
	readonly repoDir: string;
	/** Written to `/root/work/AGENTS.md` of every sandbox of this workspace. */
	notes: string;
	/** Written to the repository's own `AGENTS.md` in every sandbox of this workspace. */
	agents: string;
	state: "provisioning" | "ready" | "refreshing" | "error" | "deleting";
	error: string | null;
	step: string | null;
	behind: number | null;
	rebuildNeeded: boolean;
	readonly vcpus: number;
	readonly memMib: number;
	readonly diskMib: number;
	/** When the template was built (Unix seconds); `null` while there is no finished template. */
	builtAt: number | null;
	commit: string | null;
	/** Why the fast-forward to the newest commit fails for new sandboxes; `null` when it works. */
	syncError: string | null;
};

export type FakeWorkspaceOptions = {
	readonly id?: string;
	readonly name?: string;
	readonly description?: string;
	readonly repo?: string;
	readonly repos?: readonly string[];
	readonly state?: FakeWorkspace["state"];
	readonly builtAt?: number | null;
	readonly commit?: string | null;
	readonly notes?: string;
	readonly agents?: string;
	readonly syncError?: string | null;
	readonly behind?: number | null;
	readonly rebuildNeeded?: boolean;
	readonly vcpus?: number;
	readonly memMib?: number;
	readonly diskMib?: number;
};

export type FakeMachineOptions = {
	readonly id?: string;
	readonly name?: string;
	readonly platform?: string;
	readonly version?: string;
	readonly status?: string;
	readonly kind?: string;
	readonly boxId?: string | null;
};

/** A create request's parsed body, kept so tests can check what went over the wire. */
export type FakeCreateBody = Record<string, unknown>;

export type FakeHubOptions = {
	/** Folder for box homes and hub.json; a new temporary folder by default, removed on close. */
	readonly root?: string;
	/** Bearer token the server accepts; "test-token" by default. */
	readonly token?: string;
	/** Extra environment merged into every exec (PATH overrides work here). */
	readonly execEnv?: Record<string, string>;
};

export type FakeHub = {
	readonly url: string;
	readonly token: string;
	/** Path of a hub.json signed in to this hub, for `hubClient({ config })`. */
	readonly config: string;
	readonly faults: FakeFaults;
	readonly counts: FakeCounts;
	/** Extra environment merged into every exec; assign entries to change them. */
	readonly execEnv: Record<string, string>;
	readonly boxes: ReadonlyMap<string, FakeBox>;
	/** The parsed bodies of every create request, in order. */
	readonly createBodies: readonly FakeCreateBody[];
	/** The Railway link state; change its fields while the hub runs. */
	readonly railway: FakeRailway;
	/** The account's connected computers, by id. */
	readonly machines: ReadonlyMap<string, FakeMachine>;
	/** Adds a connected computer to the account; its home is a fresh temp folder. */
	addMachine(options?: FakeMachineOptions): FakeMachine;
	/** The account's workspaces, by id. */
	readonly workspaces: ReadonlyMap<string, FakeWorkspace>;
	/** Adds a workspace to the account; ready with a finished template unless told otherwise. */
	addWorkspace(options?: FakeWorkspaceOptions): FakeWorkspace;
	/** A box's home folder, by id or name. */
	home(box: string): string | undefined;
	/** Tunnels open right now. */
	tunnels(): number;
	/** The exposures the hub keeps, by id. */
	readonly exposures: ReadonlyMap<string, FakeExposure>;
	/** How many exposure names to refuse as taken. */
	readonly names: { refuse: number };
	/** The model gateway: its list, what a completion asked for, and the word it answers with (or a refusal). */
	readonly gateway: FakeGateway;
	/** Sandboxes that are a workspace's template, by name. */
	readonly templates: Map<string, string>;
	close(): Promise<void>;
};

const RUNNER = "test-runner";
const MAX_TUNNEL_FRAME = 4 * 1024 * 1024;
const DEFAULT_MAX_OUTPUT = 64 * 1024;
const MACHINE_DEFAULT_OUTPUT = 1024 * 1024;
const MACHINE_MAX_OUTPUT = 8 * 1024 * 1024;
/** The port door.ts asks for in a sandbox; each fake box gets a free local port mapped in its place. */
const DOOR_PORT = 47600;
const claimedPorts = new Set<number>();

async function freeLoopbackPort(): Promise<number> {
	for (let attempt = 0; attempt < 100; attempt += 1) {
		const server = createTcpServer();
		await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
		const port = (server.address() as AddressInfo).port;
		await new Promise<void>((resolve) => server.close(() => resolve()));
		if (!claimedPorts.has(port)) {
			claimedPorts.add(port);
			return port;
		}
	}
	throw new Error("fake hub: no free loopback port for a door");
}

type Idempotent =
	| { readonly state: "pending"; left: number; readonly hash: string }
	| { readonly state: "inflight"; readonly hash: string }
	| { readonly state: "done"; readonly hash: string; readonly status: number; readonly body: string };

type Tunnel = {
	readonly box: string;
	readonly client: Socket;
	readonly target: Socket;
	closed: boolean;
	halfClosed: boolean;
	pending: Buffer;
	fragments: Buffer[];
	fragmentBytes: number;
	fragmentOpcode: number | undefined;
};

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Starts a fake hub on a random local port. */
export async function fakeHub(options: FakeHubOptions = {}): Promise<FakeHub> {
	const ownRoot = options.root === undefined;
	const root = options.root ?? mkdtempSync(join(tmpdir(), "hatchway-fake-"));
	mkdirSync(root, { recursive: true });
	const token = options.token ?? "test-token";
	const boxes = new Map<string, FakeBox>();
	const machines = new Map<string, FakeMachine>();
	const workspaces = new Map<string, FakeWorkspace>();
	const railway: FakeRailway = {
		configured: true,
		connected: false,
		status: "ok",
		name: "Cody",
		email: "cody@example.com",
	};
	const createBodies: FakeCreateBody[] = [];
	const doorPorts = new Map<string, number>();
	const idempotent = new Map<string, Idempotent>();
	const openTunnels = new Set<Tunnel>();
	const hanging = new Set<Socket>();
	const children = new Set<() => void>();
	/** How many exposure names to refuse as taken. */
	const names = { refuse: 0 };
	const templates = new Map<string, string>();
	const gateway: FakeGateway = { models: [], asked: [], refusal: undefined, stopped: 0 };
	const exposures = new Map<string, FakeExposure>();
	const exposureKeys = new Map<string, { readonly hash: string; readonly status: number; readonly body: string }>();
	let nextExposure = 0;
	const faults: FakeFaults = {
		offline: false,
		createPending: 0,
		createDrops: 0,
		createDelayMs: 0,
		limit: 0,
		trashUnsupported: false,
		machineOffline: false,
		machineDrops: 0,
		workspacesDisabled: false,
	};
	const counts: FakeCounts = {
		requests: 0,
		creates: 0,
		gets: 0,
		execs: 0,
		naps: 0,
		starts: 0,
		resumes: 0,
		removes: 0,
		tunnelsOpened: 0,
		tunnelsClosed: 0,
		tunnelsRefused: 0,
		machineExecs: 0,
		exposuresCreated: 0,
		exposuresChanged: 0,
		exposuresRemoved: 0,
		workspaceSandboxes: 0,
		workspaceRefreshes: 0,
	};
	const execEnv: Record<string, string> = { ...(options.execEnv ?? {}) };
	let nextBox = 0;
	let nextMachine = 0;
	let nextWorkspace = 0;

	const findBox = (ref: string): FakeBox | undefined => {
		const byId = boxes.get(ref);
		if (byId !== undefined) return byId;
		for (const box of boxes.values()) if (box.name === ref) return box;
		return undefined;
	};

	const boxJson = (box: FakeBox) => ({
		id: box.id,
		name: box.name,
		display_name: box.name,
		state: box.state,
		vcpus: box.vcpus,
		mem_mib: box.memMib,
		ephemeral: false,
		runner: box.runner,
		runner_name: box.name,
		runner_offline_since: null,
		unavailable: false,
		trash: true,
		provider: box.provider,
		workspace: templates.has(box.name) ? { name: templates.get(box.name), role: "template" } : null,
	});

	const sendJson = (res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) => {
		const text = JSON.stringify(body);
		res.writeHead(status, {
			"content-type": "application/json",
			"content-length": Buffer.byteLength(text),
			...headers,
		});
		res.end(text);
	};

	const apiError = (
		res: ServerResponse,
		status: number,
		error: string,
		code?: string,
		extra: Record<string, unknown> = {},
		headers: Record<string, string> = {},
	) => sendJson(res, status, { error, ...(code === undefined ? {} : { code }), ...extra }, headers);

	const offlineError = (res: ServerResponse, ref: string) =>
		apiError(
			res,
			503,
			`box "${ref}" is on runner "${RUNNER}", which is offline`,
			"runner_offline",
			{
				runner: RUNNER,
				offline_since: 1,
			},
			{ "retry-after": "30" },
		);

	const notFound = (res: ServerResponse, ref: string) =>
		apiError(res, 404, `no such box: ${ref}`, "box_not_found", { box: ref });

	const readBody = async (req: IncomingMessage): Promise<Buffer> => {
		const chunks: Buffer[] = [];
		for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
		return Buffer.concat(chunks);
	};

	const createBox = (body: Record<string, unknown>): FakeBox => {
		nextBox += 1;
		const id = `bx-${nextBox}`;
		const name = typeof body.name === "string" && body.name.trim() !== "" ? body.name.trim() : `sandbox-${nextBox}`;
		const home = join(root, "boxes", id);
		mkdirSync(home, { recursive: true });
		const box: FakeBox = {
			id,
			name,
			home,
			state: "running",
			vcpus: typeof body.vcpus === "number" ? body.vcpus : 2,
			memMib: typeof body.mem_mib === "number" ? body.mem_mib : 4096,
			runner: RUNNER,
			provider: body.provider === "railway" ? "railway" : "hatchway",
			workspace: typeof body.workspace === "string" ? body.workspace : null,
		};
		boxes.set(id, box);
		counts.creates += 1;
		return box;
	};

	const addMachine = (options: FakeMachineOptions = {}): FakeMachine => {
		nextMachine += 1;
		const id = options.id ?? `m-${nextMachine}`;
		const home = join(root, "machines", id);
		mkdirSync(home, { recursive: true });
		const machine: FakeMachine = {
			id,
			name: options.name ?? id,
			platform: options.platform ?? "linux",
			version: options.version ?? "1.0.0",
			status: options.status ?? "ready",
			kind: options.kind ?? "computer",
			boxId: options.boxId ?? null,
			home,
		};
		machines.set(id, machine);
		return machine;
	};

	const addWorkspace = (options: FakeWorkspaceOptions = {}): FakeWorkspace => {
		nextWorkspace += 1;
		const id = options.id ?? `ws-${nextWorkspace}`;
		const repo = options.repo ?? "codyde/railgate";
		const repoName = repo.split("/").pop() ?? repo;
		const state = options.state ?? "ready";
		const workspace: FakeWorkspace = {
			id,
			name: options.name ?? repoName,
			description: options.description ?? "",
			repo,
			repos: options.repos ?? [repo],
			repoDir: `/root/work/${repoName}`,
			notes: options.notes ?? "",
			agents: options.agents ?? "",
			state,
			error: null,
			step: state === "provisioning" ? "clone" : null,
			behind: options.behind ?? null,
			rebuildNeeded: options.rebuildNeeded ?? false,
			vcpus: options.vcpus ?? 4,
			memMib: options.memMib ?? 8192,
			diskMib: options.diskMib ?? 32768,
			builtAt:
				options.builtAt === undefined
					? state === "provisioning" || state === "error"
						? null
						: 1_700_000_000
					: options.builtAt,
			commit: options.commit === undefined ? "abc1234" : options.commit,
			syncError: options.syncError ?? null,
		};
		workspaces.set(id, workspace);
		return workspace;
	};

	const writeAnswer = (res: ServerResponse, status: number, body: string) => {
		res.writeHead(status, { "content-type": "application/json", "content-length": Buffer.byteLength(body) });
		res.end(body);
	};

	const handleCreate = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
		const raw = await readBody(req);
		const keyHeader = req.headers["idempotency-key"];
		const key = Array.isArray(keyHeader) ? keyHeader[0] : keyHeader;
		const hash = createHash("sha256").update(raw).digest("hex");
		let parsed: Record<string, unknown> = {};
		if (raw.length > 0) {
			try {
				const value = JSON.parse(raw.toString("utf8")) as unknown;
				if (typeof value === "object" && value !== null) parsed = value as Record<string, unknown>;
			} catch {
				apiError(res, 400, "invalid JSON body");
				return;
			}
		}
		createBodies.push(parsed);
		const provider = parsed.provider;
		if (provider !== undefined && provider !== null && provider !== "hatchway" && provider !== "railway") {
			apiError(res, 400, 'provider must be "hatchway" or "railway"');
			return;
		}
		if (provider === "railway") {
			if (!railway.configured) {
				apiError(res, 404, "Railway sandboxes are not enabled on this hub", "railway_not_configured");
				return;
			}
			if (!railway.connected || railway.status === "expired") {
				apiError(
					res,
					409,
					"connect a Railway account before choosing Railway as the sandbox provider",
					"railway_not_connected",
				);
				return;
			}
		}
		if (faults.offline) {
			apiError(
				res,
				503,
				`runner "${RUNNER}" is offline`,
				"runner_offline",
				{ runner: RUNNER, offline_since: 1 },
				{ "retry-after": "30" },
			);
			return;
		}
		const finish = async () => {
			if (faults.createDelayMs > 0) await sleep(faults.createDelayMs);
			const box = createBox(parsed);
			return { status: 201, body: JSON.stringify(boxJson(box)) };
		};
		if (key === undefined || key === "") {
			const answer = await finish();
			writeAnswer(res, answer.status, answer.body);
			return;
		}
		let entry = idempotent.get(key);
		if (entry !== undefined && entry.hash !== hash) {
			apiError(res, 422, "idempotency key reused with a different request", "idempotency_mismatch");
			return;
		}
		if (entry === undefined) {
			entry = { state: "pending", left: faults.createPending, hash };
			idempotent.set(key, entry);
		}
		if (entry.state === "done") {
			writeAnswer(res, entry.status, entry.body);
			return;
		}
		if (entry.state === "inflight") {
			sendJson(res, 202, { pending: true }, { "retry-after": "2" });
			return;
		}
		if (entry.left > 0) {
			entry.left -= 1;
			sendJson(res, 202, { pending: true }, { "retry-after": "2" });
			return;
		}
		idempotent.set(key, { state: "inflight", hash });
		const answer = await finish();
		idempotent.set(key, { ...answer, state: "done", hash });
		if (faults.createDrops > 0) {
			faults.createDrops -= 1;
			req.socket.destroy();
			return;
		}
		writeAnswer(res, answer.status, answer.body);
	};

	const handleExec = async (box: FakeBox, req: IncomingMessage, res: ServerResponse): Promise<void> => {
		const raw = await readBody(req);
		let body: {
			command?: string | string[];
			stdin_b64?: string;
			timeout_ms?: number;
			cwd?: string;
			env?: Record<string, string>;
			max_output_bytes?: number;
		};
		try {
			body = JSON.parse(raw.toString("utf8")) as typeof body;
		} catch {
			apiError(res, 400, "invalid JSON body");
			return;
		}
		if (box.state === "suspended" || box.state === "stopped") box.state = "running";
		counts.execs += 1;
		const command = body.command;
		if (
			command === undefined ||
			(typeof command === "string" && command.trim() === "") ||
			(Array.isArray(command) && command.length === 0)
		) {
			apiError(res, 400, "empty command");
			return;
		}
		const mapRoot = (text: string) =>
			text.replace(/(^|[^A-Za-z0-9_.-])\/root(?=$|[^A-Za-z0-9_.-])/g, (_all, pre: string) => pre + box.home);
		let shellCommand = typeof command === "string" ? mapRoot(command) : undefined;
		if (shellCommand?.includes(`--port ${DOOR_PORT}`)) {
			let doorPort = doorPorts.get(box.id);
			if (doorPort === undefined) {
				doorPort = await freeLoopbackPort();
				doorPorts.set(box.id, doorPort);
			}
			shellCommand = shellCommand.split(`--port ${DOOR_PORT}`).join(`--port ${doorPort}`);
		}
		const program = typeof command === "string" ? "/bin/sh" : command[0];
		const args = typeof command === "string" ? ["-c", shellCommand ?? mapRoot(command)] : command.slice(1);
		const cwd = body.cwd === undefined ? box.home : mapRoot(body.cwd);
		const env: Record<string, string> = {};
		for (const [name, value] of Object.entries(process.env)) if (value !== undefined) env[name] = value;
		Object.assign(env, execEnv, body.env ?? {}, { HOME: box.home });
		const stdin = body.stdin_b64 === undefined ? Buffer.alloc(0) : Buffer.from(body.stdin_b64, "base64");
		const timeoutMs = body.timeout_ms ?? 120_000;
		const maxOutput = Math.min(body.max_output_bytes ?? DEFAULT_MAX_OUTPUT, 1024 * 1024);
		const started = Date.now();
		const result = await new Promise<{
			exit_code: number | null;
			signal: number | null;
			timed_out: boolean;
			stdout: string;
			stderr: string;
			stdout_bytes: number;
			stderr_bytes: number;
			stdout_truncated: boolean;
			stderr_truncated: boolean;
		}>((resolve) => {
			const child = spawn(program, args, {
				cwd,
				env,
				stdio: ["pipe", "pipe", "pipe"],
				detached: process.platform !== "win32",
			});
			let stdout: Buffer = Buffer.alloc(0);
			let stderr: Buffer = Buffer.alloc(0);
			let stdoutBytes = 0;
			let stderrBytes = 0;
			let timedOut = false;
			let done = false;
			const kill = () => killTree(child.pid);
			const timer = setTimeout(() => {
				timedOut = true;
				kill();
			}, timeoutMs);
			const keep = (current: Buffer, chunk: Buffer): Buffer => Buffer.concat([current, chunk]).subarray(-maxOutput);
			child.stdout.on("data", (chunk: Buffer) => {
				stdoutBytes += chunk.length;
				stdout = keep(stdout, chunk);
			});
			child.stderr.on("data", (chunk: Buffer) => {
				stderrBytes += chunk.length;
				stderr = keep(stderr, chunk);
			});
			const cleanup = () => {
				clearTimeout(timer);
				children.delete(kill);
			};
			children.add(kill);
			child.on("error", (error: Error) => {
				if (done) return;
				done = true;
				cleanup();
				stderr = keep(stderr, Buffer.from(error.message));
				resolve({
					exit_code: null,
					signal: null,
					timed_out: timedOut,
					stdout: "",
					stderr: stderr.toString("utf8"),
					stdout_bytes: 0,
					stderr_bytes: stderrBytes,
					stdout_truncated: false,
					stderr_truncated: false,
				});
			});
			child.on("close", (code: number | null, signal: NodeJS.Signals | null) => {
				if (done) return;
				done = true;
				cleanup();
				resolve({
					exit_code: signal === null ? code : null,
					signal: signal === null ? null : sigNumber(signal),
					timed_out: timedOut,
					stdout: stdout.toString("utf8"),
					stderr: stderr.toString("utf8"),
					stdout_bytes: stdoutBytes,
					stderr_bytes: stderrBytes,
					stdout_truncated: stdoutBytes > maxOutput,
					stderr_truncated: stderrBytes > maxOutput,
				});
			});
			child.stdin.on("error", () => {});
			child.stdin.end(stdin);
		});
		if (res.destroyed) return;
		sendJson(res, 200, { ...result, duration_ms: Date.now() - started });
	};

	const handleMachineExec = async (machine: FakeMachine, req: IncomingMessage, res: ServerResponse): Promise<void> => {
		const raw = await readBody(req);
		let body: {
			command?: string;
			stdin_b64?: string;
			timeout_ms?: number;
			max_output_bytes?: number;
		};
		try {
			body = JSON.parse(raw.toString("utf8")) as typeof body;
		} catch {
			apiError(res, 400, "invalid JSON body");
			return;
		}
		if (typeof body.command !== "string" || body.command.trim() === "") {
			apiError(res, 400, "command is empty");
			return;
		}
		counts.machineExecs += 1;
		const command = body.command;
		const stdin = body.stdin_b64 === undefined ? Buffer.alloc(0) : Buffer.from(body.stdin_b64, "base64");
		const timeoutMs = Math.max(1, body.timeout_ms ?? 60_000);
		const maxOutput = Math.min(body.max_output_bytes ?? MACHINE_DEFAULT_OUTPUT, MACHINE_MAX_OUTPUT);
		const started = Date.now();
		const env: Record<string, string> = {};
		for (const [name, value] of Object.entries(process.env)) if (value !== undefined) env[name] = value;
		Object.assign(env, execEnv, { HOME: machine.home });
		const result = await new Promise<{
			exit_code: number | null;
			signal: number | null;
			timed_out: boolean;
			stdout: string;
			stderr: string;
			truncated: boolean;
		}>((resolve) => {
			const child = spawn("/bin/sh", ["-c", command], {
				cwd: machine.home,
				env,
				stdio: ["pipe", "pipe", "pipe"],
				detached: process.platform !== "win32",
			});
			let stdout: Buffer = Buffer.alloc(0);
			let stderr: Buffer = Buffer.alloc(0);
			let stdoutTruncated = false;
			let stderrTruncated = false;
			let timedOut = false;
			let done = false;
			const keep = (parts: Buffer[], chunk: Buffer, total: number, setTruncated: (v: boolean) => void): Buffer => {
				const room = Math.max(0, maxOutput - total);
				if (chunk.length > room) setTruncated(true);
				if (room > 0) parts.push(chunk.subarray(0, room));
				return Buffer.concat(parts);
			};
			const outParts: Buffer[] = [];
			const errParts: Buffer[] = [];
			let outTotal = 0;
			let errTotal = 0;
			const kill = () => killTree(child.pid);
			const timer = setTimeout(() => {
				timedOut = true;
				kill();
			}, timeoutMs);
			const cleanup = () => {
				clearTimeout(timer);
				children.delete(kill);
			};
			children.add(kill);
			child.stdout.on("data", (chunk: Buffer) => {
				stdout = keep(outParts, chunk, outTotal, (v) => {
					stdoutTruncated = v;
				});
				outTotal += chunk.length;
			});
			child.stderr.on("data", (chunk: Buffer) => {
				stderr = keep(errParts, chunk, errTotal, (v) => {
					stderrTruncated = v;
				});
				errTotal += chunk.length;
			});
			child.on("error", (error: Error) => {
				if (done) return;
				done = true;
				cleanup();
				resolve({
					exit_code: null,
					signal: null,
					timed_out: timedOut,
					stdout: "",
					stderr: error.message,
					truncated: false,
				});
			});
			child.on("close", (code: number | null, signal: NodeJS.Signals | null) => {
				if (done) return;
				done = true;
				cleanup();
				resolve({
					exit_code: timedOut || signal !== null ? null : code,
					signal: signal === null ? null : sigNumber(signal),
					timed_out: timedOut,
					stdout: stdout.toString("utf8"),
					stderr: stderr.toString("utf8"),
					truncated: stdoutTruncated || stderrTruncated,
				});
			});
			child.stdin.on("error", () => {});
			child.stdin.end(stdin);
		});
		if (res.destroyed) return;
		if (faults.machineDrops > 0) {
			faults.machineDrops -= 1;
			req.socket.destroy();
			return;
		}
		sendJson(res, 200, { ...result, duration_ms: Date.now() - started });
	};

	const findWorkspace = (ref: string): FakeWorkspace | undefined => {
		const byId = workspaces.get(ref);
		if (byId !== undefined) return byId;
		for (const workspace of workspaces.values()) if (workspace.name === ref) return workspace;
		return undefined;
	};

	const workspaceJson = (ws: FakeWorkspace) => {
		const count = [...boxes.values()].filter((box) => box.workspace === ws.id).length;
		return {
			id: ws.id,
			name: ws.name,
			description: ws.description,
			repo: ws.repo,
			repo_url: `https://github.com/${ws.repo}.git`,
			ref: null,
			default_branch: "main",
			repos: ws.repos.map((repo, at) => ({
				repo,
				repo_url: `https://github.com/${repo}.git`,
				ref: null,
				default_branch: "main",
				dir: at === 0 ? ws.repoDir : `/root/work/${repo.split("/").pop() ?? repo}`,
				primary: at === 0,
				in_template: ws.builtAt !== null,
				commit: at === 0 ? ws.commit : null,
				behind: at === 0 ? ws.behind : null,
			})),
			repos_pending: false,
			auto_refresh: "off",
			next_auto_refresh: null,
			rebuild_needed: ws.rebuildNeeded,
			behind: ws.behind,
			behind_checked_at: null,
			prompt: "",
			setup_set: false,
			model: "deepseek/deepseek-v4.1-flash",
			vcpus: ws.vcpus,
			mem_mib: ws.memMib,
			disk_mib: ws.diskMib,
			agent_timeout_secs: 2700,
			setup_timeout_secs: 1800,
			github_token_set: false,
			state: ws.state,
			error: ws.error,
			step: ws.step,
			provision: [],
			template:
				ws.builtAt === null
					? null
					: {
							box: `ws-${ws.name}-template`,
							box_id: `vm-t-${ws.id}`,
							runner: RUNNER,
							built_at: ws.builtAt,
							commit: ws.commit,
						},
			railway: { status: "none" },
			ready: ws.builtAt !== null,
			repo_dir: ws.repoDir,
			notes_path: "/root/work/AGENTS.md",
			sandboxes: count,
			created_at: 1,
			updated_at: 2,
		};
	};

	const handleWorkspaceSandbox = async (
		ws: FakeWorkspace,
		req: IncomingMessage,
		res: ServerResponse,
	): Promise<void> => {
		const raw = await readBody(req);
		const keyHeader = req.headers["idempotency-key"];
		const key = Array.isArray(keyHeader) ? keyHeader[0] : keyHeader;
		const hash = createHash("sha256").update(raw).digest("hex");
		let parsed: Record<string, unknown> = {};
		if (raw.length > 0) {
			try {
				const value = JSON.parse(raw.toString("utf8")) as unknown;
				if (typeof value === "object" && value !== null) parsed = value as Record<string, unknown>;
			} catch {
				apiError(res, 400, "invalid JSON body");
				return;
			}
		}
		if (parsed.provider !== undefined && parsed.provider !== null && parsed.provider !== "hatchway") {
			apiError(res, 409, "workspace sandboxes are made at Hatchway only");
			return;
		}
		if (faults.offline) {
			apiError(
				res,
				503,
				`runner "${RUNNER}" is offline`,
				"runner_offline",
				{ runner: RUNNER, offline_since: 1 },
				{ "retry-after": "30" },
			);
			return;
		}
		const finish = async (): Promise<{ status: number; body: string } | { error: true }> => {
			if (ws.state === "deleting") {
				apiError(res, 409, "this workspace is being deleted");
				return { error: true };
			}
			if (ws.builtAt === null) {
				apiError(
					res,
					409,
					`workspace "${ws.name}" has no finished template yet; wait for its build or refresh it`,
					"workspace_not_ready",
				);
				return { error: true };
			}
			if (faults.createDelayMs > 0) await sleep(faults.createDelayMs);
			counts.workspaceSandboxes += 1;
			const name =
				typeof parsed.name === "string" && parsed.name.trim() !== ""
					? parsed.name.trim()
					: `${ws.name}-${String(counts.workspaceSandboxes).padStart(4, "0")}`;
			const box = createBox({
				name,
				vcpus: ws.vcpus,
				mem_mib: ws.memMib,
				workspace: ws.id,
			});
			const repoDir = join(box.home, ws.repoDir.replace(/^\/root\/?/, ""));
			mkdirSync(repoDir, { recursive: true });
			if (ws.notes !== "") writeFileSync(join(box.home, "work", "AGENTS.md"), ws.notes);
			if (ws.agents !== "") writeFileSync(join(repoDir, "AGENTS.md"), ws.agents);
			return {
				status: 201,
				body: JSON.stringify({
					box: boxJson(box),
					workspace: ws.name,
					repo_dir: ws.repoDir,
					synced: ws.syncError === null,
					sync_error: ws.syncError,
					commit: ws.commit,
					repos: [],
					session: null,
					session_error: null,
				}),
			};
		};
		if (key === undefined || key === "") {
			const answer = await finish();
			if (!("error" in answer)) {
				writeAnswer(res, answer.status, answer.body);
			}
			return;
		}
		const slot = `workspace:${ws.id}/${key}`;
		let entry = idempotent.get(slot);
		if (entry !== undefined && entry.hash !== hash) {
			apiError(res, 422, "idempotency key reused with a different request", "idempotency_mismatch");
			return;
		}
		if (entry === undefined) {
			entry = { state: "pending", left: faults.createPending, hash };
			idempotent.set(slot, entry);
		}
		if (entry.state === "done") {
			writeAnswer(res, entry.status, entry.body);
			return;
		}
		if (entry.state === "inflight") {
			sendJson(res, 202, { pending: true }, { "retry-after": "2" });
			return;
		}
		if (entry.left > 0) {
			entry.left -= 1;
			sendJson(res, 202, { pending: true }, { "retry-after": "2" });
			return;
		}
		idempotent.set(slot, { state: "inflight", hash });
		const answer = await finish();
		if ("error" in answer) {
			idempotent.delete(slot);
			return;
		}
		idempotent.set(slot, { ...answer, state: "done", hash });
		if (faults.createDrops > 0) {
			faults.createDrops -= 1;
			req.socket.destroy();
			return;
		}
		writeAnswer(res, answer.status, answer.body);
	};

	const machineJson = (machine: FakeMachine) => ({
		id: machine.id,
		kind: machine.kind,
		name: machine.name,
		platform: machine.platform,
		version: machine.version,
		folder: machine.home,
		status: machine.status,
		last_seen: 0,
		persistent: true,
		added_at: 0,
		url: `${url}/api/machines/${machine.id}`,
		box_id: machine.boxId,
		actions: [],
	});

	const server: Server = createServer((req, res) => {
		void handleHttp(req, res).catch((error: unknown) => {
			if (!res.headersSent) apiError(res, 500, error instanceof Error ? error.message : String(error));
			else res.destroy();
		});
	});

	const handleHttp = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
		counts.requests += 1;
		const url = new URL(req.url ?? "/", "http://127.0.0.1");
		const header = req.headers.authorization;
		if (header !== `Bearer ${token}`) {
			apiError(res, 401, "not signed in");
			return;
		}
		if (faults.limit > 0) {
			faults.limit -= 1;
			sendJson(res, 429, { error: "too many requests" }, { "retry-after": "1" });
			return;
		}
		const parts = url.pathname
			.split("/")
			.filter(Boolean)
			.map((part) => decodeURIComponent(part));
		if (req.method === "GET" && url.pathname === "/api/me") {
			sendJson(res, 200, {
				user: { id: 1, login: "cody", name: "Cody" },
				role: "owner",
				auth: "token",
				features: {},
			});
			return;
		}
		if (req.method === "GET" && url.pathname === "/api/integrations/railway") {
			sendJson(res, 200, {
				configured: railway.configured,
				connected: railway.connected,
				status: railway.connected ? railway.status : null,
				account: railway.connected ? { name: railway.name, email: railway.email } : null,
				workspace: null,
				project: null,
				environment_id: null,
				base: null,
				connected_at: null,
			});
			return;
		}
		if (req.method === "GET" && url.pathname === "/api/workspaces") {
			if (faults.workspacesDisabled) {
				apiError(res, 404, "workspaces are disabled on this hub", "workspaces_disabled");
				return;
			}
			sendJson(res, 200, { workspaces: [...workspaces.values()].map(workspaceJson) });
			return;
		}
		if (parts[0] === "api" && parts[1] === "workspaces" && parts.length >= 3) {
			const ws = findWorkspace(parts[2] ?? "");
			if (ws === undefined) {
				apiError(res, 404, `no such workspace: ${parts[2] ?? ""}`);
				return;
			}
			if (parts.length === 4 && parts[3] === "refresh" && req.method === "POST") {
				if (faults.offline) {
					apiError(res, 503, `runner "${RUNNER}" is offline`, "runner_offline");
					return;
				}
				if (ws.state === "deleting" || ws.state === "provisioning" || ws.state === "refreshing") {
					apiError(res, 409, "this workspace is already building; wait for it to finish");
					return;
				}
				ws.state = "refreshing";
				ws.error = null;
				ws.step = "create";
				counts.workspaceRefreshes += 1;
				sendJson(res, 202, { workspace: workspaceJson(ws) });
				return;
			}
			if (parts.length === 4 && parts[3] === "sandboxes" && req.method === "POST") {
				await handleWorkspaceSandbox(ws, req, res);
				return;
			}
		}
		if (req.method === "GET" && url.pathname === "/api/machines") {
			sendJson(res, 200, { machines: [...machines.values()].map(machineJson) });
			return;
		}
		if (req.method === "GET" && url.pathname === "/api/boxes") {
			sendJson(res, 200, [...boxes.values()].map(boxJson));
			return;
		}
		if (req.method === "GET" && url.pathname === "/v1/models") {
			sendJson(res, 200, { object: "list", data: gateway.models });
			return;
		}
		if (req.method === "POST" && url.pathname === "/v1/chat/completions") {
			const body = JSON.parse((await readBody(req)).toString("utf8")) as Record<string, unknown>;
			const model = String(body.model);
			gateway.asked.push({ model, body, headers: Object.keys(req.headers).sort() });
			if (gateway.refusal !== undefined) {
				sendJson(res, gateway.refusal.status, { error: { message: gateway.refusal.message } });
				return;
			}
			res.writeHead(200, { "content-type": "text/event-stream" });
			const chunk = (delta: unknown, finish: string | null) =>
				res.write(
					`data: ${JSON.stringify({ id: "c1", object: "chat.completion.chunk", model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`,
				);
			res.on("close", () => {
				if (!res.writableFinished) gateway.stopped += 1;
			});
			chunk({ role: "assistant", content: `Hello from ${model}.` }, null);
			if (model.endsWith("/endless")) return;
			chunk({}, "stop");
			res.end("data: [DONE]\n\n");
			return;
		}
		if (parts[0] === "api" && parts[1] === "machines" && parts.length >= 3) {
			const machine = machines.get(parts[2] ?? "");
			if (machine === undefined) {
				apiError(res, 404, `no such machine: ${parts[2] ?? ""}`);
				return;
			}
			if (parts.length === 5 && parts[3] === "v1" && parts[4] === "exec" && req.method === "POST") {
				if (faults.machineOffline || (machine.status !== "ready" && machine.status !== "working")) {
					apiError(res, 503, "machine is not connected");
					return;
				}
				await handleMachineExec(machine, req, res);
				return;
			}
			apiError(res, 404, "no such relay route");
			return;
		}
		if (parts[0] === "api" && parts[1] === "exposures") {
			await handleExposures(req, res, parts);
			return;
		}
		if (parts[0] !== "api" || parts[1] !== "boxes") {
			apiError(res, 404, "not found");
			return;
		}
		if (parts.length === 2 && req.method === "GET") {
			sendJson(res, 200, [...boxes.values()].map(boxJson));
			return;
		}
		if (parts.length === 2 && req.method === "POST") {
			await handleCreate(req, res);
			return;
		}
		const ref = parts[2];
		if (ref === undefined) {
			apiError(res, 404, "not found");
			return;
		}
		const box = findBox(ref);
		if (box === undefined) {
			notFound(res, ref);
			return;
		}
		if (faults.offline) {
			offlineError(res, ref);
			return;
		}
		if (parts.length === 3 && req.method === "GET") {
			counts.gets += 1;
			sendJson(res, 200, boxJson(box));
			return;
		}
		if (parts.length === 3 && req.method === "DELETE") {
			const force = url.searchParams.get("force") === "true";
			const trashText = url.searchParams.get("trash");
			const trash = trashText === "1" || trashText === "true" || trashText === "yes";
			if (trash && faults.trashUnsupported) {
				apiError(
					res,
					409,
					"this box can't be kept after deleting it; delete it permanently instead",
					"trash_unsupported",
				);
				return;
			}
			if (!force && !trash) {
				apiError(res, 409, "deleting a box needs force=true or trash=1");
				return;
			}
			boxes.delete(box.id);
			for (const tunnel of [...openTunnels]) if (tunnel.box === box.id) closeTunnel(tunnel, 1000, "box removed");
			counts.removes += 1;
			sendJson(res, 200, { ok: true });
			return;
		}
		if (parts.length === 4 && req.method === "POST") {
			const action = parts[3];
			if (action === "exec") {
				await handleExec(box, req, res);
				return;
			}
			if (action === "nap") {
				counts.naps += 1;
				box.state = "suspended";
				sendJson(res, 200, boxJson(box));
				return;
			}
			if (action === "start") {
				counts.starts += 1;
				box.state = "running";
				sendJson(res, 200, boxJson(box));
				return;
			}
			if (action === "resume") {
				counts.resumes += 1;
				box.state = "running";
				sendJson(res, 200, boxJson(box));
				return;
			}
		}
		apiError(res, 404, "not found");
	};

	const DANGEROUS_PORTS: readonly (readonly [number, string])[] = [
		[22, "SSH"],
		[3389, "RDP"],
		[5900, "VNC"],
		[5901, "VNC"],
		[6080, "noVNC"],
		[9222, "Chrome DevTools"],
		[11435, "LLM gateway"],
		[11436, "MCP server"],
	];
	const RESERVED_LABELS = [
		"mcp",
		"hub",
		"www",
		"api",
		"app",
		"admin",
		"auth",
		"oauth",
		"static",
		"mail",
		"status",
		"docs",
	];
	const exposureJson = (e: FakeExposure) => ({
		id: e.id,
		name: e.name,
		hostname: e.hostname,
		url: e.visibility === "public" ? (e.url ?? `https://${e.hostname}/`) : null,
		port: e.port,
		visibility: e.visibility,
		box: e.boxName,
		box_id: e.boxId,
		runner_online: !faults.offline,
	});
	const findExposure = (ref: string): FakeExposure | undefined => {
		const byId = exposures.get(ref);
		if (byId !== undefined) return byId;
		for (const e of exposures.values()) if (e.name === ref || e.hostname === ref) return e;
		return undefined;
	};
	const checkPortVisibility = (port: number, visibility: "public" | "private"): string | undefined => {
		if (visibility === "private") return undefined;
		const found = DANGEROUS_PORTS.find(([p]) => p === port);
		if (found === undefined) return undefined;
		return `port ${port} (${found[1]}) can't be exposed ${visibility}: it gives control of the box; use a private exposure or \`rungate forward ${port} <box>\``;
	};
	const checkLabel = (raw: string): string | undefined => {
		const l = raw.trim().toLowerCase();
		if (l.includes(".")) return `preview name '${raw}' must be a single label like 'my-app' (no dots)`;
		const ok =
			l.length >= 1 &&
			l.length <= 63 &&
			[...l].every((c) => (c >= "a" && c <= "z") || (c >= "0" && c <= "9") || c === "-") &&
			!l.startsWith("-") &&
			!l.endsWith("-");
		if (!ok) return `preview name '${raw}' must be 1-63 letters, digits and '-', not starting or ending with '-'`;
		if (RESERVED_LABELS.includes(l)) return `preview name '${l}' is reserved; pick another name`;
		return undefined;
	};
	const defaultLabel = (boxName: string): string => {
		const base = boxName
			.toLowerCase()
			.replace(/[^a-z0-9]+/g, "-")
			.replace(/^-+|-+$/g, "");
		const head = (base === "" ? "preview" : base).slice(0, 63 - "-cody".length).replace(/-+$/g, "");
		return `${head}-cody`;
	};
	const handleExposures = async (req: IncomingMessage, res: ServerResponse, parts: string[]): Promise<void> => {
		if (parts.length === 2 && req.method === "GET") {
			const rows = [...exposures.values()].sort((a, b) =>
				a.hostname < b.hostname ? -1 : a.hostname > b.hostname ? 1 : 0,
			);
			sendJson(res, 200, rows.map(exposureJson));
			return;
		}
		if (parts.length === 2 && req.method === "POST") {
			const raw = await readBody(req);
			const keyHeader = req.headers["idempotency-key"];
			const key = Array.isArray(keyHeader) ? keyHeader[0] : keyHeader;
			const hash = createHash("sha256").update(raw).digest("hex");
			const stored = key === undefined || key === "" ? undefined : exposureKeys.get(key);
			if (stored !== undefined) {
				if (stored.hash !== hash) {
					apiError(res, 422, "idempotency key reused with a different request", "idempotency_mismatch");
					return;
				}
				writeAnswer(res, stored.status, stored.body);
				return;
			}
			const finish = (status: number, body: string) => {
				if (key !== undefined && key !== "" && status < 500) exposureKeys.set(key, { hash, status, body });
				writeAnswer(res, status, body);
			};
			let body: { box?: unknown; port?: unknown; name?: unknown; visibility?: unknown };
			try {
				body = JSON.parse(raw.toString("utf8")) as typeof body;
			} catch {
				finish(400, JSON.stringify({ error: "invalid JSON body" }));
				return;
			}
			const boxRef = typeof body.box === "string" ? body.box.trim() : "";
			const box = findBox(boxRef);
			if (box === undefined) {
				finish(404, JSON.stringify({ error: `no such box: ${boxRef}`, code: "box_not_found", box: boxRef }));
				return;
			}
			const port = typeof body.port === "number" ? Math.trunc(body.port) : 0;
			if (port < 1 || port > 65535) {
				finish(400, JSON.stringify({ error: "port must be 1-65535" }));
				return;
			}
			const visibility = body.visibility === undefined ? "private" : body.visibility;
			if (visibility !== "public" && visibility !== "private") {
				finish(400, JSON.stringify({ error: 'visibility must be "public", "private" or "authenticated"' }));
				return;
			}
			if (faults.offline) {
				finish(
					503,
					JSON.stringify({
						error: `box "${box.id}" is on runner "${RUNNER}", which is offline`,
						code: "runner_offline",
					}),
				);
				return;
			}
			const refusedPort = checkPortVisibility(port, visibility);
			if (refusedPort !== undefined) {
				finish(400, JSON.stringify({ error: refusedPort }));
				return;
			}
			const wanted =
				typeof body.name === "string" && body.name.trim() !== "" ? body.name.trim() : defaultLabel(box.name);
			const labelProblem = checkLabel(wanted);
			if (labelProblem !== undefined) {
				finish(400, JSON.stringify({ error: labelProblem }));
				return;
			}
			const label = wanted.trim().toLowerCase();
			const hostname = `${label}.hatchway.run`;
			const refused = names.refuse > 0;
			if (refused) names.refuse -= 1;
			if (refused || [...exposures.values()].some((e) => e.hostname === hostname)) {
				finish(
					409,
					JSON.stringify({
						error: `hostname "${hostname}" is already in use on runner "${RUNNER}"`,
						code: "hostname_taken",
						runner: RUNNER,
						hostname,
					}),
				);
				return;
			}
			// A tunnel to a napping box wakes it (as the hub's dial does), without a resume call counted.
			if (box.state === "suspended") box.state = "running";
			nextExposure += 1;
			const made: FakeExposure = {
				id: `ex-${nextExposure}`,
				name: label,
				hostname,
				url: `https://${hostname}/`,
				port,
				visibility,
				boxId: box.id,
				boxName: box.name,
			};
			exposures.set(made.id, made);
			counts.exposuresCreated += 1;
			finish(201, JSON.stringify(exposureJson(made)));
			return;
		}
		const ref = parts[2];
		if (ref === undefined) {
			apiError(res, 404, "not found");
			return;
		}
		const found = findExposure(ref);
		if (req.method === "GET" && parts.length === 3) {
			if (found === undefined) {
				apiError(res, 404, `no such exposure: ${ref.trim()}`, "preview_not_found");
				return;
			}
			sendJson(res, 200, exposureJson(found));
			return;
		}
		if (req.method === "PATCH" && parts.length === 3) {
			if (found === undefined) {
				apiError(res, 404, `no such exposure: ${ref.trim()}`, "preview_not_found");
				return;
			}
			const raw = await readBody(req);
			let body: { port?: unknown; visibility?: unknown };
			try {
				body = JSON.parse(raw.toString("utf8")) as typeof body;
			} catch {
				apiError(res, 400, "invalid JSON body");
				return;
			}
			if (body.port === undefined && body.visibility === undefined) {
				apiError(res, 400, "nothing to change: pass port, visibility or health_path");
				return;
			}
			if (faults.offline) {
				apiError(res, 503, `box "${found.boxId}" is on runner "${RUNNER}", which is offline`, "runner_offline");
				return;
			}
			const port = body.port === undefined ? found.port : typeof body.port === "number" ? Math.trunc(body.port) : 0;
			if (port < 1 || port > 65535) {
				apiError(res, 400, "port must be 1-65535");
				return;
			}
			const visibility =
				body.visibility === undefined
					? found.visibility
					: body.visibility === "public"
						? "public"
						: body.visibility === "private"
							? "private"
							: undefined;
			if (visibility === undefined) {
				apiError(res, 400, 'visibility must be "public", "private" or "authenticated"');
				return;
			}
			const refusedPort = checkPortVisibility(port, visibility);
			if (refusedPort !== undefined) {
				apiError(res, 400, refusedPort);
				return;
			}
			found.port = port;
			found.visibility = visibility;
			counts.exposuresChanged += 1;
			sendJson(res, 200, exposureJson(found));
			return;
		}
		if (req.method === "DELETE" && parts.length === 3) {
			if (found === undefined) {
				apiError(res, 404, `no such exposure: ${ref.trim()}`, "preview_not_found");
				return;
			}
			exposures.delete(found.id);
			counts.exposuresRemoved += 1;
			sendJson(res, 200, exposureJson(found));
			return;
		}
		apiError(res, 404, "not found");
	};

	const statusText = (status: number): string => {
		switch (status) {
			case 400:
				return "Bad Request";
			case 401:
				return "Unauthorized";
			case 404:
				return "Not Found";
			case 409:
				return "Conflict";
			case 422:
				return "Unprocessable Entity";
			case 429:
				return "Too Many Requests";
			case 502:
				return "Bad Gateway";
			case 503:
				return "Service Unavailable";
			default:
				return "Error";
		}
	};

	const rejectUpgrade = (socket: Duplex, status: number, message: string) => {
		const body = JSON.stringify({ error: message });
		socket.end(
			`HTTP/1.1 ${status} ${statusText(status)}\r\ncontent-type: application/json\r\ncontent-length: ${Buffer.byteLength(body)}\r\nconnection: close\r\n\r\n${body}`,
		);
	};

	const closePayload = (code: number, reason: string): Buffer => {
		const text = Buffer.from(reason, "utf8");
		const out = Buffer.alloc(2 + text.length);
		out.writeUInt16BE(code, 0);
		text.copy(out, 2);
		return out;
	};

	const sendFrame = (socket: Socket, opcode: number, payload: Buffer): boolean => {
		if (socket.destroyed) return false;
		let header: Buffer;
		if (payload.length < 126) {
			header = Buffer.from([0x80 | opcode, payload.length]);
		} else if (payload.length < 65536) {
			header = Buffer.alloc(4);
			header[0] = 0x80 | opcode;
			header[1] = 126;
			header.writeUInt16BE(payload.length, 2);
		} else {
			header = Buffer.alloc(10);
			header[0] = 0x80 | opcode;
			header[1] = 127;
			header.writeBigUInt64BE(BigInt(payload.length), 2);
		}
		return socket.write(Buffer.concat([header, payload]));
	};

	const finishTunnel = (tunnel: Tunnel) => {
		if (tunnel.closed) return;
		tunnel.closed = true;
		openTunnels.delete(tunnel);
		counts.tunnelsClosed += 1;
		tunnel.target.destroy();
		if (!tunnel.client.destroyed) {
			tunnel.client.end();
			const timer = setTimeout(() => tunnel.client.destroy(), 100);
			timer.unref();
		}
	};

	const closeTunnel = (tunnel: Tunnel, code: number, reason: string) => {
		if (tunnel.closed) return;
		sendFrame(tunnel.client, 0x8, closePayload(code, reason));
		finishTunnel(tunnel);
	};

	const deliver = (tunnel: Tunnel, payload: Buffer) => {
		if (tunnel.closed) return;
		if (payload.length === 0) {
			if (!tunnel.halfClosed) {
				tunnel.halfClosed = true;
				tunnel.target.end();
			}
			return;
		}
		if (tunnel.halfClosed) {
			finishTunnel(tunnel);
			return;
		}
		if (!tunnel.target.write(payload)) tunnel.client.pause();
	};

	const receiveClient = (tunnel: Tunnel, chunk: Buffer) => {
		if (tunnel.closed) return;
		const combined = tunnel.pending.length === 0 ? chunk : Buffer.concat([tunnel.pending, chunk]);
		let offset = 0;
		while (!tunnel.closed && combined.length - offset >= 2) {
			const first = combined[offset];
			const second = combined[offset + 1];
			const fin = (first & 0x80) !== 0;
			const opcode = first & 0x0f;
			const masked = (second & 0x80) !== 0;
			let length = second & 0x7f;
			let header = 2;
			if (length === 126) {
				if (combined.length - offset < 4) break;
				length = combined.readUInt16BE(offset + 2);
				header = 4;
			} else if (length === 127) {
				if (combined.length - offset < 10) break;
				const big = combined.readBigUInt64BE(offset + 2);
				if (big > BigInt(MAX_TUNNEL_FRAME)) {
					closeTunnel(tunnel, 1009, "too big");
					break;
				}
				length = Number(big);
				header = 10;
			}
			if (length > MAX_TUNNEL_FRAME) {
				closeTunnel(tunnel, 1009, "too big");
				break;
			}
			if (!masked) {
				closeTunnel(tunnel, 1002, "unmasked");
				break;
			}
			if (combined.length - offset < header + 4 + length) break;
			const key = combined.subarray(offset + header, offset + header + 4);
			const payload = Buffer.alloc(length);
			for (let i = 0; i < length; i += 1) payload[i] = combined[offset + header + 4 + i] ^ key[i % 4];
			offset += header + 4 + length;
			if (opcode === 0x8) {
				sendFrame(tunnel.client, 0x8, closePayload(1000, ""));
				finishTunnel(tunnel);
				break;
			}
			if (opcode === 0x9) {
				sendFrame(tunnel.client, 0xa, payload);
				continue;
			}
			if (opcode === 0xa) continue;
			if (opcode === 0x0) {
				if (tunnel.fragmentOpcode === undefined) {
					closeTunnel(tunnel, 1002, "bad continuation");
					break;
				}
				tunnel.fragments.push(payload);
				tunnel.fragmentBytes += payload.length;
				if (tunnel.fragmentBytes > MAX_TUNNEL_FRAME) {
					closeTunnel(tunnel, 1009, "too big");
					break;
				}
				if (fin) {
					const whole = Buffer.concat(tunnel.fragments);
					tunnel.fragments = [];
					tunnel.fragmentBytes = 0;
					tunnel.fragmentOpcode = undefined;
					deliver(tunnel, whole);
				}
				continue;
			}
			if (opcode === 0x1 || opcode === 0x2) {
				if (!fin) {
					tunnel.fragmentOpcode = opcode;
					tunnel.fragments = [payload];
					tunnel.fragmentBytes = payload.length;
					continue;
				}
				deliver(tunnel, payload);
				continue;
			}
			closeTunnel(tunnel, 1002, "unknown opcode");
			break;
		}
		tunnel.pending = tunnel.closed || offset >= combined.length ? Buffer.alloc(0) : combined.subarray(offset);
	};

	const wireTunnel = (tunnel: Tunnel, head: Buffer) => {
		const { client, target } = tunnel;
		if (head.length > 0) receiveClient(tunnel, head);
		client.on("data", (chunk: Buffer) => receiveClient(tunnel, chunk));
		client.on("error", () => finishTunnel(tunnel));
		client.on("close", () => finishTunnel(tunnel));
		target.on("data", (chunk: Buffer) => {
			if (tunnel.closed) return;
			if (!sendFrame(client, 0x2, chunk)) target.pause();
		});
		client.on("drain", () => {
			if (!tunnel.closed) target.resume();
		});
		target.on("drain", () => {
			if (!tunnel.closed) client.resume();
		});
		target.on("end", () => {
			if (tunnel.closed) return;
			sendFrame(client, 0x8, closePayload(1000, "target closed"));
			finishTunnel(tunnel);
		});
		target.on("error", () => finishTunnel(tunnel));
		target.on("close", () => finishTunnel(tunnel));
	};

	const handleUpgrade = (req: IncomingMessage, socket: Duplex, head: Buffer) => {
		const client = socket as Socket;
		try {
			const url = new URL(req.url ?? "/", "http://127.0.0.1");
			if (url.pathname !== "/ws/tunnel") {
				rejectUpgrade(client, 404, "not found");
				return;
			}
			if (req.headers.authorization !== `Bearer ${token}`) {
				rejectUpgrade(client, 401, "not signed in");
				return;
			}
			const key = req.headers["sec-websocket-key"];
			if (typeof key !== "string") {
				rejectUpgrade(client, 400, "not a websocket");
				return;
			}
			const ref = url.searchParams.get("box") ?? "";
			const requestedPort = Number(url.searchParams.get("port") ?? "");
			const box = findBox(ref);
			if (box === undefined) {
				rejectUpgrade(client, 404, `no such box: ${ref}`);
				return;
			}
			if (faults.offline) {
				counts.tunnelsRefused += 1;
				rejectUpgrade(client, 503, `box "${ref}" is on runner "${RUNNER}", which is offline`);
				return;
			}
			if (box.state === "stopped") {
				hanging.add(client);
				client.on("close", () => hanging.delete(client));
				client.on("error", () => hanging.delete(client));
				return;
			}
			// A tunnel to a napping box wakes it (as the hub's dial does), without a resume call counted.
			if (box.state === "suspended") box.state = "running";
			if (!Number.isInteger(requestedPort) || requestedPort < 1 || requestedPort > 65535) {
				rejectUpgrade(client, 400, "bad port");
				return;
			}
			const port =
				requestedPort === DOOR_PORT && doorPorts.has(box.id) ? (doorPorts.get(box.id) as number) : requestedPort;
			const target = connect({ host: "127.0.0.1", port });
			let accepted = false;
			target.once("connect", () => {
				accepted = true;
				const accept = createHash("sha1").update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");
				client.write(
					`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
				);
				client.setNoDelay(true);
				target.setNoDelay(true);
				const tunnel: Tunnel = {
					box: box.id,
					client,
					target,
					closed: false,
					halfClosed: false,
					pending: Buffer.alloc(0),
					fragments: [],
					fragmentBytes: 0,
					fragmentOpcode: undefined,
				};
				openTunnels.add(tunnel);
				counts.tunnelsOpened += 1;
				wireTunnel(tunnel, head);
			});
			target.once("error", () => {
				if (!accepted) {
					counts.tunnelsRefused += 1;
					rejectUpgrade(client, 502, "the port didn't accept the connection");
				}
			});
		} catch {
			client.destroy();
		}
	};

	server.on("upgrade", handleUpgrade);

	await new Promise<void>((resolve, reject) => {
		server.once("error", reject);
		server.listen(0, "127.0.0.1", () => resolve());
	});
	const address = server.address();
	if (address === null || typeof address === "string") throw new Error("fake hub: no port");
	const url = `http://127.0.0.1:${address.port}`;
	const config = join(root, "hub.json");
	writeFileSync(config, JSON.stringify({ url, token, hubs: { [url]: token } }), { mode: 0o600 });

	const stopMachineKeepers = async (): Promise<void> => {
		const keepers: number[] = [];
		const helpers: number[] = [];
		for (const machine of machines.values()) {
			const cDir = join(machine.home, ".hatchway-roam", "c");
			let names: string[] = [];
			try {
				names = readdirSync(cDir);
			} catch {
				continue;
			}
			for (const name of names) {
				for (const [file, into] of [
					["keeper.pid", keepers],
					["helper.pid", helpers],
				] as const) {
					try {
						const pid = Number(readFileSync(join(cDir, name, file), "utf8").trim());
						if (Number.isInteger(pid) && pid > 0) into.push(pid);
					} catch {
						// Not written (or already removed).
					}
				}
			}
		}
		if (keepers.length === 0 && helpers.length === 0) return;
		for (const pid of keepers) {
			try {
				process.kill(pid, "SIGTERM");
			} catch {
				// Already gone.
			}
		}
		for (let i = 0; i < 20; i += 1) {
			await sleep(10);
			if (keepers.every((pid) => !alive(pid))) break;
		}
		for (const pid of [...keepers, ...helpers]) {
			try {
				process.kill(pid, "SIGKILL");
			} catch {
				// Already gone.
			}
			try {
				process.kill(-pid, "SIGKILL");
			} catch {
				// Not a group leader, or already gone.
			}
		}
	};

	return {
		url,
		token,
		config,
		faults,
		counts,
		execEnv,
		boxes,
		createBodies,
		exposures,
		names,
		gateway,
		templates,
		railway,
		machines,
		addMachine,
		workspaces,
		addWorkspace,
		home: (box: string) => findBox(box)?.home,
		tunnels: () => openTunnels.size,
		close: async () => {
			for (const kill of [...children]) kill();
			for (const tunnel of [...openTunnels]) finishTunnel(tunnel);
			for (const socket of [...hanging]) socket.destroy();
			hanging.clear();
			server.closeAllConnections();
			await new Promise<void>((resolve) => server.close(() => resolve()));
			// Best effort: a door started inside a box's home folder is a real background process.
			const pids: number[] = [];
			for (const box of boxes.values()) {
				try {
					const pid = Number(readFileSync(join(box.home, ".hatchway-door", "door.pid"), "utf8").trim());
					if (Number.isInteger(pid) && pid > 0) pids.push(pid);
				} catch {
					// No door was started in this box.
				}
			}
			for (const pid of pids) {
				try {
					process.kill(pid, "SIGTERM");
				} catch {
					// Already gone.
				}
			}
			if (pids.length > 0) {
				for (let i = 0; i < 20; i += 1) {
					await sleep(25);
					if (pids.every((pid) => !alive(pid))) break;
				}
				for (const pid of pids) {
					try {
						process.kill(pid, "SIGKILL");
					} catch {
						// Already gone.
					}
				}
			}
			await stopMachineKeepers();
			if (ownRoot) {
				try {
					rmSync(root, { recursive: true, force: true });
				} catch {
					// The OS cleans tmp later.
				}
			}
		},
	};
}

function alive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}

function sigNumber(signal: NodeJS.Signals): number {
	const table: Record<string, number> = {
		SIGHUP: 1,
		SIGINT: 2,
		SIGQUIT: 3,
		SIGKILL: 9,
		SIGSEGV: 11,
		SIGPIPE: 13,
		SIGTERM: 15,
	};
	return table[signal] ?? 0;
}

function killTree(pid: number | undefined): void {
	if (pid === undefined) return;
	try {
		process.kill(process.platform === "win32" ? pid : -pid, "SIGKILL");
	} catch {
		try {
			process.kill(pid, "SIGKILL");
		} catch {
			// Already gone.
		}
	}
}
