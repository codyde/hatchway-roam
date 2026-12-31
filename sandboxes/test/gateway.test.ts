// gateway.test.ts: Hatchway's models as a model provider: the definitions composed from the gateway's list and pi.dev's
// catalogs, a computer's model that goes offline, the relay (only a pass reaches it, the login never leaves), the
// provider contract, who may add it, and a guest's message answered by the model the session uses.

import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { afterEach, beforeEach, describe, it } from "node:test";
import {
	type Ctx,
	BACKGROUND_CONTEXT as context,
	idOf,
	type PiRoamPrincipal,
	type SessionId,
	ThingsList,
	until,
	uuidv7,
	Workspace,
	type WorkspaceId,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import type { ProviderId } from "@earendil-works/pi-roam/v1/providers";
import { makeThing, makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { AgentConversation, AgentKind, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { ids, modelProviderCases, owner, type PagePerson, person, within } from "@earendil-works/pi-roam/v1/testing";
import { HatchwayModels } from "../contract.ts";
import { follow } from "../gateway.ts";
import { type Catalogs, catalogById, gatewayModels } from "../gateway-models.ts";
import { GatewayRelay } from "../gateway-relay.ts";
import { type FakeHub, fakeHub } from "./fake-hub.ts";
import { type Running, startServer } from "./support.ts";

const LIST = [
	{
		id: "chatgpt/gpt_1/gpt-9",
		name: "GPT-9",
		personal: true,
		provider_label: "ChatGPT",
		supported_reasoning_levels: [{ effort: "low" }, { effort: "high" }, { effort: "ultra" }],
	},
	{ id: "maker/quick", owned_by: "openrouter", architecture: { input_modalities: ["text"] } },
	{ id: "maker/unknown", owned_by: "openrouter" },
	{ id: "local/studio/muse", name: "Muse", owned_by: "local", local: true, context_length: 131072 },
];
const OPENROUTER = {
	"maker/quick": {
		id: "maker/quick",
		name: "Maker: Quick",
		api: "openai-completions",
		baseUrl: "https://openrouter.ai/api/v1",
		reasoning: true,
		thinkingLevelMap: { off: "none", low: "low" },
		input: ["text", "image"],
		cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 500_000,
		maxTokens: 9_000,
	},
};
const CODEX = {
	"gpt-9": {
		id: "gpt-9",
		name: "GPT-9 Star",
		api: "openai-codex-responses",
		baseUrl: "https://chatgpt.com",
		input: ["text", "image"],
		cost: { input: 8, output: 40, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 272_000,
		maxTokens: 128_000,
	},
};
const CATALOGS: Catalogs = { openrouter: catalogById(OPENROUTER), "openai-codex": catalogById(CODEX) };
const NONE: Catalogs = { openrouter: new Map(), "openai-codex": new Map() };
const FAKE_CATALOG = Symbol.for("hatchway-roam.fake-catalog");
const compose = (rows = LIST, catalogs = CATALOGS) => gatewayModels({ data: rows }, catalogs);

describe("the definitions", () => {
	it("takes what the gateway leaves out from the catalogs, and always asks over the gateway's own API", () => {
		const [gpt, quick, unknown, muse] = compose();
		assert.equal(gpt?.name, "GPT-9 Star (ChatGPT plan)");
		assert.equal(gpt.contextWindow, 272_000);
		assert.equal(gpt.cost.output, 0, "the plan pays");
		assert.deepEqual(gpt.thinkingLevelMap, {
			off: null,
			minimal: null,
			low: "low",
			medium: null,
			high: "high",
			xhigh: null,
			max: null,
		});
		assert.equal(quick?.name, "Quick");
		assert.deepEqual(quick.input, ["text"], "the gateway's word on images wins");
		assert.equal(quick.cost.output, 2);
		assert.equal(unknown?.contextWindow, 131_072, "a model no catalog knows is still listed");
		assert.equal(muse?.name, "Muse (studio)");
		for (const model of compose()) {
			assert.equal(model.api, "openai-completions");
			assert.equal(model.baseUrl, "https://hatchway.run/v1");
		}
	});

	it("keeps a computer's model for a week once it is gone, and no other", () => {
		const first = follow([], compose(), CATALOGS, 1_000);
		const without = compose(LIST.slice(1, 2));
		const gone = follow(first, without, CATALOGS, 2_000);
		assert.deepEqual(
			gone.map(({ model }) => model.name),
			["Quick", "Muse (studio, offline)"],
		);
		const later = follow(gone, without, CATALOGS, 3_000);
		assert.equal(later[1]?.model.name, "Muse (studio, offline)", "said once");
		assert.equal(follow(later, without, CATALOGS, 2_000 + 8 * 86_400_000).length, 1);
		assert.equal(
			follow(later, compose(), CATALOGS, 4_000).find(({ model }) => model.id === "local/studio/muse")?.model.name,
			"Muse (studio)",
		);
	});

	it("keeps the details it had while the catalogs can't be asked", () => {
		const next = follow(follow([], compose(), CATALOGS, 1), compose(LIST, NONE), NONE, 2);
		assert.equal(next.find(({ model }) => model.id === "maker/quick")?.model.contextWindow, 500_000);
	});
});

describe("the relay", () => {
	let fake: FakeHub;
	let relay: GatewayRelay;
	let login: { url: string; token: string } | undefined;
	beforeEach(async () => {
		fake = await fakeHub();
		login = { url: fake.url, token: fake.token };
		relay = new GatewayRelay(() => login);
	});
	afterEach(async () => {
		relay.close();
		await fake.close();
	});
	const ask = async (pass: string, path = "/chat/completions", model = "maker/quick", signal?: AbortSignal) =>
		fetch(`${(await relay.auth()).baseUrl}${path}`, {
			method: "POST",
			headers: { authorization: `Bearer ${pass}`, "x-session-id": "secret", "content-type": "application/json" },
			body: JSON.stringify({ model, stream: true, messages: [] }),
			signal,
		});

	it("puts the login in the pass's place and streams the answer", async () => {
		const { apiKey } = await relay.auth();
		assert.notEqual(apiKey, fake.token);
		const answer = await ask(apiKey);
		assert.equal(answer.status, 200);
		assert.match(await answer.text(), /Hello from maker\/quick\./);
		assert.ok(!fake.gateway.asked[0]?.headers.includes("x-session-id"), "nothing else goes along");
	});

	it("refuses another pass, the login itself and every other path, and says when signed out", async () => {
		const { apiKey } = await relay.auth();
		assert.equal((await ask("nope")).status, 401);
		assert.equal((await ask(fake.token)).status, 401);
		assert.equal((await ask(apiKey, "/../api/boxes")).status, 404);
		assert.equal(fake.gateway.asked.length, 0);
		login = undefined;
		const out = await ask(apiKey);
		assert.equal(out.status, 401);
		assert.match(await out.text(), /isn't signed in to Hatchway/);
		login = { url: "http://127.0.0.1:1", token: "t" };
		const away = await ask(apiKey);
		assert.equal(away.status, 502);
		assert.match(await away.text(), /can't be reached/);
	});

	it("stops the model when the session stops", async () => {
		const stop = new AbortController();
		const answer = await ask((await relay.auth()).apiKey, undefined, "maker/endless", stop.signal);
		await answer.body?.getReader().read();
		stop.abort();
		for (let i = 0; i < 200 && fake.gateway.stopped === 0; i++) await new Promise((r) => setTimeout(r, 10));
		assert.equal(fake.gateway.stopped, 1);
	});
});

let running: Running | undefined;
const root = <T>(fn: (ctx: Ctx<PiRoamPrincipal>) => Promise<T>): Promise<T> => running!.server.host.root(fn, context);
const as = async <T>(who: PagePerson, fn: (ctx: Ctx<PiRoamPrincipal>) => Promise<T>): Promise<T> =>
	(await running!.server.client(who, context)).root(fn, context);

/** A place with the provider made by the owner, a guest in it, and a session on `model`. */
async function place(model = "maker/quick") {
	(globalThis as Record<symbol, unknown>)[FAKE_CATALOG] = async (name: string) =>
		name === "openrouter" ? OPENROUTER : CODEX;
	running = await startServer({}, (fake) => fake.gateway.models.push(...LIST));
	const maker = await owner(running.server, context);
	const ann = await person(running.server, { name: "Ann" }, context);
	const bo = await person(running.server, { name: "Bo" }, context);
	const by = { kind: "person", person: maker.person } as const;
	const made = await root(async (ctx) => {
		const things = await ctx.get(Things, {});
		const pi = await things.pi({}, ctx);
		const { thing } = await makeThing(
			things,
			HatchwayModels,
			{ workspace: pi, name: "Hatchway", input: {}, by },
			ctx,
		);
		const { workspace } = await makeWorkspace(
			things,
			SessionWorkspace,
			{
				workspace: pi,
				name: "Shared",
				input: { model: { provider: thing as unknown as ProviderId, model: ids.model(model), thinking: "low" } },
				by,
			},
			ctx,
		);
		return { pi, provider: thing as unknown as ProviderId, session: workspace as SessionId };
	});
	await as(maker, async (ctx) => {
		const share = withTicks(await ctx.get(Workspace, { workspace: made.session }), "share")!;
		await share.setRole({ party: { kind: "person", person: ann.person }, role: "participant" }, ctx);
	});
	return { ...made, maker, ann, bo };
}

/** `who` sends a message to session `session`; the answer's text, or why there is none. */
function send(who: PagePerson, session: SessionId): Promise<string> {
	return as(who, async (ctx) => {
		const things = await ctx.get(ThingsList, { workspace: session, kind: AgentKind.name, from: "" });
		const [row] = (await until(things.list, (list) => list.rows.length > 0, within("the agent's row", ctx))).rows;
		const agent = await ctx.get(AgentKind.contract, { workspace: session, thing: idOf(AgentKind, row!)! });
		const main = (await until(agent.main, (key) => key !== null, within("the main conversation", ctx)))!;
		const feed = await ctx.get(AgentConversation, { session, conversation: main });
		await withTicks(feed, "send")!.submit({ parts: ["Hi!"], whenBusy: "steer", requestId: uuidv7() }, ctx);
		const read = withTicks(feed, "read")!;
		const view = await until(
			read.view,
			(now) => /"pi\.assistant"/.test(JSON.stringify(now)),
			within("the answer", ctx),
		);
		return JSON.stringify(view);
	});
}

describe("the provider", () => {
	afterEach(async () => {
		await running?.close();
		running = undefined;
		delete (globalThis as Record<symbol, unknown>)[FAKE_CATALOG];
	});

	modelProviderCases("Hatchway's models", async () => {
		const { session, provider, maker, ann, bo } = await place();
		return {
			host: running!.server.host,
			Kind: HatchwayModels,
			workspace: session as WorkspaceId,
			provider,
			maker,
			reader: ann,
			outsider: bo,
			agent: { kind: "worker", session },
		} as never;
	});

	it("is added by this Pi's owner only", async () => {
		const { ann } = await place();
		await assert.rejects(
			root(async (ctx) => {
				const things = await ctx.get(Things, {});
				const by = { kind: "person", person: ann.person } as const;
				await makeThing(
					things,
					HatchwayModels,
					{ workspace: await things.pi({}, ctx), name: "Mine", input: {}, by },
					ctx,
				);
			}),
			/owner/,
		);
	});

	it("isn't added while this Mac is signed out of Hatchway", async () => {
		running = await startServer({}, (fake) => writeFileSync(fake.config, "{}"));
		const { person: maker } = await owner(running.server, context);
		await assert.rejects(
			root(async (ctx) => {
				const things = await ctx.get(Things, {});
				const by = { kind: "person", person: maker } as const;
				const input = { workspace: await things.pi({}, ctx), name: "Hatchway", input: {}, by };
				await makeThing(things, HatchwayModels, input, ctx);
			}),
			/signed out/,
		);
	});

	it("answers a guest's message in a shared session with the session's model", async () => {
		const { ann, session } = await place();
		assert.match(await send(ann, session), /Hello from maker\/quick\./);
		const asked = running!.fake.gateway.asked.at(-1);
		assert.equal(asked?.model, "maker/quick");
		assert.deepEqual(asked.body.reasoning, { effort: "low" });
	});

	it("says the gateway's reason when a computer is offline, and asks no other model", async () => {
		const { maker, session } = await place("local/studio/muse");
		running!.fake.gateway.refusal = {
			status: 400,
			message: "studio is offline or its local model server isn't running",
		};
		assert.match(await send(maker, session), /studio is offline/);
		assert.ok(running!.fake.gateway.asked.every(({ model }) => model === "local/studio/muse"));
	});
});
