# Hatchway's models

The account's model gateway as a model provider of Pi Roam (`HatchwayModels`, kind `hatchway-sandboxes.models`): the managed models, those of the account's ChatGPT plan, and those its own computers run. Off until this Pi's owner adds it: Global Settings, New here, Model provider, Hatchway.

- **Who may use it.** Every session at or below the place it is in, and so everyone who may write there: a guest's message in a shared session is answered by the session's model, on the owner's account, plan models included (the owner's decision). Only this Pi's owner can add the provider, so a guest who edits a project can't hand the account out further.
- **The login stays on the server.** The Hatchway token can do everything on the account. A session's worker makes its model requests itself, so it gets a pass for a relay on 127.0.0.1 (`gateway-relay.ts`) in place of the token; the relay takes chat completions only.
- **The list** (`gateway.ts`) is `GET /v1/models`, asked every five minutes while a session or page holds the provider, kept over restarts, and on Refresh.
- **Details.** The gateway sends few of them. Context sizes, prices, thinking levels and quirks come from pi.dev's public catalogs (OpenRouter's, and ChatGPT's for plan models), twice a day (`gateway-models.ts`). Plan and local models cost nothing per token, so they count as $0.
- **A computer that is offline.** Its models stay listed for a week as "offline"; a request then fails with the hub's own reason. A local model never moves to a paid one: neither here nor at the hub.

Not yet: Hatchway's usage and limits in Settings; a token for models only, which the hub can make in the browser alone.
