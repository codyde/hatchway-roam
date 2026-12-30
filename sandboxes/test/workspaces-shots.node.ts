// Screenshots of the workspaces parts for review, into .shots/ws: the start screen's dropdown with its From a
// workspace group open, the framed field on a workspace choice, and a workspace's Settings, in dark and light at
// 1440x900 (desktop) and 390x844 (phone), with the ../look plugin loaded and its stillwater look applied. Checks the
// layout numerically as it goes (menus, frame tab and Settings rows stay in the viewport and apart) and writes
// layout.json beside the pictures.

import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { openPage, owner, targetPath, thingsStore } from "@earendil-works/pi-roam/v1/testing";
import { Workspace } from "../contract.ts";
import { fakeHub } from "./fake-hub.ts";
import { ROOT } from "./support.ts";

const HERE = fileURLToPath(new URL("../", import.meta.url));
const LOOK_ROOT = resolve(HERE, "../look");
const OUT = resolve(HERE, "../.shots/ws");

type Rect = { readonly left: number; readonly top: number; readonly right: number; readonly bottom: number };
type Scheme = "dark" | "light";
type Page = Awaited<ReturnType<typeof openPage>>;

const SCHEMES: readonly Scheme[] = ["dark", "light"];
const SIZES = [
	{ name: "desktop", width: 1440, height: 900, phone: false },
	{ name: "phone", width: 390, height: 844, phone: true },
] as const;

const inside = (inner: Rect, outer: Rect): boolean =>
	inner.left >= outer.left - 0.5 &&
	inner.right <= outer.right + 0.5 &&
	inner.top >= outer.top - 0.5 &&
	inner.bottom <= outer.bottom + 0.5;

const overlaps = (a: Rect, b: Rect): boolean =>
	a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5;

/** Applies the look's attributes on <html> for the picture, as the look's own tests do. */
async function applyLook(page: Page, scheme: Scheme): Promise<void> {
	const source = JSON.stringify({ theme: "stillwater", scheme });
	await page.browser.evaluate(`(() => {
		const look = ${source};
		const root = document.documentElement;
		root.setAttribute("data-hatchway-theme", look.theme);
		root.setAttribute("data-hatchway-scene", look.theme);
		root.setAttribute("data-hatchway-type", "hatchway");
		root.setAttribute("data-color-scheme", look.scheme);
		return true;
	})()`);
}

async function settle(page: Page): Promise<void> {
	await page.browser.evaluate(`(async () => {
		await document.fonts.ready;
		await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(true))));
		return true;
	})()`);
}

type Geometry = {
	viewport: { width: number; height: number };
	overflow: number;
	menu?: { popup: Rect; items: readonly { key: string; rect: Rect; textRight: number }[] };
	frame?: { field: Rect; tab: Rect | null; label: string | null; controls: readonly Rect[]; message: Rect | null };
	settings?: { box: Rect; rows: readonly Rect[] };
};

function measure(page: Page): Promise<Geometry> {
	return page.browser.evaluate<Geometry>(`(() => {
		const rect = (el) => { const r = el.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom }; };
		const out = { viewport: { width: innerWidth, height: innerHeight }, overflow: document.documentElement.scrollWidth - innerWidth };
		const menu = document.querySelector("[data-hatchway-where-menu]");
		if (menu !== null) {
			out.menu = {
				popup: rect(menu),
				items: [...menu.querySelectorAll("[data-hatchway-where-item]")].map((item) => {
					const text = item.querySelector("[data-hatchway-where-text]");
					const rights = text === null ? [] : [...text.querySelectorAll("*")].map((each) => each.getBoundingClientRect().right);
					return { key: item.getAttribute("data-hatchway-where-item") ?? "", rect: rect(item), textRight: Math.max(0, ...rights) };
				}),
			};
		}
		const field = document.querySelector("[data-composer-field]");
		if (field !== null && field.hasAttribute("data-hatchway-sandbox")) {
			const tab = document.querySelector("[data-hatchway-sandbox-tab]");
			const message = document.querySelector("[data-message]");
			out.frame = {
				field: rect(field),
				tab: tab === null ? null : rect(tab),
				label: tab?.querySelector("[data-hatchway-sandbox-tab-label]")?.textContent ?? null,
				controls: [...field.querySelectorAll("button")].map((button) => rect(button)),
				message: message === null ? null : rect(message),
			};
		}
		const settings = document.querySelector("[data-workspace-settings]");
		if (settings !== null) {
			out.settings = {
				box: rect(settings),
				rows: [...settings.querySelectorAll("[data-things-row], button, a")].map((row) => rect(row)),
			};
		}
		return out;
	})()`);
}

