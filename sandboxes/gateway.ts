// Hatchway's models on the server (`HatchwayModels`, a model provider): the account's gateway as a provider of its own
// in the model picker. `GatewayOffered` keeps the list, asked again every few minutes while anyone holds a provider: a
// Studio falls asleep and wakes. A computer's model that leaves the list is kept for a week and says it is offline, so
// a session on it says why it stands still, and never moves to a paid model by itself. A request goes through the relay
// (`gateway-relay.ts`); the Hatchway login stays on the server.

import {
	type Api,
	arr,
	type Context,
	type Ctx,
	epochOf,
	type FacetHost,
	invalid,
	type JsonValue,
	type Model,
	method,
	num,
	obj,
	type PiRoamPrincipal,
	sleep,
	str,
	unknown,
} from "@earendil-works/pi-roam/v1";
import {
	DEFAULT_PROMPT_CACHE,
	ModelCatalog,
	ModelId,
	type ModelProviderInfo,
	ModelsRefreshedAt,
	PromptCache,
	type ProviderTypeId,
	messages as providersMessages,
} from "@earendil-works/pi-roam/v1/providers";
import { formatUserAgent, PI_AI_VERSION, Things, thingServer } from "@earendil-works/pi-roam/v1/server";
import {
	type ModelDefinitionSource,
	ModelRows,
	modelDefinition,
	modelInfo,
	modelRows,
	setPromptCache,
	usableModels,
} from "@earendil-works/pi-roam/v1/server/providers";
import { HatchwayModels } from "./contract.ts";
import { type CatalogName, type Catalogs, catalogById, GATEWAY_PROVIDER, gatewayModels } from "./gateway-models.ts";
import type { GatewayRelay } from "./gateway-relay.ts";
import type { Hub } from "./hub.ts";
import { HubError } from "./hub-client.ts";
import { messages } from "./messages.ts";
import { sandboxesPlugin } from "./plugin.ts";

/** How long the list is used before the gateway is asked again. */
const REFRESH_MS = 5 * 60_000;
/** How often a provider in use looks whether the list is due; so also how soon one that couldn't be had is retried. */
const FOLLOW_MS = 60_000;
/** How long pi.dev's catalogs are used before they are asked for again. */
const CATALOG_MS = 12 * 60 * 60_000;
/** How long a computer's model stays listed after the computer went offline. */
const OFFLINE_MS = 7 * 24 * 60 * 60_000;

/** One pi.dev catalog, as JSON. */
export type FetchCatalog = (name: CatalogName, signal: AbortSignal) => Promise<unknown>;

/** The gateway's models now: their summaries, their definitions, and how the last ask went. */
export const GatewayOffered = sandboxesPlugin.local("gateway-offered", {
	version: 1,
	params: {},
	members: {
		rows: ModelRows,
		catalog: ModelCatalog,
		refreshedAt: ModelsRefreshedAt,
		status: str<"signedIn" | "signInAgain">(),
		definition: method(obj({ model: ModelId }), unknown()),
		refresh: method(obj({})),
		/** Refreshes a list that is due. A failure is told by `catalog` and `status`; the last list stays. */
		follow: method(obj({})),
	},
});

/** The list as last had: each model's definition (JSON) and when its computer went offline (0: it is there). */
const Listed = sandboxesPlugin.document("gateway-models", {
	schema: obj({ at: num(), models: arr(obj({ model: str(), offlineSince: num() })) }),
	version: 1,
	initial: () => ({ at: 0, models: [] }),
	persist: true,
	checkpointWhen: () => true,
});

type Entry = { readonly model: Model<Api>; readonly offlineSince: number };

const PromptCacheValue = sandboxesPlugin.thingValue(HatchwayModels, "prompt-cache", {
	version: 1,
	schema: PromptCache,
	empty: DEFAULT_PROMPT_CACHE,
});

/** The kind's model definitions (`ModelDefinitions`). */
export const GATEWAY_DEFINITIONS: ModelDefinitionSource = {
	kind: HatchwayModels.name,
	definition: async (_thing, model, ctx) => {
		const offered = await ctx.get(GatewayOffered, {});
		return ((await offered.definition({ model }, ctx)) ?? undefined) as JsonValue | undefined;
	},
};

