// preview-pane.test.tsx: the Preview pane on a real server (componentPage) and a fake Hatchway hub, drawing a session's
// preview beside the conversation: the address, Reload, Open in browser, the frame sandboxed, Make public link and
// Make private (the person's own action, creating and deleting the hub exposure), which preview when there are
// several, the phone width, and a phone's viewport with no sideways overflow. A component test because it is React
// over the page's holds and actions in Chromium; each case has its own server (the fake hub's exposures and the
// plugin's proxies live in its memory).
// roam-test: server sandboxes/test/page-server.ts
// roam-test: own server (the fake hub's exposures and the preview proxies are the case's own)

import assert from "node:assert/strict";
import { it } from "node:test";
import type { PluginName, SessionId } from "@earendil-works/pi-roam/v1";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { type ComponentPage, componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { waitFor } from "@testing-library/dom";
import { PreviewPaneView } from "../preview-pane.tsx";
import {
	appHits,
	ensure,
	exposureCount,
	exposureHostnames,
	newSandbox,
	openPreview,
	startApp,
	stopApp,
} from "./preview-pane.node.ts";

const BY = { kind: "plugin", plugin: "pi.testing" as PluginName } as const;
const PHONE = { width: 390, height: 844, phone: true } as const;

function rectOf(selector: string): { left: number; right: number; top: number; bottom: number; width: number } | null {
	const el = document.querySelector(selector);
	if (el === null) return null;
	const r = el.getBoundingClientRect();
	return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width };
}

/** Starts a session in Team on New sandbox, ensuring its sandbox at the fake hub. */
async function sessionOnSandbox(page: ComponentPage): Promise<SessionId> {
	const newSb = await newSandbox();
	const made = await page.things.makeWorkspace({
		kind: SessionWorkspace.name,
		workspace: page.team,
		name: "Fix login",
		input: { model: null, location: { kind: "scratch", machine: newSb } },
		by: BY,
	});
	await ensure(made);
	return made as SessionId;
}

function renderPane(page: ComponentPage, session: SessionId): void {
	// The main conversation: `useConversationLocation` takes `undefined` for the session's main one.
	page.render(<PreviewPaneView session={session} conversation={undefined as never} route={{} as never} />);
}

it("shows a preview's address in a sandboxed frame, opens the app, reloads, makes it public and private, and picks among several", async () => {
	const page = await componentPage({ as: "owner" });
	const session = await sessionOnSandbox(page);
	const port = await startApp("<!doctype html><title>Shop</title><h1>My dev server</h1>");
	const second = await startApp("<!doctype html><title>Docs</title><h1>Docs app</h1>");
	try {
		const forward = await openPreview(session, port, { name: "Shop" });
		renderPane(page, session);
		await waitFor(() => assert.ok(document.querySelector("[data-hatchway-preview-frame]") !== null));
		await waitFor(() =>
			assert.equal(document.querySelector("[data-hatchway-preview-address]")?.textContent, forward.url),
		);
		const frame = document.querySelector("[data-hatchway-preview-frame]") as HTMLIFrameElement;
		assert.equal(frame.getAttribute("src"), forward.url);
		const sandbox = frame.getAttribute("sandbox") ?? "";
		assert.match(sandbox, /allow-scripts/);
		assert.doesNotMatch(sandbox, /allow-top-navigation/);
		assert.match(sandbox, /allow-same-origin/);
		const open = document.querySelector("[data-hatchway-preview-open]") as HTMLAnchorElement;
		assert.equal(open.getAttribute("href"), forward.url);

		// The frame loaded the app through the proxy.
		await waitFor(async () => assert.ok((await appHits(port)) >= 1, "the frame reached the app"));
		const hits = await appHits(port);
		(document.querySelector("[data-hatchway-preview-reload]") as HTMLButtonElement).click();
		await waitFor(async () => assert.ok((await appHits(port)) > hits, "Reload loaded the page again"));

		// Make public link: the hub exposure is made and its address shown; Make private deletes it.
		assert.equal(await exposureCount(), 0);
		(document.querySelector("[data-hatchway-preview-public]") as HTMLButtonElement | null)?.click();
		await waitFor(async () => assert.equal(await exposureCount(), 1));
		const host = (await exposureHostnames())[0]!;
		await waitFor(() =>
			assert.equal(
				document.querySelector("[data-hatchway-preview-address][data-public-address]")?.textContent,
				`https://${host}/`,
			),
		);
		(document.querySelector("[data-hatchway-preview-private]") as HTMLButtonElement | null)?.click();
		await waitFor(async () => assert.equal(await exposureCount(), 0));

		// A second preview: tabs to pick one, and the address follows.
		const other = await openPreview(session, second, { name: "Docs" });
		await waitFor(() => assert.equal(document.querySelectorAll("[data-hatchway-preview-tab]").length, 2));
		await waitFor(() =>
			assert.equal(document.querySelector(`[data-hatchway-preview-tab="p${second}"]`)?.textContent, "Docs"),
		);
		(document.querySelector(`[data-hatchway-preview-tab="p${second}"]`) as HTMLButtonElement).click();
		await waitFor(() =>
			assert.equal(document.querySelector("[data-hatchway-preview-address]")?.textContent, other.url),
		);

		// Phone width: the frame is at most 390px wide and fits the narrow viewport.
		(document.querySelector('[data-hatchway-preview-width="phone"]') as HTMLButtonElement).click();
		await waitFor(() =>
			assert.equal(
				document.querySelector("[data-hatchway-preview-frame-wrap]")?.getAttribute("data-width"),
				"phone",
			),
		);
		await page.setViewport(PHONE);
		await page.loaded();
		const phoneFrame = rectOf("[data-hatchway-preview-frame]");
		assert.ok(phoneFrame !== null, "the frame is drawn at 390px");
		assert.ok(phoneFrame.width <= 390.5, `frame width ${phoneFrame.width} at most 390`);
		const overflow = await Promise.resolve(document.documentElement.scrollWidth <= window.innerWidth);
		assert.equal(
			overflow,
			true,
			`no sideways overflow: ${document.documentElement.scrollWidth} vs ${window.innerWidth}`,
		);
		// Back to desktop width: the frame widens.
		(document.querySelector('[data-hatchway-preview-width="desktop"]') as HTMLButtonElement | null)?.click();
	} finally {
		await stopApp(port);
		await stopApp(second);
	}
});
