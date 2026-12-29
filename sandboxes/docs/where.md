# Where a session runs: the dropdown

The start screen's message box has one dropdown, beside Send. It says where sessions started here will work:

```text
  This Pi                     ✓      the place's own default on this Mac (a project's folder, or a scratch folder)
  ─ Connected ─
  m1-pro                             every other machine at the place: Hatchway computers, SSH hosts, Radius machines
  studio            Offline          shown, not choosable, while offline
  ─ New sandbox ─
  Hatchway                           a new sandbox for this session
  Railway                            the same, in the person's Railway workspace; "Not connected" when not linked
```

- The closed button shows the choice: a small icon and the name, "This Pi" first.
- The choice is the place's Session defaults' location, as `use-for-new.ts` writes it, so it sticks per place. Leaving This Pi keeps what the default was; choosing This Pi puts it back. Choosing another machine means a new scratch folder there.
- A folder picked by hand in Pi Roam's own sentence wins for that one session, and the dropdown then shows the machine that sentence names, not the default.
- A sandbox chosen: the frame, labelled `sandbox · Hatchway` or `sandbox · Railway` until it has a name. A connected computer: the same frame labelled `machine · m1-pro`, in a session too. This Pi: no frame.

## Railway

`NewRailwaySandbox` is `NewSandbox` with `provider: "railway"` at the create. All the rest is one path: measured live, the door, exec, files, nap and wake work unchanged (create 3.4 s, first connect 2 s, wake from a nap about 10 s). The seeded thing named "New sandbox" is renamed "Hatchway sandbox" once, only while it still has the old name.

## Connected computers

The hub relays only a computer's agent-server API, which has `POST /v1/exec` (about 100 ms a call) and no raw stream. So pi-env runs there behind a **post box**:

- `door/post.py` on the computer keeps one `pi-env serve` per connection, detached, with its bytes buffered both ways. It is reached only by running it: `post.py send <id> <offset>` puts stdin's bytes in, `post.py take <id> <offset> <seconds>` waits for bytes and prints them as base64, dropping what `offset` acknowledges. Offsets make a repeated or lost call harmless. A connection nobody has called for 90 s ends, its helper with it; kept terminals stay.
- `post-box.ts` turns that into a pi-env `Transport`: one `take` always waiting (25 s), sends batched while one is under way.
- Files go in `~/.hatchway-roam/` (0700), never elsewhere, owned by the computer's user. Nothing listens on the network. Nothing is installed until a session first works there.
- The relay (`relay.ts`) and the idle rule are the sandboxes'; idle matters here only to stop the waiting call.

The sync asks the hub once a minute while signed in and makes, renames (unless renamed in Pi) and deletes `ConnectedMachine` things as `pi.radius`'s sync does. Signed out or the hub unreachable: nothing changes but `online`.