/** Serves the gateway's list and the provider kind on `host`. */
export function serveGateway(
	host: FacetHost<PiRoamPrincipal>,
	{ hub, relay, fetchCatalog = piDevCatalog }: { hub: Hub; relay: GatewayRelay; fetchCatalog?: FetchCatalog },
): void {
	host.serve(GatewayOffered, (_params, self) => {
		const listed = self.document(Listed);
		const problem = self.writable<
			{ readonly kind: "none" | "signed-out" } | { readonly kind: "failed"; why: string }
		>({
			kind: "none",
		});
		const entries = () => entriesOf(listed.value.models);
		let catalogs: { readonly at: number; readonly all: Catalogs } | undefined;
		let line: Promise<unknown> = Promise.resolve();

		const catalogsNow = async (signal: AbortSignal | undefined): Promise<Catalogs> => {
			if (catalogs !== undefined && Date.now() - catalogs.at < CATALOG_MS) return catalogs.all;
			const ask = async (name: CatalogName) => {
				const limit = AbortSignal.timeout(10_000);
				try {
					return catalogById(await fetchCatalog(name, signal ? AbortSignal.any([signal, limit]) : limit));
				} catch {
					return catalogs?.all[name] ?? new Map<string, Record<string, unknown>>();
				}
			};
			const [openrouter, codex] = await Promise.all([ask("openrouter"), ask("openai-codex")]);
			const all: Catalogs = { openrouter, "openai-codex": codex };
			if (openrouter.size > 0 && codex.size > 0) catalogs = { at: Date.now(), all };
			return all;
		};

		const ask = async (ctx: Context): Promise<void> => {
			try {
				const answer = await hub.models(ctx);
				const now = await catalogsNow(ctx.abortSignal);
				const models = usableModels(gatewayModels(answer, now), "Hatchway's list of models") as Model<Api>[];
				const next = follow(entries(), models, now, Date.now());
				await listed.change((draft) => {
					draft.at = Date.now();
					draft.models = next.map(({ model, offlineSince }) => ({ model: JSON.stringify(model), offlineSince }));
				}, ctx);
				problem.set({ kind: "none" });
			} catch (error) {
				if (ctx.abortSignal?.aborted === true) throw error;
				const why = error instanceof Error ? error.message : String(error);
				problem.set(
					error instanceof HubError && error.kind === "signed-out"
						? { kind: "signed-out" }
						: { kind: "failed", why },
				);
				throw error;
			}
		};
		/** One ask at a time. */
		const refresh = (ctx: Context): Promise<void> => {
			const run = line.then(() => ask(ctx));
			line = run.catch(() => {});
			return run;
		};
		return {
			rows: modelRows(
				self,
				self.derive([listed], ([now]) => entriesOf(now.models).map(({ model }) => modelInfo(model))),
			),
			catalog: self.derive(
				[listed, problem],
				([now, last]): ModelCatalog =>
					// A list from before still serves: only with none is the failure what people should see.
					last.kind === "failed" && now.models.length === 0
						? { kind: "failed", message: messages.message("gatewayUnlisted"), details: last.why }
						: { kind: "listed" },
			),
			refreshedAt: self.derive(
				[listed],
				([now]): ModelsRefreshedAt =>
					now.at === 0 ? { kind: "never" } : { kind: "refreshed", at: epochOf(now.at) },
			),
			status: self.derive([problem], ([last]) =>
				last.kind === "signed-out" ? ("signInAgain" as const) : ("signedIn" as const),
			),
			definition: async ({ model }) => {
				const found = entries().find((entry) => entry.model.id === model);
				return found === undefined ? null : modelDefinition(found.model);
			},
			refresh: async (_args, ctx) => {
				await refresh(ctx);
				return null;
			},
			follow: async (_args, ctx) => {
				const age = Date.now() - listed.value.at;
				if (age < 0 || age >= REFRESH_MS) await refresh(ctx).catch(() => ctx.abortSignal?.throwIfAborted());
				return null;
			},
		};
	});

	thingServer(host, HatchwayModels, {
		policy: { restrict: {} },
		values: [PromptCacheValue],
		// The models are the account's of this Pi's owner: nobody else may hand them out.
		making: async ({ by }, ctx) => {
			await requireOwner(by, ctx);
			// Its models are there once it is: a session can be started on one at once.
			const offered = await ctx.get(GatewayOffered, {});
			try {
				await offered.refresh({}, ctx);
			} catch (error) {
				if (ctx.abortSignal?.aborted === true) throw error;
				if (offered.status.value !== "signInAgain") return; // It says itself that they can't be listed now.
				throw invalid("args", "hatchway-sandboxes: signed out of Hatchway", {
					message: messages.message("signedOut"),
				});
			}
		},
		implement: ({ thing, self }) => {
			const offered = self.get(GatewayOffered, {});
			const promptCache = PromptCacheValue.at(self, thing);
			// Only while a session or a page holds the provider.
			self.onLive(async (ctx) => {
				for (;;) {
					await offered.follow({}, ctx);
					await sleep(FOLLOW_MS, ctx);
				}
			});
			return {
				info: self.derive(
					[offered.status, offered.catalog],
					([status, catalog]): ModelProviderInfo => ({
						providerType: GATEWAY_PROVIDER as ProviderTypeId,
						providerName: "Hatchway",
						method: "oauth",
						status,
						catalog,
					}),
				),
				models: self.list("models", offered.rows).value,
				modelsRefreshedAt: self.derive([offered.refreshedAt], ([at]) => at),
				promptCache: promptCache.value,
				authorize: async () => ({ auth: await relay.auth(), source: "Hatchway" }),
				signInAgain: async () => {
					throw invalid("args", "hatchway-sandboxes: Hatchway signs in outside Pi", {
						message: messages.message("signedOut"),
					});
				},
				refreshModels: async (_args, ctx) => {
					try {
						await offered.refresh({}, ctx);
					} catch (error) {
						if (ctx.abortSignal?.aborted === true) throw error;
						const signedOut = offered.status.value === "signInAgain";
						throw invalid("args", "hatchway-sandboxes: the models were not refreshed", {
							message: signedOut ? messages.message("signedOut") : providersMessages.message("refreshFailed"),
						});
					}
					return null;
				},
				setPromptCache: (change, ctx) => setPromptCache(promptCache, change, ctx),
			};
		},
	});
}

