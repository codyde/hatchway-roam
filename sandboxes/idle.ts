// A pi-env Connection that lets its stream go after five quiet minutes: requests in flight are counted on the
// connection, and with none for IDLE_MS the current stream ends (the Connection opens a new one at the next request).
// An open terminal or program keeps its request pending, so the stream stays. Pure: the clock is handed in.

import type { Connection, Transport, TransportEvents } from "@earendil-works/pi-roam/v1/worker";

/** Five minutes without a request in flight: then the stream closes so the hub may nap the sandbox. */
export const IDLE_MS = 5 * 60 * 1000;

/**
 * Whether a request is `connectionFetch`'s `pi-env http` helper, which stays for the connection's life: it must not keep
 * a quiet connection awake, and ending the stream on idle ends it too (the next fetch starts another).
 */
function fetchHelper(op: string, json: unknown): boolean {
	if (op !== "process" || typeof json !== "object" || json === null) return false;
	const argv = (json as { readonly argv?: unknown }).argv;
	return Array.isArray(argv) && argv[1] === "http" && argv[2] === "--token";
}

/** Where the idle timer is set (a fake clock in tests). */
export type IdleClock = {
	setTimeout(fn: () => void, ms: number): unknown;
	clearTimeout(handle: unknown): void;
};

const REAL_CLOCK: IdleClock = {
	setTimeout: (fn, ms) => setTimeout(fn, ms),
	clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

/** How a connection idles: its clock and its quiet time. */
export type IdleOptions = {
	readonly clock?: IdleClock;
	readonly idleMs?: number;
};

/** What the Connection is made with: a transport opener, which idle wraps to see each stream. */
export type IdleConnectionOptions = {
	readonly transport: (token: string, events: TransportEvents, signal: AbortSignal) => Promise<Transport>;
	readonly onLog?: (text: string) => void;
};

type Info = Connection["info"];
type Request = Connection["request"];
type Session = Connection["session"];
type Kill = Connection["kill"];
type Close = Connection["close"];

/**
 * A Connection over `ConnectionClass` that counts its requests in flight and, when none ran for `idleMs` (5 minutes by
 * default), ends its stream; the next request opens another through the same transport opener. `ConnectionClass` is
 * the facet's own `Connection` (`/v1/server` or `/v1/worker`).
 */
export function idleConnection(
	ConnectionClass: new (options: IdleConnectionOptions) => Connection,
	options: IdleConnectionOptions,
	idle: IdleOptions = {},
): Connection {
	const clock = idle.clock ?? REAL_CLOCK;
	const idleMs = idle.idleMs ?? IDLE_MS;
	let busy = 0;
	let timer: unknown;
	let current: TransportEvents | undefined;
	let closed = false;
	const clear = (): void => {
		if (timer === undefined) return;
		clock.clearTimeout(timer);
		timer = undefined;
	};
	const arm = (): void => {
		clear();
		if (closed || busy > 0) return;
		timer = clock.setTimeout(() => {
			timer = undefined;
			if (closed || busy > 0) return;
			const events = current;
			current = undefined;
			// Ending the stream through the Connection's events makes it drop the session, close the transport and start another on demand.
			events?.end("hatchway-sandboxes: the connection was quiet");
		}, idleMs);
		(timer as { unref?: () => void } | undefined)?.unref?.();
	};
	const enter = (): void => {
		busy++;
		clear();
	};
	const leave = (): void => {
		busy--;
		if (busy === 0) arm();
	};
	const counted = <T>(call: () => Promise<T>): Promise<T> => {
		enter();
		let promise: Promise<T>;
		try {
			promise = call();
		} catch (error) {
			leave();
			throw error;
		}
		return promise.then(
			(value) => {
				leave();
				return value;
			},
			(error) => {
				leave();
				throw error;
			},
		);
	};
	const inner = new ConnectionClass({
		...(options.onLog === undefined ? {} : { onLog: options.onLog }),
		transport: async (token, events, signal) => {
			const wrapped: TransportEvents = {
				data: (chunk) => events.data(chunk),
				log: (text) => events.log(text),
				end: (reason) => {
					if (current === wrapped) current = undefined;
					events.end(reason);
				},
			};
			const transport = await options.transport(token, wrapped, signal);
			if (!closed) current = wrapped;
			return transport;
		},
	});
	const wrappedConnection = {
		info: (...args: Parameters<Info>) => counted(() => inner.info(...args)),
		request: (...args: Parameters<Request>) =>
			fetchHelper(args[0], args[1]) ? inner.request(...args) : counted(() => inner.request(...args)),
		session: (...args: Parameters<Session>) => counted(() => inner.session(...args)),
		kill: (...args: Parameters<Kill>) => inner.kill(...args),
		close: (...args: Parameters<Close>) => {
			closed = true;
			clear();
			current = undefined;
			return inner.close(...args);
		},
	};
	// The pi-env Connection's public methods are its whole surface; private state lives in `inner`.
	return wrappedConnection as unknown as Connection;
}
