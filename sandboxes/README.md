# Hatchway Sandboxes

Sessions that work in a sandbox of their own at Hatchway, or on one of your connected computers. The agent's tools, files
and terminals run there.

## Starting

**Hatchway** in the sidebar starts a session without changing where your other sessions start:

- **New sandbox session**: an empty sandbox. **New session on Railway**, once your Railway account is linked at
  hatchway.run: the same, made there and still managed by Hatchway.
- **Start from a workspace**: a copy of one of your workspaces.
- **Your computers**: one connected at Hatchway (`hatchway add`), in a new folder there.
- **New session on Hatchway**, in a Pi project's menu in the sidebar: that project's code. The dialog says which repository and branch
  come along and what stays on this computer (changed files, unpushed commits, a branch GitHub doesn't have).

Pi's own location page lists all of them too, with every other machine this Pi knows: **Change location…** in the command
menu, **Change folder** beside a project, or **No project** in the start screen's sentence. Hatchway chosen there inside a project whose folder is on this Mac starts with its code.
**Use for new sessions** in each one's Settings makes it a place's default.

Each opens a start screen. Nothing is made before you send: the session is made at its first message, and the sandbox with
it. While a session works at one of these places, its
message box has a frame with the place's name.

A project's code comes from GitHub, fetched with this Mac's `gh` login and handed to the sandbox, which never gets the
login. It goes to `/root/work/<repo>`. When it can't come, the sandbox starts empty and the agent says why. Pushing goes
through Hatchway's own GitHub access, which may ask you to allow it.

This Mac must be signed in to Hatchway (`hatchway login`, or Hatchway Desktop).

## Workspaces

The account's Hatchway workspaces are kept in Global as **Hatchway workspace** things, one per workspace, by a sync
once a minute while signed in. The sidebar shows each with its name and its repository; one still building or failed says
why instead of starting. A press starts a session on a copy of its
template, in its repository folder (`/root/work/<repo>`): the first message makes the sandbox at Hatchway and moves the
session onto it. The fast-forward to the newest commit is best effort: a failed one reaches the agents as a note, never
an error.

A workspace's Settings show its repository (all of them when several), its state in words, when its template was built,
how many commits behind it is, a note when the settings changed since the last build, **Rebuild** behind a question
(the old template keeps serving until the new one is ready), **New project from this workspace**, and a link to
hatchway.run. A project made from it is an ordinary project whose folder is on the workspace's machine, so its sessions
start from the workspace by default. Making and editing workspaces stays at Hatchway. Agents read the workspace's notes
at `/root/work/AGENTS.md` and the repository's own `AGENTS.md` through Pi's prompt plugin.

## Connected computers

A session works directly on the computer, as the user Hatchway runs as there, with all that user may do. Its helper is
kept in `~/.hatchway-roam` on that computer, put there when a session first works on it. Nothing listens on the network.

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

## Previews and public links

An agent starts a server in its sandbox and forwards its port with Pi Roam's port forward tools; the session's
Preview pane shows it beside the conversation. A private preview is a proxy on `127.0.0.1` carried to the sandbox
through `hub.tunnel`; a public link is a Hatchway exposure made by a person. See `docs/previews.md` for the proxy's
rules (what it trusts, what it strips) and its limits.

## Hatchway's models

Your Hatchway account's models in the model picker: Global Settings, New here, Model provider, Hatchway. See `docs/gateway.md`.

## Fleet

**Fleet**, under the sidebar's Hatchway group, lists every sandbox of the account and its connected computers. Running ones and those a session here works on come first, the rest are under **Napping and stopped**. The hub is asked every 20 seconds, only while a page shows the sidebar (`fleet.ts`, `fleet.tsx`).
