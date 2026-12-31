// Node side of preview-shots.test.tsx: opens a real Pi Roam page with the coding app showing a session's Preview pane
// beside the transcript, on a fake hub with a real loopback app in the sandbox's place, and saves screenshots (dark
// and light, desktop and 390px, Pi's look and Hatchway's look) with layout.json into .shots/preview. Checks the pane's
// layout numerically: the pane and the frame inside the viewport, no sideways overflow at 390px.

import { mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { ViewId } from "@earendil-works/pi-roam/v1";
import { BACKGROUND_CONTEXT as context, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import { OneThing } from "@earendil-works/pi-roam/v1/server";
import { ForwardCarriers } from "@earendil-works/pi-roam/v1/server/ports";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { openPage, owner, targetPath, thingsStore } from "@earendil-works/pi-roam/v1/testing";
import { NewSandbox, Sandbox } from "../contract.ts";
import { SandboxService } from "../own.ts";
import { fakeHub } from "./fake-hub.ts";
import { THEME } from "./theme.node.ts";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

type Scheme = "light" | "dark";
type Viewport = { readonly width: number; readonly height: number; readonly phone: boolean };
type Rect = { readonly left: number; readonly top: number; readonly right: number; readonly bottom: number };

export type ShotsResult = {
	readonly folder: string;
	readonly shots: readonly string[];
	readonly failures: readonly string[];
};

const PAGE = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Shop</title><style>
body{margin:0;font:16px/1.5 system-ui,sans-serif;background:#fafaf7;color:#1c1c1a}
header{padding:18px 24px;background:#2f6f4e;color:#fff}
header h1{margin:0;font-size:20px}
main{padding:24px;display:grid;gap:12px}
.card{padding:14px 16px;border:1px solid #ddd;border-radius:10px;background:#fff}
@media (prefers-color-scheme:dark){body{background:#161614;color:#eee}main{background:#161614}.card{background:#222220;border-color:#333}}
</style></head><body><header><h1>Shop</h1></header><main>
<div class="card"><strong>Order #1042</strong><div>Two items, shipped today.</div></div>
<div class="card"><strong>Order #1041</strong><div>One item, waiting for stock.</div></div>
<div class="card"><strong>Order #1040</strong><div>Returned.</div></div>
</main></body></html>`;

async function startApp(): Promise<{ port: number; close(): Promise<void> }> {
	const server = createServer((_req, res) => {
		res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
		res.end(PAGE);
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
	const port = (server.address() as AddressInfo).port;
	return {
		port,
		close: async () => {
			server.closeAllConnections();
			await new Promise<void>((resolve) => server.close(() => resolve()));
		},
	};
}

/** The pixel rect of `selector` in the page (null when absent). */
async function rect(page: Awaited<ReturnType<typeof openPage>>, selector: string): Promise<Rect | null> {
	const value = await page.browser.evaluate<string | null>(`(() => {
		const el = document.querySelector(${JSON.stringify(selector)});
		if (el === null) return null;
		const r = el.getBoundingClientRect();
		return JSON.stringify({ left: r.left, top: r.top, right: r.right, bottom: r.bottom });
	})()`);
	return value === null ? null : (JSON.parse(value) as Rect);
}

const inside = (inner: Rect, outer: Rect): boolean =>
	inner.left >= outer.left - 0.5 &&
	inner.right <= outer.right + 0.5 &&
	inner.top >= outer.top - 0.5 &&
	inner.bottom <= outer.bottom + 0.5;

async function applyLook(page: Awaited<ReturnType<typeof openPage>>, scheme: Scheme): Promise<void> {
	await page.browser.evaluate(`(() => {
		const root = document.documentElement;
		root.setAttribute("data-hatchway-theme", "stillwater");
		root.setAttribute("data-hatchway-scene", "stillwater");
		root.setAttribute("data-hatchway-type", "hatchway");
		return true;
	})()`);
	await page.browser.evaluate(
		`(async () => { await document.fonts.ready; await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); return true; })()`,
	);
	void scheme;
}

/** One page: a session on a sandbox with a preview open, its Preview pane showing beside the transcript. */
async function shootOne(
	appPort: number,
	scheme: Scheme,
	viewport: Viewport & { readonly name: string },
	folder: string,
): Promise<{ shots: string[]; failures: string[]; records: unknown[] }> {
	const shots: string[] = [];
	const failures: string[] = [];
	const records: unknown[] = [];
	const page = await openPage(
		{
			plugins: [ROOT, ...THEME],
			as: owner,
			viewport: { width: viewport.width, height: viewport.height, phone: viewport.phone },
			colorScheme: scheme,
		},
		context,
	);
	try {
		const store = await thingsStore(page.server.host, context);
		const pi = store.pi;
		const newSandboxId = await page.server.host.root(async (ctx) => {
			const one = await ctx.get(OneThing, { kind: NewSandbox.name });
			for (let i = 0; i < 2000 && one.thing.value === ""; i += 1) await new Promise((r) => setTimeout(r, 5));
			return one.thing.value;
		}, context);
		const session = (await store.makeWorkspace(
			{
				kind: SessionWorkspace.name,
				workspace: pi,
				name: "Fix login",
				input: { model: null, location: { kind: "scratch", machine: newSandboxId } },
				by: { kind: "person", person: page.as.person },
			},
			context,
		)) as WorkspaceId;
		const thing = await page.server.host.root(async (ctx) => {
			const service = await ctx.get(SandboxService, {});
			return (await service.ensure({ session: session as never, provider: "hatchway" }, ctx)).sandbox;
		}, context);
		const registry = await page.server.host.registry(ForwardCarriers, context);
		const carried = registry.value.get(Sandbox.name)?.value;
		if (carried === undefined) throw new Error("shots: no Sandbox carrier");
		const forward = await carried.open(
			thing as never,
			{
				port: appPort,
				name: "Shop",
				opened: { kind: "agent", session: session as never, conversation: "1" as never },
			},
			context,
		);
		const url = targetPath(
			[pi, session],
			{ kind: "workspace", workspace: session },
			{ kind: "app", app: "pi.coding.app" as ViewId },
			["~side", PreviewPart],
		);
		await page.open(url);
		await page.browser.wait(`document.querySelector("[data-hatchway-preview-frame]") !== null`);
		await page.browser.wait(
			`document.querySelector("[data-hatchway-preview-address]")?.textContent === ${JSON.stringify(forward.url)}`,
		);
		await page.browser.evaluate(
			`(async () => { await document.fonts.ready; await new Promise((r) => setTimeout(r, 400)); return true; })()`,
		);
		const view = { left: 0, top: 0, right: viewport.width, bottom: viewport.height };
		const frame = await rect(page, "[data-hatchway-preview-frame]");
		const pane = await rect(page, "[data-hatchway-preview]");
		const overflow = await page.browser.evaluate<number>("document.documentElement.scrollWidth - window.innerWidth");
		records.push({ scheme, size: viewport.name, frame, pane, overflow });
		const label = `${scheme}-${viewport.name}`;
		if (pane === null) failures.push(`${label}: no preview pane`);
		else if (!inside(pane, view)) failures.push(`${label}: pane outside the viewport: ${JSON.stringify(pane)}`);
		if (frame === null) failures.push(`${label}: no frame`);
		else if (!inside(frame, view)) failures.push(`${label}: frame outside the viewport: ${JSON.stringify(frame)}`);
		if (overflow > 0) failures.push(`${label}: sideways overflow of ${overflow}px`);
		if (viewport.phone && frame !== null && frame.right - frame.left > 390.5)
			failures.push(`${label}: frame wider than 390: ${frame.right - frame.left}`);
		const path = join(folder, `pane-${label}.png`);
		await page.browser.screenshot(path);
		shots.push(path);
		if (!viewport.phone) {
			await applyLook(page, scheme);
			await page.browser.evaluate(`(async () => { await new Promise((r) => setTimeout(r, 200)); return true; })()`);
			const lookedPath = join(folder, `pane-${label}-look.png`);
			await page.browser.screenshot(lookedPath);
			shots.push(lookedPath);
		}
	} finally {
		await page.close(context).catch(() => {});
	}
	return { shots, failures, records };
}

const PreviewPart = "hatchway-sandboxes.preview";

/** Takes the preview pane's screenshots into `folder`; checks the layout numerically. */
export async function capturePreviewShots(folder?: string): Promise<ShotsResult> {
	const out = resolve(folder ?? join(ROOT, "..", ".shots", "preview"));
	await mkdir(out, { recursive: true });
	const fake = await fakeHub();
	fake.execEnv.HATCHWAY_DOOR_BIND = "127.0.0.1";
	const before = process.env.HATCHWAY_ROAM_CONFIG;
	process.env.HATCHWAY_ROAM_CONFIG = fake.config;
	const app = await startApp();
	const shots: string[] = [];
	const failures: string[] = [];
	const records: unknown[] = [];
	try {
		const viewports: readonly (Viewport & { readonly name: string })[] = [
			{ name: "desktop", width: 1440, height: 900, phone: false },
			{ name: "phone", width: 390, height: 844, phone: true },
		];
		for (const viewport of viewports) {
			for (const scheme of ["light", "dark"] as const) {
				const result = await shootOne(app.port, scheme, viewport, out);
				shots.push(...result.shots);
				failures.push(...result.failures);
				records.push(...result.records);
			}
		}
		await writeFile(join(out, "layout.json"), `${JSON.stringify({ records, failures }, null, 2)}\n`);
	} finally {
		await app.close();
		if (before === undefined) delete process.env.HATCHWAY_ROAM_CONFIG;
		else process.env.HATCHWAY_ROAM_CONFIG = before;
		await fake.close();
	}
	return { folder: out, shots, failures };
}
