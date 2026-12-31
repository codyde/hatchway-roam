// The sidebar's Hatchway group in a real page on a fake hub: a sandbox session, one on a workspace and one from a Pi
// project's menu, each made without touching where new sessions start, framed by the place's name alone; no dropdown
// beside Send. `HATCHWAY_SHOTS` names a folder for pictures.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as context, type SessionId } from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { nearestDefaults } from "@earendil-works/pi-roam/v1/server/sessions";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	openPage,
	owner,
	TEST_MODEL_PROVIDER,
	targetPath,
	testModelProvider,
	thingsStore,
} from "@earendil-works/pi-roam/v1/testing";
import { CodeStore } from "../code-store.ts";
import type { GitHub } from "../github.ts";
import { MachineSync } from "../own.ts";
import { WorkspaceSync } from "../workspace-sync.ts";
import { fakeHub } from "./fake-hub.ts";
import { ROOT } from "./support.ts";

const FAKE_GITHUB = Symbol.for("hatchway-roam.fake-github");
const FRAMED = (label: string) =>
	`document.querySelector("[data-composer-field]")?.getAttribute("data-hatchway-sandbox-label") === "${label}"`;

const LANDED = `/^pi-.+ on Hatchway$/.test(document.querySelector("[data-composer-field]")?.getAttribute("data-hatchway-sandbox-label") ?? "")`;

async function withPage(
	setup: (fake: Awaited<ReturnType<typeof fakeHub>>) => void,
	body: (
		page: Awaited<ReturnType<typeof openPage>>,
		fake: Awaited<ReturnType<typeof fakeHub>>,
		picture: (name: string) => Promise<void>,
	) => Promise<void>,
): Promise<void> {
	const fake = await fakeHub();
	fake.execEnv.HATCHWAY_DOOR_BIND = "127.0.0.1";
	setup(fake);
	const before = process.env.HATCHWAY_ROAM_CONFIG;
	process.env.HATCHWAY_ROAM_CONFIG = fake.config;
	const viewport = { width: 1280, height: 800, phone: false };
	const page = await openPage({ plugins: [ROOT, TEST_MODEL_PROVIDER], as: owner, viewport }, context);
	try {
		await body(page, fake, async (name) => {
			const shots = process.env.HATCHWAY_SHOTS;
			if (shots === undefined) return;
			await new Promise((resolve) => setTimeout(resolve, 700));
			await page.browser.screenshot(join(shots, `${name}.png`));
		});
	} finally {
		await page.close(context);
		if (before === undefined) delete process.env.HATCHWAY_ROAM_CONFIG;
		else process.env.HATCHWAY_ROAM_CONFIG = before;
		await fake.close();
	}
}

const shownSession = (path: string): SessionId => path.split("/").findLast((part) => part !== "") as SessionId;

