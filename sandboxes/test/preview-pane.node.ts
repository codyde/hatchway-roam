// The test process's side of preview-pane.test.tsx: a real loopback app, a session's sandbox, and the Sandbox kind's
// forward carrier opened, made public and closed for real on the case's fake hub.

import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import type { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { ForwardCarriers } from "@earendil-works/pi-roam/v1/server/ports";
import { caseServer } from "@earendil-works/pi-roam/v1/testing";
import { Sandbox } from "../contract.ts";
import { SandboxStore } from "../own.ts";
import { pageHub } from "./page-server.ts";
import * as steps from "./page-steps.ts";

/** The seeded New sandbox thing in Pi, a machine's id. */
export async function newSandbox(): Promise<MachineId> {
	return (await steps.newSandbox()) as unknown as MachineId;
}

/** Makes session `session`'s sandbox at the fake hub, answering its Sandbox thing. */
export async function ensure(session: string): Promise<string> {
	return steps.ensure(session as never);
}

const apps = new Map<number, { server: Server; hits: number }>();

/** Starts a loopback app that answers `html` at every path; answers its port. */
export async function startApp(html: string): Promise<number> {
	const entry = {
		server: createServer((_req, res) => {
			entry.hits += 1;
			res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
			res.end(html);
		}),
		hits: 0,
	};
	await new Promise<void>((resolve) => entry.server.listen(0, "127.0.0.1", () => resolve()));
	const port = (entry.server.address() as AddressInfo).port;
	apps.set(port, entry);
	return port;
}

/** How many requests the app at `port` answered. */
export async function appHits(port: number): Promise<number> {
	return apps.get(port)?.hits ?? 0;
}

/** Stops the app at `port`. */
export async function stopApp(port: number): Promise<void> {
	const entry = apps.get(port);
	if (entry === undefined) return;
	apps.delete(port);
	entry.server.closeAllConnections();
	await new Promise<void>((resolve) => entry.server.close(() => resolve()));
}

/** The Sandbox kind's forward carrier of the case's server. */
async function carrier() {
	const registry = await caseServer().host.registry(ForwardCarriers, context);
	const found = registry.value.get(Sandbox.name);
	if (found === undefined) throw new Error("preview test: no Sandbox carrier");
	return found.value;
}

/** Session `session`'s Sandbox thing. */
async function sandboxOf(session: string): Promise<string> {
	return caseServer().host.root(async (ctx) => {
		const store = await ctx.get(SandboxStore, {});
		const row = await store.boxOfSession({ session: session as never }, ctx);
		if (row === null) throw new Error(`preview test: session ${session} has no sandbox`);
		return row.thing;
	}, context);
}

/** Opens a forward to `port` for session `session`'s sandbox as its agent. */
export async function openPreview(
	session: string,
	port: number,
	options: { readonly name?: string; readonly public?: boolean } = {},
): Promise<{ forward: string; port: number; name: string; public: boolean; url: string; publicUrl: string | null }> {
	const thing = await sandboxOf(session);
	const made = await (await carrier()).open(
		thing as never,
		{
			port,
			...(options.name === undefined ? {} : { name: options.name }),
			...(options.public === undefined ? {} : { public: options.public }),
			opened: { kind: "agent", session: session as never, conversation: "1" as never },
		},
		context,
	);
	return {
		forward: made.forward,
		port: made.port,
		name: made.name,
		public: made.public,
		url: made.url ?? "",
		publicUrl: made.publicUrl,
	};
}

/** How many exposures the case's fake hub keeps. */
export async function exposureCount(): Promise<number> {
	return pageHub().exposures.size;
}

/** The hub's exposure hostnames now. */
export async function exposureHostnames(): Promise<string[]> {
	return [...pageHub().exposures.values()].map((each) => each.hostname);
}
