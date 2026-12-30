// The start screen's Where dropdown in a real page on a fake hub: the closed button shows this Mac first and the menu
// lists This Pi, the place's connected computers and the two new sandboxes; a pick writes the place's Session defaults
// and frames the field, a project switched away and back has its own folder again, a connected computer gets the
// machine frame, Railway is offered only while linked, and signed out both new sandboxes are shown and not choosable.

import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { openPage, owner, targetPath, thingsStore } from "@earendil-works/pi-roam/v1/testing";
import { ConnectedMachine } from "../contract.ts";
import { MachineSync } from "../own.ts";
import { fakeHub } from "./fake-hub.ts";
import { ROOT } from "./support.ts";

const WHERE = "[data-hatchway-where]";
const WHERE_ATTR = (value: string) =>
	`document.querySelector("${WHERE}")?.getAttribute("data-hatchway-where") === "${value}"`;
const FRAMED = (label: string) =>
	`document.querySelector("[data-composer-field]")?.getAttribute("data-hatchway-sandbox-label") === "${label}"`;
const UNFRAMED = 'document.querySelector("[data-composer-field]")?.hasAttribute("data-hatchway-sandbox") !== true';
const MENU_OPEN = 'document.querySelector("[data-hatchway-where-menu][data-open]") !== null';

/** Opens the Where menu from its closed button and waits for its popup. */
async function openMenu(page: Awaited<ReturnType<typeof openPage>>): Promise<void> {
	await page.browser.click(WHERE);
	await page.browser.wait(MENU_OPEN);
}

/** The menu's items, by their data key, in the order shown. */
function itemKeys(page: Awaited<ReturnType<typeof openPage>>): Promise<string[]> {
	return page.browser.evaluate<string[]>(
		`[...document.querySelectorAll("[data-hatchway-where-menu] [data-hatchway-where-item]")].map((each) => each.getAttribute("data-hatchway-where-item"))`,
	);
}

/** The words shown in the menu item `key`. */
function itemText(page: Awaited<ReturnType<typeof openPage>>, key: string): Promise<string> {
	return page.browser.evaluate<string>(
		`document.querySelector('[data-hatchway-where-menu] [data-hatchway-where-item="${key}"]')?.textContent ?? ""`,
	);
}

/** Whether the menu item `key` is disabled. */
function itemDisabled(page: Awaited<ReturnType<typeof openPage>>, key: string): Promise<boolean> {
	return page.browser.evaluate<boolean>(
		`(() => { const item = document.querySelector('[data-hatchway-where-menu] [data-hatchway-where-item="${key}"]'); return item !== null && (item.hasAttribute("data-disabled") || item.getAttribute("aria-disabled") === "true"); })()`,
	);
}

/** The keys of the checked items in the open menu. */
function checkedKeys(page: Awaited<ReturnType<typeof openPage>>): Promise<string[]> {
	return page.browser.evaluate<string[]>(
		`[...document.querySelectorAll("[data-hatchway-where-menu] [data-hatchway-where-item][data-checked]")].map((each) => each.getAttribute("data-hatchway-where-item"))`,
	);
}

/** Waits until `key`'s menu item is there and clicks it. */
async function pick(page: Awaited<ReturnType<typeof openPage>>, key: string): Promise<void> {
	await page.browser.wait(
		`document.querySelector('[data-hatchway-where-menu] [data-hatchway-where-item="${key}"]') !== null`,
	);
	await page.browser.click(`[data-hatchway-where-menu] [data-hatchway-where-item="${key}"]`);
}

/** A context with the fake hub's config in the server's environment. */
async function withHub<T>(body: (fake: Awaited<ReturnType<typeof fakeHub>>) => Promise<T>): Promise<T> {
	const fake = await fakeHub();
	const before = process.env.HATCHWAY_ROAM_CONFIG;
	process.env.HATCHWAY_ROAM_CONFIG = fake.config;
	try {
		return await body(fake);
	} finally {
		if (before === undefined) delete process.env.HATCHWAY_ROAM_CONFIG;
		else process.env.HATCHWAY_ROAM_CONFIG = before;
		await fake.close();
	}
}

