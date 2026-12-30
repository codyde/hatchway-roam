# Previews and links

The agent starts a server in its sandbox; the person sees it beside the conversation, and can make a public link.

Pi Roam has port forwards (`pi.ports`): agents' tools `pi__ports__forwards__open({ port, name?, public? })`, `list`, `close`, a card in the transcript, a Settings page. A machine kind takes part by contributing a **carrier** (`ForwardCarriers`, `/v1/server/ports`). So this plugin is the carrier for `Sandbox`, and agents and people use Pi Roam's own.

- **Private** (the default): a small HTTP and WebSocket proxy in Pi's server, one per forward, on `127.0.0.1` at a port of its own, each connection carried to the sandbox's port through the sandbox's door (`port`, so also to a server on localhost only). Its address is `url`. It serves only requests whose `Host` is its own address (a page elsewhere must not reach it by a DNS trick), adds nothing of ours to what the app sees, wakes a napping sandbox, and holds no connection open while nobody uses it (an open one keeps the sandbox awake). A port nobody listens on gets a plain page that says so and tries again.
- **Public**: a Hatchway exposure, `POST /api/exposures` `{ box, port, name, visibility: "public" }` with an Idempotency-Key, gives `https://<name>.hatchway.run`; `publicUrl`. Going private again deletes the exposure. Names are first come: derive one from the session's or project's name and add a few characters when taken. The hub refuses some ports (22, 3389, 5900, 5901, 6080, 9222, 11435, 11436): refuse them with its words.
- **An agent may open a private preview freely. A public link is a person's decision.** An agent's `public: true` opens it private and raises a request to the session's people ("Make port 3000 public? Anyone with the link can open it."); on yes it goes public and the agent hears so. Find Pi Roam's own way for server code to raise and follow a request (`docs/target-api.md` section 13, recipes "I want a person to approve an agent's tool call", `rc-approvals`). If the carrier can't, open it private and answer the agent that a person can make it public from the card or the Preview pane, and report it.
- **The Preview pane**: a side view of a session (`sidePart`) whose machine is a sandbox: which preview (when several), its address with Reload and Open in browser, desktop or phone width, **Make public link** / **Make private** and Copy link, and the page in a frame. The frame needs the page's CSP to allow it: a plugin can add sources (`plugins/html-widgets/server.ts`, `FRAME_SOURCES`); allow only these proxies' addresses, sandbox the frame. An app that refuses frames: say so and offer the browser. It opens by itself the first time an agent opens a preview in a session someone is watching, if a public call allows it, and never again after it was closed.
- A page reached from another device (a phone over Radius) can't open a `127.0.0.1` address: there the pane says so and offers the public link.
- Archived or deleted sessions: their proxies stop and their public links are taken down; a restored session has its private ones back, never its public ones by itself.
- Connected computers have no carrier in this version.

Hub: `GET /api/exposures`, `POST`, `PATCH /api/exposures/:id` `{ port?, visibility? }`, `DELETE`; rows `{ id, name, hostname, url, port, visibility, box, box_id, runner_online }`; private ones have no `url`. Source: `crates/vmhub/src/exposures.rs`, `preview.rs`.

## As built

- **Carrier**: `previews.ts` contributes the `Sandbox` kind's `ForwardCarrier`. A forward is one row in the plugin's own
  table (`forward-store.ts`), keyed by machine and `p<port>`: its name, opener, public state, hub exposure id, local
  proxy port, any open request, and whether its session is archived. The ports plugin's own tools and card work
  unchanged; `list` shows the proxy's address (and the public one once public).
