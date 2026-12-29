# How a session gets a sandbox

A session is started on the machine **New sandbox** through Pi Roam's own location picker or its project's defaults, and ends up on a sandbox of its own.

## Starting

1. Pi makes the session at `{ machine: New sandbox, folder: /scratch/<session id> }`. New sandbox's connector answers a small pretend file system so that this works; nothing is made at the hub yet, so a refused make leaves nothing behind.
2. The first message starts the session's agent. The worker's `MachineEnvs` entry for `NewSandbox` is asked for an environment. It calls `SessionSandbox { session }.ensure()` on the server and waits.
3. `ensure` creates the sandbox at the hub, installs the door (below), makes the `Sandbox` thing in the session, named as the hub names the sandbox, and moves the session's main conversation and default onto it, at `/root/work`.
4. The worker's entry answers an environment on the new sandbox, so the first command already runs there. Every later request uses the `Sandbox` thing.

`ensure` is one job per session: calls at once share it, and a call after a crash resumes from what the store records (the box id is stored as soon as the hub answers, with an idempotency key stored before asking). A second sandbox is never made for a session. A failure is kept nowhere: the next use tries again and the agent reads why it failed.

## The door

`door/door.py` listens on one port in the sandbox (47600). The first line of a connection is `<secret> serve <token>` or `<secret> put <bytes>`. A right secret gets one `pi-env serve --token <token>` with the connection as its stdin and stdout, or replaces the helper binary. The server writes a secret of its own into the sandbox through the hub's exec, 32 random bytes, kept in memory only and made anew when the server restarts. Several Pis may use one sandbox: each has its own secret file in `secrets/`, old ones pruned.

The helper is `pi-env` for the sandbox's system (`piEnvDaemons().for(...)`, from `uname -m`), kept by version, so it is uploaded once.

`prepare(box)` does all this in one exec where possible, plus one upload the first time. It runs before the first connection of a server's life and again whenever a connection finds the door closed (a cold stop kills it; a nap doesn't).

Measured on hatchway.run, 2026-12-29: create 0.7 s, tunnel 0.1 s, helper upload 0.6 s, hello 0.17 s, a command about 25 ms, nap 1.2 s, wake by connecting 0.2 s.

## Who holds what

The hub's token stays in the server facet. A worker connects through a relay on the server: a local socket and a ticket, as `pi.radius` does (`plugins/radius/relay.ts`, `relayed.ts`, `targets.ts`, `machine-connections.ts`). The relay checks the agent's Work at each connection and closes it when Work goes.

## Sleeping

The hub naps a sandbox after 30 quiet minutes, and only with no open connection. pi-env pings all the time, so quiet is measured by requests: a connection with none in flight for 5 minutes closes its stream, and the next request opens it again (pi-env's `Connection` does that by itself). An open terminal counts as in flight. Archiving the session closes the connections and naps the sandbox at once. Restoring it does nothing: the next use wakes it.

## Ending

Deleting the session or the thing leaves the sandbox at the hub, napping. Only `remove`, asked by a person, deletes it.

## Not yet

Workspaces and their templates, projects that start with a repository, previews and public links, Fleet.