it("the dropdown picks Hatchway, frames the field, keeps it across a reload, and puts a project's folder back", async () => {
	await withHub(async (fake) => {
		const page = await openPage(
			{ plugins: [ROOT], as: owner, viewport: { width: 1280, height: 800, phone: false } },
			context,
		);
		const { browser } = page;
		try {
			await page.open("/?app=pi.coding.app");
			await browser.wait(`document.querySelector("${WHERE}") !== null`);
			await browser.wait(WHERE_ATTR("this-pi"));
			assert.equal((await browser.text(WHERE)).trim(), "This Pi");
			assert.equal(await browser.evaluate(UNFRAMED), true);

			await openMenu(page);
			assert.deepEqual(await itemKeys(page), ["this-pi", "hatchway", "railway"]);
			const menu = await browser.text("[data-hatchway-where-menu]");
			assert.match(menu, /New sandbox/);
			assert.doesNotMatch(menu, /Connected/, "no Connected heading without a connected computer");
			assert.deepEqual(await checkedKeys(page), ["this-pi"], "one checked choice");
			assert.match(await itemText(page, "hatchway"), /^Hatchway\s*A new sandbox for this session$/);
			assert.match(
				await itemText(page, "railway"),
				/^Railway\s*Railway isn't connected: connect it at hatchway\.run$/,
			);
			assert.equal(await itemDisabled(page, "railway"), true, "Railway is not choosable without a link");
			assert.equal(await itemDisabled(page, "hatchway"), false, "Hatchway is choosable when signed in");

			await pick(page, "hatchway");
			await browser.wait(`${WHERE_ATTR("hatchway")} && ${FRAMED("sandbox · Hatchway")}`);
			assert.equal((await browser.text(WHERE)).trim(), "Hatchway");
			assert.match(await browser.text("[data-coding-start-places]"), /Hatchway sandbox/);

			// The choice is the place's Session defaults: a reload has it still.
			await browser.reload();
			await browser.wait(WHERE_ATTR("hatchway"));
			await browser.wait(FRAMED("sandbox · Hatchway"));

			await openMenu(page);
			assert.deepEqual(await checkedKeys(page), ["hatchway"]);
			await pick(page, "this-pi");
			await browser.wait(`${WHERE_ATTR("this-pi")} && ${UNFRAMED}`);
			assert.equal((await browser.text(WHERE)).trim(), "This Pi");

			// A project switched to Hatchway and back has its own folder again, kept with the person across a reload.
			const store = await thingsStore(page.server.host, context);
			const project = await store.makeWorkspace(
				{
					kind: Project.name,
					workspace: store.pi,
					name: "webshop",
					input: { folder: "/usr" },
					by: { kind: "person", person: page.as.person },
				},
				context,
			);
			await page.open(targetPath([store.pi, project], { kind: "workspace", workspace: project }));
			await browser.wait(WHERE_ATTR("this-pi"));
			await browser.wait(UNFRAMED);
			await openMenu(page);
			await pick(page, "hatchway");
			await browser.wait(`${WHERE_ATTR("hatchway")} && ${FRAMED("sandbox · Hatchway")}`);
			await browser.reload();
			await browser.wait(`${WHERE_ATTR("hatchway")} && ${FRAMED("sandbox · Hatchway")}`);
			await openMenu(page);
			await pick(page, "this-pi");
			await browser.wait(`${WHERE_ATTR("this-pi")} && ${UNFRAMED}`);
			// The project's default location is in Change folder's tooltip only: shown on focus.
			await browser.evaluate('document.querySelector("[data-coding-start-change-folder]").focus()');
			await browser.wait('document.body.textContent.includes("/usr")');
			assert.equal(fake.counts.creates, 0, "a choice makes nothing at the hub");
		} finally {
			await page.close(context);
		}
	});
});

