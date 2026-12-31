# Where a session runs

Pi Roam's own location picker is the one place that lists every machine, whoever's plugin it is. This plugin adds its
machines to it and nothing around it: no menu of its own beside Send, so Hatchway never decides how another provider's
sandboxes are shown, and works the same whether or not another is installed.

- **The sidebar's group** (`rail.tsx`) opens a start screen of this plugin's own (`drafts.tsx`, `new-session.tsx`): Pi's
  can't be opened with a machine already chosen. The session is made at its first message, through the workspace's own
  make, as the person. The location goes with it alone: the place's Session defaults stay as they are.
- **Names** are the machines' own: "Hatchway" and "Hatchway on Railway", so what one works through comes first. Things
  still named by an earlier version are renamed once; a name a person gave stays.
- **The frame** (`frame.tsx`) is drawn for this plugin's machines only, its words the place's name alone. On a start
  screen Pi has no hook that says the location, so `start-where.ts` reads its sentence.
- **Use for new sessions** in a machine's Settings is what writes the Session defaults (`use-for-new.ts`).

## A project's code

`Starts` (owners only) looks at a Pi project's folder with git on its own machine (`project-code.ts`), asks GitHub which
branch can start (`github.ts`), and makes the session. What it starts with is a row of `code-store.ts`; `ensure` brings it
in as a git bundle after the work folder and before the session moves. A session started on Hatchway by Pi's picker
inside a project gets the same, but only for a folder on This device: whoever starts sessions there has this Mac's GitHub
login at hand already. A failure is a note for the agents, never an error of the start.

## Railway

`NewRailwaySandbox` is `NewSandbox` with `provider: "railway"` at the create. All the rest is one path: measured live, the door, exec, files, nap and wake work unchanged (create 3.4 s, first connect 2 s, wake from a nap about 10 s).

## Connected computers

The hub relays only a computer's agent-server API, which has `POST /v1/exec` (about 100 ms a call) and no raw stream. So pi-env runs there behind a **post box**:

- `door/post.py` on the computer keeps one `pi-env serve` per connection, detached, with its bytes buffered both ways. It is reached only by running it: `post.py send <id> <offset>` puts stdin's bytes in, `post.py take <id> <offset> <seconds>` waits for bytes and prints them as base64, dropping what `offset` acknowledges. Offsets make a repeated or lost call harmless. A connection nobody has called for 90 s ends, its helper with it; kept terminals stay.
- `post-box.ts` turns that into a pi-env `Transport`: one `take` always waiting (25 s), sends batched while one is under way.
- Files go in `~/.hatchway-roam/` (0700), never elsewhere, owned by the computer's user. Nothing listens on the network. Nothing is installed until a session first works there.
- The relay (`relay.ts`) and the idle rule are the sandboxes'; idle matters here only to stop the waiting call.

The sync asks the hub once a minute while signed in and makes, renames (unless renamed in Pi) and deletes `ConnectedMachine` things as `pi.radius`'s sync does. Signed out or the hub unreachable: nothing changes but `online`.
