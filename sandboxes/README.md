# Hatchway Sandboxes

Sessions that work in a Hatchway sandbox of their own. A session started on **New sandbox** gets a sandbox at
hatchway.run made for it at its first use, and its tools, files and terminals run there.

## Starting a session in a sandbox

- Change where a session works to **New sandbox** in the composer's location picker, or pick it in a project's Session
  defaults. The first message starts the agent; the sandbox is made at Hatchway, installed, and the session moves
  onto it at `/root/work`. Nothing is made at Hatchway until then.
- To start every new session this way, open **New sandbox**'s Settings and turn on **Use for new sessions**. It writes
  the place's Session defaults (their location); the model, folder and sharing stay as they are, and **Session
  defaults** there opens the rest.

While a session's shown conversation works on a sandbox (or on New sandbox, before the box exists), its message box
gets Hatchway's sandbox frame: a tinted border with corner marks, a soft glow and a tab reading `sandbox · <name>`.

This Mac must be signed in to Hatchway (`hatchway login`, or Hatchway Desktop). New sandbox's Settings says who it is
signed in as.

## Sleeping

A sandbox naps by itself after 30 quiet minutes with no open connection, memory and processes kept. Its next use
wakes it. Archiving the session closes its connections and naps the sandbox at once; restoring the session does
nothing, and the next use wakes it. **Nap** and **Wake** in the sandbox's Settings do it now.

## Deleting

Deleting a session (or its sandbox thing) leaves the sandbox at Hatchway, napping. Only **Delete sandbox** in the
sandbox's Settings deletes it at Hatchway (into the hub's trash where it has one), with its files, processes and
everything installed in it. That can't be undone.

## Sharing

Sharing a session shares its sandbox and nothing else of your Hatchway account; the sandbox lives in the session.
Whoever is an **Editor** of the session has full control inside its sandbox: root in its terminals, its files, and
anything installed in it. Whoever can message the session (Participant and above) makes its agent act with the
accounts this Mac is signed in to. Give roles with that in mind.
