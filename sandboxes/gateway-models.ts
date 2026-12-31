// The models of Hatchway's gateway as pi-ai's definitions (`gatewayModels`). The gateway's own list (`GET /v1/models`)
// says which models the account has now, but little about most of them; what it leaves out (context size, prices,
// thinking levels, a provider's quirks) comes from pi.dev's catalogs, the ones Pi Roam's own providers use: OpenRouter's
// for the managed models, ChatGPT's for the account's own plan. All are asked over the gateway's one API, Chat
// Completions. A model no catalog knows is listed with careful defaults.

import type { Api, Model } from "@earendil-works/pi-roam/v1";

/** A pi.dev catalog the gateway's models are looked up in. */
export type CatalogName = "openrouter" | "openai-codex";

/** The catalogs' models by provider, then model id, as pi.dev publishes them. */
export type Catalogs = { readonly [name in CatalogName]: ReadonlyMap<string, Record<string, unknown>> };

/** pi-ai's provider id of the gateway's models. */
export const GATEWAY_PROVIDER = "hatchway";

/** Where a definition's requests go: never used as it stands, each request's auth names the relay's address. */
export const GATEWAY_BASE = "https://hatchway.run/v1";

const LEVELS = ["minimal", "low", "medium", "high", "xhigh", "max"] as const;
const FREE = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
const DEFAULT_CONTEXT = 131_072;
const DEFAULT_OUTPUT = 32_768;

/** The gateway's list `answer` (its JSON) as pi-ai's models; rows that name no model are left out. */
export function gatewayModels(answer: unknown, catalogs: Catalogs): Model<Api>[] {
	const rows = isRecord(answer) && Array.isArray(answer.data) ? answer.data : undefined;
	if (rows === undefined) throw new Error("Hatchway gave an unexpected list of models.");
	const models = new Map<string, Model<Api>>();
	for (const row of rows) {
		const model = isRecord(row) ? gatewayModel(row, catalogs) : undefined;
		if (model !== undefined && !models.has(model.id)) models.set(model.id, model);
	}
	return [...models.values()];
}

function gatewayModel(row: Record<string, unknown>, catalogs: Catalogs): Model<Api> | undefined {
	const id = text(row.id);
	if (id === undefined) return undefined;
	const slug = id.split("/").at(-1) ?? id;
	const personal = row.personal === true;
	const local = id.startsWith("local/");
	const known = local ? undefined : catalogs[personal ? "openai-codex" : "openrouter"].get(personal ? slug : id);
	const input = modalities(row) ?? modalitiesOf(known?.input) ?? ["text"];
	const base = {
		type: "chat",
		id,
		provider: GATEWAY_PROVIDER,
		api: "openai-completions",
		baseUrl: GATEWAY_BASE,
		input,
		contextWindow: count(row.context_length) ?? count(known?.contextWindow) ?? DEFAULT_CONTEXT,
		maxTokens: count(known?.maxTokens) ?? DEFAULT_OUTPUT,
		...(isRecord(known?.inputLimits) ? { inputLimits: known.inputLimits } : {}),
	};
	const name = text(known?.name) ?? text(row.name) ?? slug;
	if (personal) {
		return {
			...base,
			name: `${name} (${text(row.provider_label) ?? "ChatGPT"} plan)`,
			reasoning: true,
			thinkingLevelMap: planLevels(row.supported_reasoning_levels),
			// The plan pays, not the token.
			cost: FREE,
			compat: { ...PLAIN, thinkingFormat: "openai" },
		} as unknown as Model<Api>;
	}
	if (local) {
		// `local/<computer>/<model>` runs on one of the account's computers; `local/<model>` is Hatchway's shared one.
		const computer = id.split("/").length > 2 ? id.split("/")[1] : undefined;
		return {
			...base,
			name: `${name} (${computer ?? "Hatchway"})`,
			reasoning: true,
			// What the Studio's server takes; it always thinks.
			thinkingLevelMap: planLevels(["low", "medium", "high", "xhigh"]),
			cost: FREE,
			compat: { ...PLAIN, thinkingFormat: "openai" },
		} as unknown as Model<Api>;
	}
	return {
		...base,
		// OpenRouter's names repeat the maker: "Google: Gemini 4 Neon".
		name: name.replace(/^[^:]{1,40}: /, ""),
		reasoning: known?.reasoning === true,
		...(isRecord(known?.thinkingLevelMap) ? { thinkingLevelMap: known.thinkingLevelMap } : {}),
		cost: isRecord(known?.cost) ? known.cost : FREE,
		compat: { ...PLAIN, thinkingFormat: "openrouter", ...(isRecord(known?.compat) ? known.compat : {}) },
	} as unknown as Model<Api>;
}

/** What the gateway doesn't take beside plain Chat Completions. */
const PLAIN = { supportsDeveloperRole: false, supportsStore: false, maxTokensField: "max_tokens" };

/** The thinking levels `levels` offers, of those Pi knows, for a model that always thinks: `off` is none of them. */
function planLevels(levels: unknown): Record<string, string | null> {
	const offered = new Set(
		Array.isArray(levels) ? levels.map((level) => (isRecord(level) ? level.effort : level)) : [],
	);
	const map: Record<string, string | null> = { off: null };
	for (const level of LEVELS) map[level] = offered.has(level) ? level : null;
	return map;
}

/** pi.dev's catalog `answer` (its JSON) by model id. */
export function catalogById(answer: unknown): Map<string, Record<string, unknown>> {
	const found = new Map<string, Record<string, unknown>>();
	const visit = (value: unknown, depth: number) => {
		if (depth > 4 || value === null || typeof value !== "object") return;
		if (isRecord(value) && typeof value.id === "string" && typeof value.api === "string") {
			found.set(value.id, value);
			return;
		}
		for (const inner of Object.values(value)) visit(inner, depth + 1);
	};
	visit(answer, 0);
	return found;
}

function modalities(row: Record<string, unknown>): ("text" | "image")[] | undefined {
	return isRecord(row.architecture) ? modalitiesOf(row.architecture.input_modalities) : undefined;
}

function modalitiesOf(value: unknown): ("text" | "image")[] | undefined {
	if (!Array.isArray(value)) return undefined;
	return value.includes("image") ? ["text", "image"] : ["text"];
}

function count(value: unknown): number | undefined {
	return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : undefined;
}

function text(value: unknown): string | undefined {
	return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
