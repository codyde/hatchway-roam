// The request code of Hatchway's models on a session's worker: pi-ai's Chat Completions, sent where each request's auth
// says (the server's relay). It lists no models and has no auth of its own: the held provider gives both.

import type { Provider } from "@earendil-works/pi-roam/v1";
import { openAICompletionsApi } from "@earendil-works/pi-roam/v1/worker";
import { GATEWAY_PROVIDER } from "./gateway-models.ts";

export function gatewayProvider(): Provider {
	const streams = openAICompletionsApi();
	return {
		id: GATEWAY_PROVIDER,
		name: "Hatchway",
		auth: { apiKey: { name: "Hatchway", resolve: async () => undefined } },
		chatApis: ["openai-completions"],
		getModels: () => [],
		stream: (model, context, options) => streams.stream(model, context, options),
		streamSimple: (model, context, options) => streams.streamSimple(model, context, options),
	};
}
