// fleet.test.ts: Fleet: the order and words of its list, what it does at the hub, that only Pi's owners see it, and
// the sidebar's group on a real page: closed it is one line, open it lists the sandboxes and computers, a menu naps one,
// and a delete asks first. `HATCHWAY_SHOTS` names a folder for pictures.

import assert from "node:assert/strict";
import { join } from "node:path";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as context, type SessionId, until } from "@earendil-works/pi-roam/v1";
import { openPage, owner, person, within } from "@earendil-works/pi-roam/v1/testing";
import { Fleet } from "../contract.ts";
import { fleetItems } from "../fleet.ts";
import type { HubBox } from "../hub.ts";
import { hubClient } from "../hub-client.ts";
import { MachineSync } from "../own.ts";
import { type FakeHub, fakeHub } from "./fake-hub.ts";
import { ROOT, startServer } from "./support.ts";

const box = (name: string, state: HubBox["facts"]["state"], more: Partial<HubBox> = {}): HubBox => ({
	id: name,
	name,
	facts: { state, vcpus: 2, memMib: 4096, runner: "runner", online: true },
	provider: "hatchway",
	recoverable: true,
	template: "",
	...more,
});

it("lists running ones and a session's first, and says whose each is", () => {
	const items = fleetItems(
		[
			box("blog", "napping"),
			box("pi-111111", "napping"),
			box("site", "running"),
			box("pi-222222", "running"),
			box("pi-333333", "napping"),
			box("old", "gone"),
		],
		[
			{ box: "pi-222222", session: "s2" as SessionId, thing: "t2" },
			{ box: "pi-333333", session: "s3" as SessionId, thing: "t3" },
			{ box: "pi-111111", session: "s1" as SessionId, thing: "t1" },
		],
		{ s2: "Fix login", s3: "Docs" },
	);
	assert.deepEqual(
		items.map(({ name, sessionName, ours }) => [name, sessionName, ours]),
		[
			["pi-222222", "Fix login", true],
			["site", "", false],
			["pi-333333", "Docs", true],
			["blog", "", false],
			["pi-111111", "", true],
		],
	);
	assert.equal(items.at(-1)?.session, null, "a session that is gone works on nothing");
});

async function boxes(fake: FakeHub): Promise<void> {
	const hub = hubClient({ config: fake.config });
	for (const [name, provider, state] of [
		["flint-feed", "hatchway", "running"],
		["pi-26254e", "hatchway", "running"],
		["blood-lab", "hatchway", "suspended"],
		["ws-hatchway-template", "hatchway", "stopped"],
		["rocinante", "railway", "suspended"],
	] as const) {
		if (provider === "railway") fake.railway.connected = true;
		const made = await hub.create({ name, key: name, provider }, context);
		fake.boxes.get(made.id)!.state = state;
	}
	fake.templates.set("ws-hatchway-template", "hatchway");
}

