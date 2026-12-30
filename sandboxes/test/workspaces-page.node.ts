// Node side of workspaces-page.test.tsx: real pages on a fake hub. The dropdown lists the account's workspaces under
// From a workspace (name and repository; a building or failed one shown, not choosable, with why), choosing one writes
// its repository folder on its machine as the place's default, frames the field with the workspace's name and keeps
// it across a reload. A project made from the workspace starts on it; its start screen shows the workspace, choosing
// This Pi unframes it, coming back frames it again, and a session made in the project starts from the workspace.

import assert from "node:assert/strict";
import { BACKGROUND_CONTEXT as context, type SessionId, until } from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { callerKey, SessionAccess, Things } from "@earendil-works/pi-roam/v1/server";
import { nearestDefaults } from "@earendil-works/pi-roam/v1/server/sessions";
import { AgentKind, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { openPage, owner, targetPath, thingsStore } from "@earendil-works/pi-roam/v1/testing";
import { Workspace } from "../contract.ts";
import { SandboxService, SandboxStore } from "../own.ts";
import { WorkspaceSync } from "../workspace-sync.ts";
import { fakeHub } from "./fake-hub.ts";
import { ROOT } from "./support.ts";

const WHERE = "[data-hatchway-where]";
const WHERE_ATTR = (value: string) =>
	`document.querySelector("${WHERE}")?.getAttribute("data-hatchway-where") === "${value}"`;
const FRAMED = (label: string) =>
	`document.querySelector("[data-composer-field]")?.getAttribute("data-hatchway-sandbox-label") === "${label}"`;
const UNFRAMED = 'document.querySelector("[data-composer-field]")?.hasAttribute("data-hatchway-sandbox") !== true';
const MENU_OPEN = 'document.querySelector("[data-hatchway-where-menu][data-open]") !== null';

type Page = Awaited<ReturnType<typeof openPage>>;

async function openMenu(page: Page): Promise<void> {
	await page.browser.click(WHERE);
	await page.browser.wait(MENU_OPEN);
}

function itemKeys(page: Page): Promise<string[]> {
	return page.browser.evaluate<string[]>(
		`[...document.querySelectorAll("[data-hatchway-where-menu] [data-hatchway-where-item]")].map((each) => each.getAttribute("data-hatchway-where-item"))`,
	);
}

function itemText(page: Page, key: string): Promise<string> {
	return page.browser.evaluate<string>(
		`document.querySelector('[data-hatchway-where-menu] [data-hatchway-where-item="${key}"]')?.textContent ?? ""`,
	);
}

function itemDisabled(page: Page, key: string): Promise<boolean> {
	return page.browser.evaluate<boolean>(
		`(() => { const item = document.querySelector('[data-hatchway-where-menu] [data-hatchway-where-item="${key}"]'); return item !== null && (item.hasAttribute("data-disabled") || item.getAttribute("aria-disabled") === "true"); })()`,
	);
}

function checkedKeys(page: Page): Promise<string[]> {
	return page.browser.evaluate<string[]>(
		`[...document.querySelectorAll("[data-hatchway-where-menu] [data-hatchway-where-item][data-checked]")].map((each) => each.getAttribute("data-hatchway-where-item"))`,
	);
}

async function pick(page: Page, key: string): Promise<void> {
	await page.browser.wait(
		`document.querySelector('[data-hatchway-where-menu] [data-hatchway-where-item="${key}"]') !== null`,
	);
	// A press on the item (its pointer box may still be moving while the menu opens).
	await page.browser.evaluate(`(() => {
		const item = document.querySelector('[data-hatchway-where-menu] [data-hatchway-where-item="${key}"]');
		if (item === null) throw new Error("no item ${key}");
		item.click();
		return true;
	})()`);
}

/** The workspace things in Pi by the hub workspace's name. */
async function workspaceIds(page: Page): Promise<Map<string, string>> {
	const store = await thingsStore(page.server.host, context);
	const places = await store.placesIn(store.pi, context);
	const named = new Map<string, string>();
	for (const row of places) if (row.kind === Workspace.name) named.set(row.name, row.thing);
	return named;
}

/** The open menu's box and its items' boxes, to check they stay in the viewport and their words in the item. */
function measureMenu(page: Page): Promise<{
	viewport: { width: number; height: number };
	popup: { left: number; top: number; right: number; bottom: number };
	items: readonly { key: string; left: number; right: number; top: number; bottom: number; textRight: number }[];
}> {
	return page.browser.evaluate(`(() => {
		const box = (el) => { const r = el.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom }; };
		const popup = document.querySelector("[data-hatchway-where-menu]");
		if (popup === null) throw new Error("no popup");
		const items = [...popup.querySelectorAll("[data-hatchway-where-item]")].map((item) => {
			const text = item.querySelector("[data-hatchway-where-text]");
			const textRight = text === null ? item.getBoundingClientRect().right : Math.max(...[...text.querySelectorAll("*")].map((each) => each.getBoundingClientRect().right), text.getBoundingClientRect().left);
			return { key: item.getAttribute("data-hatchway-where-item") ?? "", ...box(item), textRight };
		});
		return { viewport: { width: innerWidth, height: innerHeight }, popup: box(popup), items };
	})()`);
}

/** The dropdown's workspaces case. */
export async function dropdownCase(): Promise<void> {
	const fake = await fakeHub();
	fake.execEnv.HATCHWAY_DOOR_BIND = "127.0.0.1";
	fake.addWorkspace({
		id: "ws-1",
		name: "railgate",
		repo: "codyde/railgate",
		repos: ["codyde/railgate", "codyde/web"],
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
		{ plugins: [ROOT], as: owner, viewport: { width: 1280, height: 800, phone: false } },
		context,
	);
	const { browser } = page;
	try {
		await page.open("/?app=pi.coding.app");
		await browser.wait(`document.querySelector("${WHERE}") !== null`);
		await browser.wait(WHERE_ATTR("this-pi"));
		// The sync makes the workspaces' things; a pass runs now.
		await page.server.host.root(async (ctx) => {
			await (await ctx.get(WorkspaceSync, {})).wake({}, ctx);
		}, context);
		let ids = new Map<string, string>();
		for (let i = 0; i < 1000 && ids.size < 3; i += 1) {
			ids = await workspaceIds(page);
			if (ids.size < 3) await new Promise((resolve) => setTimeout(resolve, 20));
		}
		const railgate = ids.get("railgate");
		const fresh = ids.get("fresh");
		const brokenId = ids.get("broken");
		assert.ok(railgate !== undefined && fresh !== undefined && brokenId !== undefined, "all three are in Pi");

		await openMenu(page);
		await browser.wait(
			`(() => { const menu = document.querySelector("[data-hatchway-where-menu]"); return menu !== null && menu.textContent.includes("From a workspace"); })()`,
		);
		const keys = await itemKeys(page);
		assert.equal(keys[0], "this-pi");
		assert.deepEqual(keys.slice(-2), ["hatchway", "railway"]);
		// Sorted by name under From a workspace, between This Pi/Connected and New sandbox.
		assert.deepEqual(keys.slice(1, 4), [brokenId, fresh, railgate]);
		const menuText = await browser.text("[data-hatchway-where-menu]");
		assert.match(menuText, /From a workspace/);
		assert.match(await itemText(page, railgate), /^railgate\s*codyde\/railgate, codyde\/web$/);
		assert.match(await itemText(page, fresh), /^fresh\s*codyde\/fresh\s*Building · clone$/);
		assert.match(await itemText(page, brokenId), /^broken\s*codyde\/broken\s*Failed: clone: repository not found$/);
		assert.equal(await itemDisabled(page, railgate), false, "a ready workspace is choosable");
		assert.equal(await itemDisabled(page, fresh), true, "a building workspace is not choosable");
		assert.equal(await itemDisabled(page, brokenId), true, "a failed workspace is not choosable");

		// The menu stays in the viewport and every item's words fit inside it.
		const geometry = await measureMenu(page);
		assert.ok(
			geometry.popup.left >= -0.5 && geometry.popup.right <= geometry.viewport.width + 0.5,
			JSON.stringify(geometry.popup),
		);
		assert.ok(geometry.popup.top >= -0.5, JSON.stringify(geometry.popup));
		for (const item of geometry.items) {
			assert.ok(
				item.left >= geometry.popup.left - 0.5 && item.right <= geometry.popup.right + 0.5,
				JSON.stringify(item),
			);
			assert.ok(item.textRight <= item.right + 0.5, `item text overflows: ${JSON.stringify(item)}`);
			assert.ok(item.bottom - item.top > 20, `item too short: ${item.key}`);
		}

		// Choosing the workspace writes its repository folder as the place's default and frames the field.
		await pick(page, railgate);
		await browser.wait(`${WHERE_ATTR("workspace")} && ${FRAMED("sandbox · railgate")}`);
		assert.equal((await browser.text(WHERE)).trim(), "railgate");
		await browser.reload();
		await browser.wait(`${WHERE_ATTR("workspace")} && ${FRAMED("sandbox · railgate")}`);
		await openMenu(page);
		assert.deepEqual(await checkedKeys(page), [railgate]);
		await pick(page, "this-pi");
		await browser.wait(`${WHERE_ATTR("this-pi")} && ${UNFRAMED}`);
		assert.equal(fake.counts.workspaceSandboxes, 0, "a choice makes nothing at the hub");
	} finally {
		await page.close(context);
		if (before === undefined) delete process.env.HATCHWAY_ROAM_CONFIG;
		else process.env.HATCHWAY_ROAM_CONFIG = before;
		await fake.close();
	}
}

/** The project made from a workspace case. */
export async function projectCase(): Promise<void> {
	const fake = await fakeHub();
	fake.execEnv.HATCHWAY_DOOR_BIND = "127.0.0.1";
	fake.addWorkspace({ id: "ws-1", name: "railgate", repo: "codyde/railgate" });
	const before = process.env.HATCHWAY_ROAM_CONFIG;
	process.env.HATCHWAY_ROAM_CONFIG = fake.config;
	const page = await openPage(
		{ plugins: [ROOT], as: owner, viewport: { width: 1280, height: 800, phone: false } },
		context,
	);
	const { browser } = page;
	try {
		await page.open("/?app=pi.coding.app");
		await browser.wait(WHERE_ATTR("this-pi"));
		await page.server.host.root(async (ctx) => {
			await (await ctx.get(WorkspaceSync, {})).wake({}, ctx);
		}, context);
		let thing: string | undefined;
		for (let i = 0; i < 1000 && thing === undefined; i += 1) {
			thing = (await workspaceIds(page)).get("railgate");
			if (thing === undefined) await new Promise((resolve) => setTimeout(resolve, 20));
		}
		assert.ok(thing !== undefined, "the workspace is in Pi");
		const store = await thingsStore(page.server.host, context);
		// The project, made through Project's own make as the person, on the workspace at its repository folder.
		const project = await store.makeWorkspace(
			{
				kind: Project.name,
				workspace: store.pi,
				name: "railgate",
				input: { machine: thing as never, folder: "/root/work/railgate" },
				by: { kind: "person", person: page.as.person },
			},
			context,
		);
		const location = await page.server.host.root(
			async (ctx) => (await nearestDefaults(project, ctx)).location,
			context,
		);
		assert.deepEqual(location, {
			kind: "folder",
			location: { machine: thing, folder: "/root/work/railgate" },
		});

		// The project's start screen shows the workspace and frames the field with its name.
		await page.open(targetPath([store.pi, project], { kind: "workspace", workspace: project }));
		await browser.wait(`${WHERE_ATTR("workspace")} && ${FRAMED("sandbox · railgate")}`);
		assert.equal((await browser.text(WHERE)).trim(), "railgate");
		await openMenu(page);
		assert.deepEqual(await checkedKeys(page), [thing]);

		// Choosing This Pi unframes it; choosing the workspace again frames it and keeps it across a reload.
		await pick(page, "this-pi");
		await browser.wait(`${WHERE_ATTR("this-pi")} && ${UNFRAMED}`);
		await openMenu(page);
		await pick(page, thing);
		await browser.wait(`${WHERE_ATTR("workspace")} && ${FRAMED("sandbox · railgate")}`);
		await browser.reload();
		await browser.wait(`${WHERE_ATTR("workspace")} && ${FRAMED("sandbox · railgate")}`);

		// A session made in the project starts from the workspace: its location is the project's default.
		const person = await page.server.host.root(async (ctx) => (await ctx.get(Things, {})).owner({}, ctx), context);
		const after = await page.server.host.root(async (ctx) => (await nearestDefaults(project, ctx)).location, context);
		assert.deepEqual(after, location);
		const session = await store.makeWorkspace(
			{
				kind: SessionWorkspace.name,
				workspace: project,
				name: "Add a flag",
				input: { model: null, location: after },
				by: { kind: "person", person },
			},
			context,
		);
		const made = await page.server.host.root(async (ctx) => {
			const service = await ctx.get(SandboxService, {});
			return service.ensure({ session: session as SessionId, provider: "hatchway", from: thing as never }, ctx);
		}, context);
		assert.equal(fake.counts.workspaceSandboxes, 1);
		const box = [...fake.boxes.values()][0];
		assert.equal(box?.workspace, "ws-1");
		const row = await page.server.host.root(
			async (ctx) => (await ctx.get(SandboxStore, {})).boxOfSession({ session: session as SessionId }, ctx),
			context,
		);
		assert.equal(row?.box, box?.id);
		assert.equal(row?.thing, made.sandbox);
		const sessionWhere = await page.server.host.root(async (ctx) => {
			const access = await ctx.get(SessionAccess, {
				session: session as SessionId,
				callerKey: callerKey({ kind: "server" }),
			});
			const answer = await until(access.answer, (value) => value !== undefined && value !== null, ctx);
			if (answer === null) throw new Error("the session is not reachable");
			const agent = await ctx.get(AgentKind.contract, { workspace: session as SessionId, thing: answer.agentThing });
			try {
				return await until(agent.location, (value) => value !== undefined, ctx);
			} finally {
				agent.release();
				access.release();
			}
		}, context);
		assert.equal(sessionWhere?.machine, made.sandbox);
		assert.match(String(sessionWhere?.folder), /\/work\/railgate$/);
	} finally {
		await page.close(context);
		if (before === undefined) delete process.env.HATCHWAY_ROAM_CONFIG;
		else process.env.HATCHWAY_ROAM_CONFIG = before;
		await fake.close();
	}
}