it("starts sessions on Hatchway, on a workspace and from a project's menu, and changes no default", async () => {
	const folder = realpathSync(mkdtempSync(join(tmpdir(), "hatchway-page-")));
	const git = (...args: string[]) =>
		execFileSync("git", ["-C", folder, "-c", "user.name=T", "-c", "user.email=t@t", ...args]);
	git("init", "-q", "-b", "main");
	writeFileSync(join(folder, "a.js"), "");
	git("add", "-A");
	git("commit", "-q", "-m", "First");
	git("remote", "add", "origin", "https://github.com/cody/corner-shop.git");
	(globalThis as { [FAKE_GITHUB]?: GitHub })[FAKE_GITHUB] = {
		startsAt: async () => "main",
		fetch: async () => Buffer.alloc(0),
	};
	const setup = (fake: Awaited<ReturnType<typeof fakeHub>>): void => {
		fake.railway.connected = true;
		fake.addWorkspace({ id: "ws-1", name: "railgate", repo: "codyde/railgate" });
		fake.addMachine({ id: "m1", name: "m1-pro", platform: "linux", version: "1.0.0", status: "ready" });
		fake.addMachine({ id: "m2", name: "studio", platform: "darwin", version: "1.0.0", status: "offline" });
		fake.addWorkspace({ id: "ws-2", name: "fresh", repo: "codyde/fresh", state: "provisioning", builtAt: null });
	};
	try {
		await withPage(setup, async (page, fake, picture) => {
			const { browser } = page;
			const seen = (selector: string) =>
				browser.wait(`document.querySelector(${JSON.stringify(selector)}) !== null`);
			const store = await thingsStore(page.server.host, context);
			const by = { kind: "person", person: page.as.person } as const;
			const project = await store.makeWorkspace(
				{ kind: Project.name, workspace: store.pi, name: "Corner Shop", input: { folder }, by },
				context,
			);
			await page.server.host.root(async (ctx) => (await ctx.get(WorkspaceSync, {})).wake({}, ctx), context);
			await page.server.host.root(async (ctx) => (await ctx.get(MachineSync, {})).wake({}, ctx), context);
			const defaults = () =>
				page.server.host.root(async (ctx) => (await nearestDefaults(store.pi, ctx)).location, context);
			const before = await defaults();

			await page.open(targetPath([store.pi, project], { kind: "workspace", workspace: project }));
			await seen('[data-hatchway-start="hatchway"]');
			assert.equal(await browser.evaluate('document.querySelector("[data-hatchway-where]")'), null);
			const me = await owner(page.server, context);
			await testModelProvider(page.server, { workspace: store.pi, by: me, script: ["One.", "Two."] }, context);
			const sessions = async (): Promise<number> =>
				[...(await store.children(store.pi, context)), ...(await store.children(project, context))].filter(
					({ kind }) => kind === SessionWorkspace.name,
				).length;
			/** Sends from the start screen shown: the session is made then, and not before. */
			const sends = async (words: string): Promise<void> => {
				const made = await sessions();
				await browser.type("[data-hatchway-new-session] [data-composer-field] [contenteditable]", words);
				assert.equal(await sessions(), made);
				await browser.enter();
				await browser.wait('document.querySelector("[data-hatchway-new-session]") === null');
				await browser.wait(`document.body.textContent.includes(${JSON.stringify(words)})`);
				assert.equal(await sessions(), made + 1);
			};
			const sentence = () => browser.text("[data-hatchway-new-sentence]");

			await browser.click('[data-hatchway-start="hatchway"]');
			await browser.wait(FRAMED("Hatchway"));
			assert.equal(await sentence(), "Work in a new Hatchway sandbox");
			assert.equal(
				await browser.evaluate(
					`[...document.querySelectorAll("[data-coding-thing]")].filter((row) => row.closest("li").offsetHeight > 0).length`,
				),
				0,
				"Hatchway isn't listed a second time",
			);
			await picture("hatchway-draft");
			assert.equal(await sessions(), 0);

			await browser.click("[data-hatchway-rail] > button");
			await seen('[data-hatchway-start="railway"]');
			await seen('[data-hatchway-workspace="railgate"]:not(:disabled)');
			await seen('[data-hatchway-workspace="fresh"]:disabled');
			assert.match(await browser.text('[data-hatchway-workspace="fresh"]'), /Building: clone/);
			await browser.click('[data-hatchway-fleet-fold="all"]');
			await seen('[data-hatchway-computer="m1-pro"]');
			assert.match(await browser.text('[data-hatchway-computer="studio"]'), /Offline/);
			await picture("hatchway-rail");
			await browser.click('[data-hatchway-start="railway"]');
			await browser.wait(FRAMED("Hatchway on Railway"));
			await browser.click('[data-hatchway-workspace="railgate"]');
			await browser.wait(FRAMED("railgate"));
			assert.equal(await sentence(), "Work on a copy of railgate");
			await browser.click('[data-hatchway-computer="m1-pro"] [data-hatchway-fleet-more]');
			await browser.click("[data-hatchway-fleet-start]");
			await browser.wait(FRAMED("m1-pro"));
			assert.equal(await sentence(), "Work on m1-pro, in a new folder");
			assert.equal(await sessions(), 0, "looking around makes no session");
			assert.equal(fake.counts.creates + fake.counts.workspaceSandboxes, 0, "nor a sandbox");
			await browser.click('[data-hatchway-workspace="railgate"]');
			await browser.wait(FRAMED("railgate"));
			await sends("Look at the copy");
			// Landed: the frame has the sandbox's own name.
			await browser.wait(LANDED);
			// The frame, whole: nothing of Pi's is drawn over its top.
			assert.ok(
				await browser.evaluate<boolean>(
					'Number(getComputedStyle(document.querySelector("[data-composer-field]")).zIndex) > 3',
				),
			);
			await picture("hatchway-sent");

			// The project's own menu, and the dialog that says what comes along.
			await browser.evaluate(`(() => {
				const row = document.querySelector('[data-coding-row="${project}"]');
				const { left, top } = row.getBoundingClientRect();
				row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2, clientX: left + 40, clientY: top + 10 }));
			})()`);
			const item = '[data-coding-action="hatchway-sandboxes.start-from"]';
			await seen(item);
			await browser.click(item);
			await seen('[data-hatchway-start-from="Corner Shop"]');
			assert.match(await browser.text("[data-hatchway-start-stays]"), /^1 unpushed commit will stay/);
			await picture("hatchway-start-from");
			await browser.click("[data-hatchway-start-act]");
			await browser.wait(`document.querySelector("[data-hatchway-start-from]") === null && ${FRAMED("Hatchway")}`);
			assert.equal(await sentence(), "Work on Corner Shop in a new Hatchway sandbox");
			// A sandbox that takes a while: the frame says it is on its way, then that it landed.
			fake.faults.createDelayMs = 3000;
			await sends("Look at the shop");
			await browser.wait(FRAMED("Starting on Hatchway"));
			await picture("hatchway-starting");
			await browser.wait(LANDED);
			const path = await browser.evaluate<string>("location.pathname");
			assert.ok(path.includes(project), "it lives in the project");
			const code = await page.server.host.root(
				async (ctx) => (await ctx.get(CodeStore, {})).get({ session: shownSession(path) }, ctx),
				context,
			);
			assert.equal(code?.repo, "cody/corner-shop");
			assert.deepEqual(await defaults(), before, "where new sessions start is untouched");
			assert.deepEqual(browser.errors, []);
		});
	} finally {
		delete (globalThis as { [FAKE_GITHUB]?: GitHub })[FAKE_GITHUB];
		rmSync(folder, { recursive: true, force: true });
	}
});

it("offers no start while signed out, and says so", async () => {
	await withPage(
		(fake) => writeFileSync(fake.config, JSON.stringify({}), { mode: 0o600 }),
		async (page) => {
			const { browser } = page;
			await page.open("/?app=pi.coding.app");
			await browser.wait(`document.querySelector("[data-hatchway-rail]") !== null`);
			await browser.click("[data-hatchway-rail] > button");
			await browser.wait(`document.querySelector("[data-hatchway-rail-signed-out]") !== null`);
			assert.equal(await browser.evaluate('document.querySelector("[data-hatchway-start]")'), null);
		},
	);
});
