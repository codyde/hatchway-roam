// The way a session's model requests reach Hatchway's gateway: a relay on 127.0.0.1 in Pi's server. A session's worker
// makes its requests itself and is given a pass good for this relay only; the relay puts the Hatchway login in its
// place, which can do everything on the account and never leaves the server. Only chat completions pass. The pass is new
// at each start of the relay, and each request asks for the current one (`authorize`).

import { randomBytes, timingSafeEqual } from "node:crypto";
import {
	createServer,
	request as httpRequest,
	type IncomingMessage,
	type Server,
	type ServerResponse,
} from "node:http";
import { request as httpsRequest } from "node:https";
import type { AddressInfo } from "node:net";

/** The hub's address and the account's token there; `undefined`: signed out. */
export type GatewayLogin = () => { readonly url: string; readonly token: string } | undefined;

const SIGNED_OUT = "This Mac isn't signed in to Hatchway. Run hatchway login, or sign in with Hatchway Desktop.";
const PASSED_ON = ["content-type", "cache-control", "retry-after"] as const;

export class GatewayRelay {
	readonly #login: GatewayLogin;
	readonly #pass = randomBytes(32).toString("base64url");
	#server: Server | undefined;
	#starting: Promise<string> | undefined;
	#closed = false;

	constructor(login: GatewayLogin) {
		this.#login = login;
	}

	/** What a model request needs: the relay's address, listening from the first ask on, and its pass. */
	async auth(): Promise<{ readonly baseUrl: string; readonly apiKey: string }> {
		if (this.#closed) throw new Error("hatchway-sandboxes: the model relay is closed");
		this.#starting ??= this.#start();
		return { baseUrl: await this.#starting, apiKey: this.#pass };
	}

	close(): void {
		this.#closed = true;
		this.#server?.close();
		this.#server?.closeAllConnections();
	}

	async #start(): Promise<string> {
		const server = createServer((req, res) => this.#handle(req, res));
		this.#server = server;
		await new Promise<void>((resolve, reject) => {
			server.once("error", reject);
			server.listen(0, "127.0.0.1", resolve);
		});
		if (this.#closed) {
			server.close();
			throw new Error("hatchway-sandboxes: the model relay is closed");
		}
		return `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
	}

	#handle(req: IncomingMessage, res: ServerResponse): void {
		req.on("error", () => {});
		res.on("error", () => {});
		if (!this.#passes(req.headers.authorization)) {
			refuse(req, res, 401, "This isn't a session of this Pi.");
			return;
		}
		if (req.method !== "POST" || req.url !== "/v1/chat/completions") {
			refuse(req, res, 404, "Only chat completions pass here.");
			return;
		}
		let login: ReturnType<GatewayLogin>;
		try {
			login = this.#login();
		} catch {
			login = undefined;
		}
		if (login === undefined) {
			refuse(req, res, 401, SIGNED_OUT);
			return;
		}
		const url = new URL(`${login.url}/v1/chat/completions`);
		const send = url.protocol === "https:" ? httpsRequest : httpRequest;
		const length = req.headers["content-length"];
		const upstream = send(
			url,
			{
				method: "POST",
				headers: {
					authorization: `Bearer ${login.token}`,
					"content-type": "application/json",
					accept: req.headers.accept ?? "application/json",
					...(length === undefined ? {} : { "content-length": length }),
				},
			},
			(answer) => {
				const headers: Record<string, string> = {};
				for (const name of PASSED_ON) {
					const value = answer.headers[name];
					if (typeof value === "string") headers[name] = value;
				}
				res.writeHead(answer.statusCode ?? 502, headers);
				// Tokens as they come: nothing waits for a full buffer.
				res.flushHeaders();
				answer.on("error", () => res.destroy());
				answer.on("aborted", () => res.destroy());
				answer.pipe(res);
			},
		);
		upstream.on("error", () => {
			if (res.headersSent) res.destroy();
			else refuse(req, res, 502, "Hatchway can't be reached right now.");
		});
		// The session stopped: so does the model.
		res.on("close", () => {
			if (!res.writableFinished) upstream.destroy();
		});
		req.pipe(upstream);
	}

	#passes(header: string | undefined): boolean {
		const given = Buffer.from(header?.replace(/^Bearer /, "") ?? "");
		const wanted = Buffer.from(this.#pass);
		return given.length === wanted.length && timingSafeEqual(given, wanted);
	}
}

/** Answers in the shape a model request reads its errors from. */
function refuse(req: IncomingMessage, res: ServerResponse, status: number, message: string): void {
	req.resume();
	res.writeHead(status, { "content-type": "application/json" });
	res.end(JSON.stringify({ error: { message, type: "hatchway_error" } }));
}
