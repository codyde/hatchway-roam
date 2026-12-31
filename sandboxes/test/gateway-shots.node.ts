// Screenshots of Hatchway's models into .shots/gateway: the make form, the provider's Settings and the model picker of a
// session on one of them, dark on a desktop and light on a phone, with the look plugin's stillwater applied.

import { mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { makeThing, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { ids, openPage, owner, targetPath, thingsStore } from "@earendil-works/pi-roam/v1/testing";
import { HatchwayModels } from "../contract.ts";
import { fakeHub } from "./fake-hub.ts";
import { ROOT } from "./support.ts";
import { THEME } from "./theme.node.ts";

const OUT = resolve(fileURLToPath(new URL("../../.shots/gateway", import.meta.url)));
const FAKE_CATALOG = Symbol.for("hatchway-roam.fake-catalog");

export async function captureGatewayShots(): Promise<{ failures: string[] }> {
	await mkdir(OUT, { recursive: true });
	const failures: string[] = [];
	const fake = await fakeHub();
	fake.gateway.models.push(
		{ id: "chatgpt/gpt_1/gpt-6.3-astra", name: "GPT-6.3 Astra", personal: true, provider_label: "ChatGPT" },
		{ id: "google/gemini-4-neon", name: "Gemini 4 Neon", architecture: { input_modalities: ["text", "image"] } },
		{ id: "local/codyde-studio/glimmer_1_5", name: "Muse Glimmer 1.5", context_length: 131072 },
	);
	const before = process.env.HATCHWAY_ROAM_CONFIG;
	process.env.HATCHWAY_ROAM_CONFIG = fake.config;
	(globalThis as Record<symbol, unknown>)[FAKE_CATALOG] = async () => ({});
	try {
		for (const { scheme, width, height, phone } of [
			{ scheme: "dark", width: 1440, height: 900, phone: false },
			{ scheme: "light", width: 390, height: 844, phone: true },
		] as const) {
			const page = await openPage(
				{
					plugins: [ROOT, ...THEME],
					as: owner,
					viewport: { width, height, phone },
					colorScheme: scheme,
				},
				context,
			);
			const { browser } = page;
			const shoot = async (name: string) => {
				await browser.evaluate(`(async () => {
					const root = document.documentElement;
					for (const at of ["theme", "scene"]) root.setAttribute("data-hatchway-" + at, "stillwater");
					root.setAttribute("data-hatchway-type", "hatchway");
					await document.fonts.ready;
					await new Promise((done) => setTimeout(done, 400));
					return true;
				})()`);
				const wide = await browser.evaluate<number>("document.documentElement.scrollWidth - innerWidth");
				if (wide > 1) failures.push(`${name} ${scheme}: scrolls sideways by ${wide}px`);
				await browser.screenshot(join(OUT, `${name}-${scheme}-${width}.png`));
			};
			try {
				const store = await thingsStore(page.server.host, context);
				const by = { kind: "person", person: page.as.person } as const;
				const { thing } = await page.server.host.root(
					async (ctx) =>
						makeThing(
							await ctx.get(Things, {}),
							HatchwayModels,
							{ workspace: store.pi, name: "Hatchway", input: {}, by },
							ctx,
						),
					context,
				);
				await page.open(
					targetPath(
						[store.pi],
						{ kind: "thing", workspace: store.pi, thing: thing as never },
						{ kind: "settings" },
					),
				);
				await browser.wait('document.querySelector("[data-hatchway-models-settings]")?.textContent.includes("3")');
				await shoot("settings");
				const session = await store.makeWorkspace(
					{
						kind: SessionWorkspace.name,
						workspace: store.pi,
						name: "Fix login",
						input: {
							model: {
								provider: thing,
								model: ids.model("local/codyde-studio/glimmer_1_5"),
								thinking: "medium",
							},
						},
						by,
					} as never,
					context,
				);
				await page.open(`/?app=pi.coding.app`);
				await page.open(
					targetPath([store.pi, session as never], { kind: "workspace", workspace: session as never }),
				);
				await browser.wait('[...document.querySelectorAll("button")].some((b) => /Muse/.test(b.textContent))');
				await browser.evaluate(
					'[...document.querySelectorAll("button")].find((b) => /Muse/.test(b.textContent)).click()',
				);
				await browser.wait("/Gemini 4 Neon/.test(document.body.textContent)");
				await shoot("picker");
			} finally {
				await page.close(context).catch(() => {});
			}
		}
	} finally {
		if (before === undefined) delete process.env.HATCHWAY_ROAM_CONFIG;
		else process.env.HATCHWAY_ROAM_CONFIG = before;
		delete (globalThis as Record<symbol, unknown>)[FAKE_CATALOG];
		await fake.close();
	}
	return { failures };
}
