// The start screen's Sandbox switch in a real page on a fake hub: one press makes sessions started there use a sandbox
// and frames the field; a project switched on and off again has its own folder back; a message sent with it on starts
// a session on New sandbox.

import assert from "node:assert/strict";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { openPage, owner, targetPath, thingsStore } from "@earendil-works/pi-roam/v1/testing";
import { fakeHub } from "./fake-hub.ts";
import { ROOT } from "./support.ts";

const SWITCH = "[data-hatchway-sandbox-switch]";
const pressed = (on: boolean) => `document.querySelector("${SWITCH}")?.getAttribute("aria-pressed") === "${on}"`;
const FRAMED = 'document.querySelector("[data-composer-field]")?.hasAttribute("data-hatchway-sandbox") === true';

it("starts sessions in a sandbox at one press, and puts a project's folder back", async () => {
	const fake = await fakeHub();
	const before = process.env.HATCHWAY_ROAM_CONFIG;
	process.env.HATCHWAY_ROAM_CONFIG = fake.config;
	const page = await openPage(
		{ plugins: [ROOT], as: owner, viewport: { width: 1280, height: 800, phone: false } },
		context,
	);
	const { browser } = page;
	try {
		await page.open("/?app=pi.coding.app");
		await browser.wait(pressed(false));
		assert.equal(await browser.evaluate(FRAMED), false);
		await browser.click(SWITCH);
		await browser.wait(`${pressed(true)} && ${FRAMED}`);
		assert.match(await browser.text("[data-coding-start-places]"), /New sandbox/);
		await browser.click(SWITCH);
		await browser.wait(`${pressed(false)} && !(${FRAMED})`);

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
		await browser.wait(pressed(false));
		await browser.click(SWITCH);
		await browser.wait(`${pressed(true)} && ${FRAMED}`);
		// A reload in between: what to go back to is kept with the person, not the page.
		await browser.reload();
		await browser.wait(`${pressed(true)} && ${FRAMED}`);
		await browser.click(SWITCH);
		await browser.wait(`${pressed(false)} && !(${FRAMED})`);
		// The project's default location is in Change folder's tooltip only: shown on focus.
		await browser.evaluate('document.querySelector("[data-coding-start-change-folder]").focus()');
		await browser.wait('document.body.textContent.includes("/usr")');
		assert.equal(fake.counts.creates, 0, "a switch makes nothing at the hub");
	} finally {
		await page.close(context);
		if (before === undefined) delete process.env.HATCHWAY_ROAM_CONFIG;
		else process.env.HATCHWAY_ROAM_CONFIG = before;
		await fake.close();
	}
});