it("naps, wakes and deletes at the hub, never a template, for Pi's owners only", async () => {
	const running = await startServer();
	try {
		await boxes(running.fake);
		const { server, fake } = running;
		const idOf = (name: string) => [...fake.boxes.values()].find((each) => each.name === name)?.id ?? "";
		const me = await server.client(await owner(server, context), context);
		await me.root(async (ctx) => {
			const fleet = await ctx.get(Fleet, {});
			await until(fleet.items, (items) => items.length === 5, within("the list", ctx));
			await fleet.nap({ box: idOf("flint-feed") }, ctx);
			assert.equal(fake.boxes.get(idOf("flint-feed"))?.state, "suspended");
			await until(
				fleet.items,
				(items) => items.find(({ name }) => name === "flint-feed")?.facts.state === "napping",
				within("the nap shown", ctx),
			);
			await fleet.wake({ box: idOf("blood-lab") }, ctx);
			assert.equal(fake.boxes.get(idOf("blood-lab"))?.state, "running");
			const template = idOf("ws-hatchway-template");
			await assert.rejects(fleet.remove({ box: template }, ctx), /template/);
			assert.ok(fake.boxes.has(template));
			await assert.rejects(fleet.remove({ box: "nope" }, ctx), /isn't listed/);
			const gone = idOf("rocinante");
			await fleet.remove({ box: gone }, ctx);
			await until(fleet.items, (items) => items.length === 4, within("the delete shown", ctx));
		}, context);
		const ann = await server.client(await person(server, { name: "Ann" }, context), context);
		await assert.rejects(ann.root(async (ctx) => ctx.get(Fleet, {}), context));
	} finally {
		await running.close();
	}
});

for (const [size, viewport] of [
	["desktop", { width: 1280, height: 860, phone: false }],
	["phone", { width: 390, height: 844, phone: true }],
] as const)
	it(`shows Fleet in the sidebar, ${size}`, async () => {
		const fake = await fakeHub();
		fake.addMachine({ id: "m1", name: "codyde-studio", platform: "darwin", version: "1.0.0", status: "ready" });
		fake.addMachine({ id: "m2", name: "m1-pro", platform: "darwin", version: "1.0.0", status: "offline" });
		await boxes(fake);
		const before = process.env.HATCHWAY_ROAM_CONFIG;
		process.env.HATCHWAY_ROAM_CONFIG = fake.config;
		const page = await openPage({ plugins: [ROOT], as: owner, viewport, colorScheme: "dark" }, context);
		const { browser } = page;
		const picture = async (name: string): Promise<void> => {
			const shots = process.env.HATCHWAY_SHOTS;
			if (shots === undefined) return;
			await new Promise((resolve) => setTimeout(resolve, 600));
			await browser.screenshot(join(shots, `fleet-${name}-${size}.png`));
		};
		const seen = (selector: string) => browser.wait(`document.querySelector(${JSON.stringify(selector)}) !== null`);
		const click = (selector: string) =>
			browser.evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
		try {
			await page.open("/?app=pi.coding.app");
			await page.server.host.root(async (ctx) => (await ctx.get(MachineSync, {})).wake({}, ctx), context);
			if (viewport.phone) {
				await seen("[data-coding-rail-open]");
				await click("[data-coding-rail-open]");
			}
			await seen('[data-hatchway-fleet="folded"]');
			await browser.wait('/Fleet7/.test(document.querySelector("[data-hatchway-fleet]").textContent)');
			await picture("closed");
			await click('[data-hatchway-fleet-fold="all"]');
			await seen('[data-hatchway-fleet-sandbox="flint-feed"][data-state="running"]');
			assert.equal(
				await browser.evaluate('document.querySelector("[data-hatchway-fleet-sandbox=blood-lab]")'),
				null,
			);
			await click('[data-hatchway-fleet-fold="asleep"]');
			await seen('[data-hatchway-fleet-sandbox="ws-hatchway-template"]');
			await seen('[data-hatchway-computer="codyde-studio"]');
			await picture("open");
			// No session works on it: a press shows what can be done.
			await click('[data-hatchway-fleet-sandbox="pi-26254e"] button');
			await seen("[data-hatchway-fleet-nap]");
			await picture("menu");
			await click("[data-hatchway-fleet-nap]");
			await seen('[data-hatchway-fleet-sandbox="pi-26254e"][data-state="napping"]');
			await click('[data-hatchway-fleet-more="pi-26254e"]');
			await seen("[data-hatchway-fleet-remove]");
			await click("[data-hatchway-fleet-remove]");
			await browser.wait("/Delete pi-26254e\\?/.test(document.body.textContent)");
			assert.ok(
				[...fake.boxes.values()].some(({ name }) => name === "pi-26254e"),
				"asked first",
			);
			await picture("delete");
			await click('[data-hatchway-fleet-more="ws-hatchway-template"]');
			assert.equal(await browser.evaluate('document.querySelector("[data-hatchway-fleet-wake]")'), null);
		} finally {
			await page.close(context);
			if (before === undefined) delete process.env.HATCHWAY_ROAM_CONFIG;
			else process.env.HATCHWAY_ROAM_CONFIG = before;
			await fake.close();
		}
	});