it("the dropdown lists connected computers under Connected, shows an offline one not choosable, and starts on one", async () => {
	await withHub(async (fake) => {
		fake.addMachine({ id: "m1", name: "m1-pro", platform: "linux", version: "1.0.0", status: "ready" });
		fake.addMachine({ id: "m2", name: "studio", platform: "darwin", version: "1.0.0", status: "offline" });
		const page = await openPage(
			{ plugins: [ROOT], as: owner, viewport: { width: 1280, height: 800, phone: false } },
			context,
		);
		const { browser } = page;
		try {
			await page.open("/?app=pi.coding.app");
			await browser.wait(WHERE_ATTR("this-pi"));
			// The sync makes the ConnectedMachine things as a pass runs now.
			await page.server.host.root(async (ctx) => {
				await (await ctx.get(MachineSync, {})).wake({}, ctx);
			}, context);
			const store = await thingsStore(page.server.host, context);
			const places = await store.placesIn(store.pi, context);
			const placed = places.filter((row) => row.kind === ConnectedMachine.name);
			const m1 = placed.find((row) => row.name === "m1-pro");
			const m2 = placed.find((row) => row.name === "studio");
			assert.ok(m1 !== undefined && m2 !== undefined, "both computers are made in Pi");

			await openMenu(page);
			// The menu renders the connected computers' things once they arrive.
			await browser.wait(
				`(() => { const menu = document.querySelector("[data-hatchway-where-menu]"); return menu !== null && menu.textContent.includes("m1-pro") && menu.textContent.includes("studio"); })()`,
			);
			const keys = await itemKeys(page);
			assert.equal(keys[0], "this-pi");
			assert.deepEqual(keys.slice(-2), ["hatchway", "railway"]);
			assert.ok(keys.includes(String(m1.thing)) && keys.includes(String(m2.thing)));
			await browser.wait(
				`document.querySelector('[data-hatchway-where-item="${m2.thing}"]').textContent.includes("Offline")`,
			);
			const menu = await browser.text("[data-hatchway-where-menu]");
			assert.match(menu, /Connected/);
			assert.match(await itemText(page, String(m1.thing)), /^m1-pro$/);
			assert.match(await itemText(page, String(m2.thing)), /^studio\s*Offline$/);
			assert.equal(await itemDisabled(page, String(m2.thing)), true, "an offline computer is not choosable");
			assert.equal(await itemDisabled(page, String(m1.thing)), false);

			await pick(page, String(m1.thing));
			await browser.wait(`${WHERE_ATTR("machine")} && ${FRAMED("machine · m1-pro")}`);
			assert.equal((await browser.text(WHERE)).trim(), "m1-pro");
			assert.match(await browser.text("[data-coding-start-places]"), /without a project\s+at\s+m1-pro/);
			await openMenu(page);
			assert.deepEqual(await checkedKeys(page), [String(m1.thing)]);
			await pick(page, "this-pi");
			await browser.wait(`${WHERE_ATTR("this-pi")} && ${UNFRAMED}`);
			assert.equal(fake.counts.creates, 0, "a choice makes nothing at the hub");
		} finally {
			await page.close(context);
		}
	});
});

it("Railway is choosable while linked and frames the field as Railway, and Hatchway the same", async () => {
	await withHub(async (fake) => {
		fake.railway.connected = true;
		const page = await openPage(
			{ plugins: [ROOT], as: owner, viewport: { width: 1280, height: 800, phone: false } },
			context,
		);
		const { browser } = page;
		try {
			await page.open("/?app=pi.coding.app");
			await browser.wait(WHERE_ATTR("this-pi"));
			await openMenu(page);
			await browser.wait(
				`(() => { const item = document.querySelector('[data-hatchway-where-menu] [data-hatchway-where-item="railway"]'); return item !== null && item.textContent.includes("A new sandbox for this session"); })()`,
			);
			assert.equal(await itemDisabled(page, "railway"), false, "Railway is choosable while linked");
			await pick(page, "railway");
			await browser.wait(`${WHERE_ATTR("railway")} && ${FRAMED("sandbox · Railway")}`);
			assert.equal((await browser.text(WHERE)).trim(), "Railway");
			assert.match(await browser.text("[data-coding-start-places]"), /Railway sandbox/);
			await browser.reload();
			await browser.wait(`${WHERE_ATTR("railway")} && ${FRAMED("sandbox · Railway")}`);
			await openMenu(page);
			assert.deepEqual(await checkedKeys(page), ["railway"]);
			await pick(page, "hatchway");
			await browser.wait(`${WHERE_ATTR("hatchway")} && ${FRAMED("sandbox · Hatchway")}`);
			assert.equal(fake.counts.creates, 0, "a choice makes nothing at the hub");
		} finally {
			await page.close(context);
		}
	});
});

it("signed out, both new sandboxes are shown and not choosable, and This Pi stays the choice", async () => {
	await withHub(async (fake) => {
		writeFileSync(fake.config, JSON.stringify({}), { mode: 0o600 });
		const page = await openPage(
			{ plugins: [ROOT], as: owner, viewport: { width: 1280, height: 800, phone: false } },
			context,
		);
		const { browser } = page;
		try {
			await page.open("/?app=pi.coding.app");
			await browser.wait(WHERE_ATTR("this-pi"));
			await openMenu(page);
			await browser.wait(
				`(() => { const item = document.querySelector('[data-hatchway-where-menu] [data-hatchway-where-item="hatchway"]'); return item !== null && item.textContent.includes("Not signed in to Hatchway"); })()`,
			);
			assert.match(await itemText(page, "hatchway"), /^Hatchway\s*Not signed in to Hatchway$/);
			assert.match(await itemText(page, "railway"), /^Railway\s*Not signed in to Hatchway$/);
			assert.equal(await itemDisabled(page, "hatchway"), true, "Hatchway needs a sign-in");
			assert.equal(await itemDisabled(page, "railway"), true, "Railway needs a sign-in");
			assert.deepEqual(await checkedKeys(page), ["this-pi"]);
			await browser.wait(UNFRAMED);
			assert.equal(fake.counts.creates, 0, "nothing at the hub");
		} finally {
			await page.close(context);
		}
	});
});
