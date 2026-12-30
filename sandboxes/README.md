# Hatchway Sandboxes

Choose where a session works: this Mac, one of your connected computers, or a new sandbox at Hatchway or Railway. The
agent's tools, files and terminals run there.

## Choosing

The dropdown beside Send on the start screen says where sessions started there will work:

- **This Pi**: this Mac, in the project's folder or a scratch folder. The default.
- **Connected**: your computers at Hatchway (`hatchway add`), and any SSH hosts and Radius machines. Offline ones can't be
  chosen.
- **New sandbox**: **Hatchway** or **Railway** (once linked at hatchway.run). Each session gets one of its own, made at its
  first message and never before.

The choice stays for that place: it is the place's Session defaults' location, so everyone who starts sessions there
starts with it. **This Pi** puts back what was there before. A folder picked in the sentence above the box wins for that
one session. Away from this Mac, the message box gets a frame naming where the session works.

This Mac must be signed in to Hatchway (`hatchway login`, or Hatchway Desktop).

## Workspaces

The account's Hatchway workspaces are kept in Global as **Hatchway workspace** things, one per workspace, by a sync
once a minute while signed in. A workspace is shown in the dropdown under **From a workspace**, with its name and its
repository; one still building or failed is shown, not choosable, with why. Choosing it starts sessions on a copy of its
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