/** The stored list's models: written by `ask`, of definitions checked then. */
function entriesOf(stored: readonly { readonly model: string; readonly offlineSince: number }[]): Entry[] {
	return stored.map(({ model, offlineSince }) => ({ model: JSON.parse(model) as Model<Api>, offlineSince }));
}

/**
 * The next list: `now`'s models, and those of the account's own computers that left it since, said to be offline. A
 * model whose details no catalog could be asked for keeps those it had.
 */
export function follow(before: readonly Entry[], now: readonly Model<Api>[], catalogs: Catalogs, at: number): Entry[] {
	const had = new Map(before.map((entry) => [entry.model.id, entry]));
	const next: Entry[] = now.map((model) => {
		const last = had.get(model.id);
		had.delete(model.id);
		const unread = catalogs[model.id.startsWith("chatgpt/") ? "openai-codex" : "openrouter"].size === 0;
		const keep = unread && last !== undefined && !model.id.startsWith("local/");
		return { model: keep ? last.model : model, offlineSince: 0 };
	});
	for (const { model, offlineSince } of had.values()) {
		if (!/^local\/[^/]+\/./.test(model.id)) continue;
		const since = offlineSince === 0 ? at : offlineSince;
		if (at - since > OFFLINE_MS) continue;
		next.push({
			model: offlineSince === 0 ? { ...model, name: offlineName(model.name) } : model,
			offlineSince: since,
		});
	}
	return next;
}

function offlineName(name: string): string {
	return name.endsWith(")") ? `${name.slice(0, -1)}, offline)` : `${name} (offline)`;
}

async function requireOwner(by: { readonly kind: string }, ctx: Ctx<PiRoamPrincipal>): Promise<void> {
	const things = await ctx.get(Things, {});
	const owner = await things.owner({}, ctx);
	if (by.kind === "person" && (by as { person?: unknown }).person === owner) return;
	throw invalid("args", "hatchway-sandboxes: only this Pi's owner adds the account's models", {
		message: messages.message("gatewayOwnerOnly"),
	});
}

/** pi.dev's catalog of provider `name`: public, asked as Pi Roam's own providers ask. */
async function piDevCatalog(name: CatalogName, signal: AbortSignal): Promise<unknown> {
	const response = await fetch(
		`https://pi.dev/api/models/providers/${name}?types=chat&pi-version=${encodeURIComponent(PI_AI_VERSION)}`,
		{
			signal,
			headers: {
				accept: "application/json",
				"user-agent": formatUserAgent({ client: "pi-roam", version: PI_AI_VERSION }),
			},
		},
	);
	if (!response.ok) throw new Error(`pi.dev answered ${response.status}`);
	return response.json();
}