export async function captureWorkspaceShots(): Promise<{ shots: string[]; failures: string[] }> {
	await mkdir(OUT, { recursive: true });
	const shots: string[] = [];
	const failures: string[] = [];
	const records: unknown[] = [];
	for (const size of SIZES) {
		for (const scheme of SCHEMES) {
			const fake = await fakeHub();
			fake.execEnv.HATCHWAY_DOOR_BIND = "127.0.0.1";
			fake.addWorkspace({
				id: "ws-1",
				name: "railgate",
				repo: "codyde/railgate",
				repos: ["codyde/railgate", "codyde/web"],
				behind: 3,
				rebuildNeeded: true,
			});
			fake.addWorkspace({ id: "ws-2", name: "fresh", repo: "codyde/fresh", state: "provisioning", builtAt: null });
			const broken = fake.addWorkspace({
				id: "ws-3",
				name: "broken",
				repo: "codyde/broken",
				state: "error",
				builtAt: null,
			});
			broken.error = "clone: repository not found";
			const before = process.env.HATCHWAY_ROAM_CONFIG;
			process.env.HATCHWAY_ROAM_CONFIG = fake.config;
			const page = await openPage(
				{
					plugins: [ROOT, LOOK_ROOT],
					as: owner,
					viewport: { width: size.width, height: size.height, phone: size.phone },
					colorScheme: scheme,
				},
				context,
			);
			const { browser } = page;
			const label = `${scheme} ${size.name}`;
			try {
				await page.open("/?app=pi.coding.app");
				await browser.wait(`document.querySelector("[data-hatchway-where]") !== null`);
				await page.server.host.root(async (ctx) => {
					await (await ctx.get((await import("../workspace-sync.ts")).WorkspaceSync, {})).wake({}, ctx);
				}, context);
				const store = await thingsStore(page.server.host, context);
				let id: string | undefined;
				for (let i = 0; i < 500 && id === undefined; i += 1) {
					const places = await store.placesIn(store.pi, context);
					id = places.find((row) => row.kind === Workspace.name && row.name === "railgate")?.thing;
					if (id === undefined) await new Promise((resolve) => setTimeout(resolve, 20));
				}
				if (id === undefined) {
					failures.push(`${label}: no workspace thing in Pi`);
					continue;
				}
				await applyLook(page, scheme);
				await settle(page);

				// The dropdown with From a workspace open.
				await browser.click("[data-hatchway-where]");
				await browser.wait(`document.querySelector("[data-hatchway-where-menu]") !== null`);
				await browser.wait(
					`document.querySelector("[data-hatchway-where-menu]")?.textContent?.includes("railgate") === true`,
				);
				await settle(page);
				const open = await measure(page);
				records.push({ page: "start-menu", ...size, scheme, ...open });
				const viewport: Rect = { left: 0, top: 0, right: size.width, bottom: size.height };
				if (open.overflow > 1) failures.push(`${label}: the page scrolls sideways (${open.overflow}px)`);
				if (open.menu === undefined) failures.push(`${label}: no menu measured`);
				else {
					if (!inside(open.menu.popup, viewport))
						failures.push(`${label}: the menu leaves the viewport: ${JSON.stringify(open.menu.popup)}`);
					for (const item of open.menu.items) {
						if (!inside(item.rect, open.menu.popup))
							failures.push(`${label}: item ${item.key} leaves the menu: ${JSON.stringify(item.rect)}`);
						if (item.textRight > item.rect.right + 0.5)
							failures.push(
								`${label}: item ${item.key} overflows its row: ${item.textRight} > ${item.rect.right}`,
							);
					}
				}
				const shot = join(OUT, `start-menu-${scheme}-${size.width}.png`);
				await browser.screenshot(shot);
				shots.push(shot);

				// Choose the workspace: the frame and its tab on the field.
				await browser.evaluate(`(() => {
					document.querySelector('[data-hatchway-where-menu] [data-hatchway-where-item="${id}"]')?.click();
					return true;
				})()`);
				await browser.wait(
					`document.querySelector("[data-composer-field]")?.getAttribute("data-hatchway-sandbox-label") === "sandbox · railgate"`,
				);
				await applyLook(page, scheme);
				await settle(page);
				const framed = await measure(page);
				records.push({ page: "start-framed", ...size, scheme, ...framed });
				if (framed.frame === undefined || framed.frame.tab === null)
					failures.push(`${label}: no frame tab measured`);
				else {
					const { field, tab, controls, message } = framed.frame;
					if (framed.frame.label !== "sandbox · railgate")
						failures.push(`${label}: the frame says ${framed.frame.label}`);
					if (tab.left < field.left - 0.5 || tab.right > field.right + 0.5)
						failures.push(`${label}: the tab leaves the field sideways: ${JSON.stringify(tab)}`);
					if (tab.top < field.top - 20 || tab.bottom > field.bottom)
						failures.push(`${label}: the tab leaves the field: ${JSON.stringify(tab)}`);
					for (const control of controls)
						if (overlaps(tab, control)) failures.push(`${label}: the tab covers a control`);
					if (message !== null && overlaps(tab, message))
						failures.push(`${label}: the tab covers the message box`);
				}
				const framedShot = join(OUT, `start-framed-${scheme}-${size.width}.png`);
				await browser.screenshot(framedShot);
				shots.push(framedShot);

				// The workspace's Settings face.
				await page.open(
					targetPath([store.pi], { kind: "thing", workspace: store.pi, thing: id as never }, { kind: "settings" }),
				);
				await browser.wait(`document.querySelector("[data-workspace-settings]") !== null`);
				await applyLook(page, scheme);
				await settle(page);
				const settings = await measure(page);
				records.push({ page: "settings", ...size, scheme, ...settings });
				if (settings.overflow > 1)
					failures.push(`${label} settings: the page scrolls sideways (${settings.overflow}px)`);
				if (settings.settings === undefined) failures.push(`${label}: no settings box measured`);
				else {
					if (settings.settings.box.left < -0.5 || settings.settings.box.right > size.width + 0.5)
						failures.push(`${label}: the settings part leaves the viewport sideways`);
					for (const row of settings.settings.rows) {
						if (row.left < -0.5 || row.right > size.width + 0.5)
							failures.push(`${label}: a settings row leaves the viewport sideways: ${JSON.stringify(row)}`);
					}
				}
				const settingsShot = join(OUT, `settings-${scheme}-${size.width}.png`);
				await browser.screenshot(settingsShot);
				shots.push(settingsShot);
			} finally {
				await page.close(context);
				if (before === undefined) delete process.env.HATCHWAY_ROAM_CONFIG;
				else process.env.HATCHWAY_ROAM_CONFIG = before;
				await fake.close();
			}
		}
	}
	await writeFile(join(OUT, "layout.json"), JSON.stringify({ records, failures }, null, 2));
	return { shots, failures };
}