- **Proxy** (`proxy.ts`): one `node:http` server per forward on `127.0.0.1` at a free port. HTTP and WebSocket go
  through the sandbox's door (`port`, so also to a server on localhost only) to the sandbox's port. All proxies share one tunnel pool (`TunnelPool`, 8 tunnels at most:
  the hub's 16 less room for the door and other tools): a pooled HTTP/1.1 connection is reused for a few seconds
  after its last use and then closed, so no tunnel stays open while nobody uses it; requests beyond the tunnels wait
  in line. Each pool key is a forward, and closing or archiving it closes its tunnels.
- **Public links**: a person's `Make public link` creates `POST /api/exposures` `{box, port, name, visibility:
  "public"}` with an `Idempotency-Key`. The name comes from the session's name (its workspace's `answerOf` name) and
  the port, in a DNS label; when the hub says the name is taken or reserved, a few random hex characters are added
  (up to five tries). `Make private` deletes the exposure and clears the address. The ports the hub never exposes
  publicly (22, 3389, 5900, 5901, 6080, 9222, 11435, 11436) are refused with the hub's own sentence, before any
  exposure is made.
- **An agent's public ask**: `public: true` from an agent's tool opens the private preview and raises a
  `hatchway-sandboxes.public` request from the server (`raiseAsServer`, `by: { kind: "agent", session }`) at the
  session, answered by a person at Participant or above. Server-raised requests place no transcript card and no
  notice; the request shows in the Inbox and in the Preview pane (`PreviewAsks`, with the default Allow/Decline
  form). The server follows it with `RequestOutcomeOf`; a resolved request makes the preview public, a decline,
  decline-like closure or expiry leaves it private. The agent is not told by a new turn: its next `list` shows the
  public address (the tool answer it already got says private).
- **Archive, restore, removal**: archiving a session stops its proxies, deletes its exposures, marks its rows
  archived and clears their public state. A restore waits for the session to be live again and starts the private
  proxies, never the public links. Removing a session (and the plugin's `SessionRemoved` step) deletes its exposures
  and forgets its rows.
- **Preview pane** (`preview-pane.tsx`, side part `hatchway-sandboxes.preview`): the session's sandbox previews from
  `ForwardsOn` (Pi Roam's own, so only someone who may read the machine's port forwards sees them), a tab per
  preview when there are several, the private address with Reload, Open in browser, Copy link and desktop/phone
  width, Make public link / Make private (the ports kind's `manage` tick, an owner's), the public address with Copy
  link, the open ask's form, and the page in a sandboxed iframe (`sandbox="allow-scripts allow-same-origin
  allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads"`, `referrerpolicy=
  "no-referrer"`). A frame that doesn't fire `load` within 3 s is reported as refusing frames, with Open in browser.
  A page whose host isn't loopback (another device) says the `127.0.0.1` address can't be opened there and offers
  the public link.
- **CSP**: the server contributes `frame-src` to the `Http` registry from a writable listing only its running proxy
  addresses (`http://127.0.0.1:<port>`); stopping a proxy takes its address out. No sandbox or hub address is ever a
  frame source.
- **Opening by itself**: a header part (`PreviewOpener`) watches the session's previews; the first time one appears
  while someone watches the session (and `useSessionSide()` exists) it stores `opened` for the session in
  localStorage and opens the pane without focus. Once the pane has been closed (or unmounted after being shown),
  the session's key becomes `closed` and it never opens by itself again.

## What the proxy trusts, and why

- **Only its own `Host`**: `127.0.0.1:<its port>`. Browsers reach it at that address; a page elsewhere that resolves
  its own name to `127.0.0.1` (DNS rebinding) sends another `Host` and is refused with 403. Requests without a
  `Host`, or with an absolute request target, are refused too.
- **Nothing of Pi's**: the proxy adds no credential and no identifying header. An app's cookies are kept under
  a name prefix of its preview's own, so the app gets back exactly what it set, and never Pi's cookies or another
  preview's (`proxy-headers.ts`, which also maps `Origin`, `Referer` and `Location` between the two ports and takes
  frame refusals off). No
  hub token is ever placed in a page, a header, an error or a log; the hub is reached only by the server's
  `hubClient`.
- **Nothing of its own**: it does not add `X-Forwarded-*`, `Forwarded` or `X-Real-IP`, and drops those (and
  hop-by-hop headers, `Expect`) from what it receives. `Host` is rewritten to the app's own loopback address
  (`127.0.0.1:<port>`). The app's own `Authorization` header passes unchanged: the app's login is the app's matter.
- **Cross-site requests**: a request from another page arrives with its own `Origin` and no token from us, as on
  any local dev server; the app's own checks (Origin, CSRF tokens) are its own
  matter. GET and POST alike cross the proxy with exactly the headers the browser sent, minus those above.
- **WebSocket upgrades**: same `Host` check; the handshake passes through and after `101` the tunnel carries bytes
  both ways until either side closes. A tunnel that can't be opened is a 502 with a short plain answer.
- **The app's view of a failed connection**: a tunnel that can't be opened asks the hub for the box: gone → 404
  "This sandbox was deleted at Hatchway"; offline → 503 "The sandbox isn't reachable right now" with a 2 s retry;
  signed out → "This Mac isn't signed in to Hatchway"; otherwise → 502 "Nothing is listening on port N yet" with a
  2 s meta refresh. A tunnel that opened but got no answer in 120 s gets "The app didn't answer". The proxy asks
  the door, which wakes a napping sandbox.

## Not yet, or limited

- A server-raised public ask has no transcript card and no wake notice (see above).
- A script reading `document.cookie` sees the prefixed names; apps whose server reads the cookie work as usual.
- The pane's frame-refused and another-device paths are not covered by an automated page test (the frame one is a
  3 s load timeout; the other device needs a non-loopback page address).
- Connected computers and This Pi have no carrier: their ports don't forward through this plugin.

## Public links and localhost

The hub dials the sandbox's network address, where a dev server on localhost doesn't answer. While a port is public,
`door.py` listens there for it and carries to localhost, only as long as the app itself listens on localhost alone. A
link's name ends in eight random characters, so nobody finds it by guessing; anyone who has it can open it. Vite is told
to accept `.hatchway.run` hosts through the environment of the agent's commands.
