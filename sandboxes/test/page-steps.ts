// The test process's steps the page tests share, imported by their `.node.ts` files: the Hatchway sign-in the page's
// server reads, the seeded things (New sandbox, Railway sandbox, Session defaults, This device), a session's sandbox
// made for real at the fake hub, its box's state there, the hub's connected computers and Railway link, and moving a
// session's conversation to a machine.

import {
	BACKGROUND_CONTEXT as context,
	type KindName,
	type SessionId,
	until,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { type MachineId, ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import { callerKey, OneThing, SessionAccess } from "@earendil-works/pi-roam/v1/server";
import { AgentKind, type SessionDefaultsId, SessionDefaultsKind } from "@earendil-works/pi-roam/v1/sessions";
import { caseServer, thingsStore } from "@earendil-works/pi-roam/v1/testing";
import {
	ConnectedMachine,
	type ConnectedMachineId,
	NewRailwaySandbox,
	type NewRailwaySandboxId,
	NewSandbox,
	type NewSandboxId,
	type SandboxId,
} from "../contract.ts";
import { MachineSync, SandboxService, SandboxStore } from "../own.ts";
import { pageHub, signIn, signOut } from "./page-server.ts";

/** Signs this Mac in to Hatchway (the fake hub's login, "cody"). */
export async function signedIn(): Promise<void> {
	await signIn();
}

/** Signs this Mac out of Hatchway. */
export async function signedOut(): Promise<void> {
	await signOut();
}

/** The seeded thing of kind `kind` in Pi (`""` until it is made). */
async function seedOf(kind: KindName): Promise<string> {
	return caseServer().host.root(async (ctx) => {
		const one = await ctx.get(OneThing, { kind });
		return until(one.thing, (value) => value !== "", ctx);
	}, context);
}

/** The seeded New sandbox thing in Pi. */
export async function newSandbox(): Promise<NewSandboxId> {
	return (await seedOf(NewSandbox.name)) as NewSandboxId;
}

/** The seeded Railway sandbox thing in Pi. */
export async function newRailwaySandbox(): Promise<NewRailwaySandboxId> {
	return (await seedOf(NewRailwaySandbox.name)) as NewRailwaySandboxId;
}

/** The seeded Session defaults thing in Pi. */
export async function sessionDefaults(): Promise<SessionDefaultsId> {
	return (await seedOf(SessionDefaultsKind.name)) as SessionDefaultsId;
}

/** The seeded This device machine in Pi. */
export async function thisDevice(): Promise<MachineId> {
	return (await seedOf(ThisDevice.name)) as MachineId;
}

/** Makes session `session`'s sandbox for real at the fake hub: answers the Sandbox thing made in the session. */
export async function ensure(session: SessionId): Promise<SandboxId> {
	return caseServer().host.root(async (ctx) => {
		const service = await ctx.get(SandboxService, {});
		return (await service.ensure({ session, provider: "hatchway" }, ctx)).sandbox;
	}, context);
}

/** What the fake hub counts so far (creates, naps, resumes, removes, gets). */
export async function hubCounts(): Promise<Record<string, number>> {
	return { ...pageHub().counts };
}

/**
 * Puts the fake hub's box of Sandbox thing `thing` in `state` (the hub's own word), then reads its facts again.
 * `creating` is the hub's state while a box starts: the fake hub never rests there, so its type leaves it out.
 */
export async function hubState(thing: SandboxId, state: string): Promise<void> {
	const hub = pageHub();
	await caseServer().host.root(async (ctx) => {
		const store = await ctx.get(SandboxStore, {});
		const row = await store.boxOfThing({ thing }, ctx);
		if (row === null) throw new Error(`hubState: no sandbox row for ${thing}`);
		const box = hub.boxes.get(row.box);
		if (box === undefined) throw new Error(`hubState: the fake hub has no box ${row.box}`);
		(box as { state: string }).state = state;
		const service = await ctx.get(SandboxService, {});
		await service.refresh({ thing }, ctx);
	}, context);
}

/** Makes the fake hub refuse every box operation (offline) or take them again. */
export async function hubOffline(offline: boolean): Promise<void> {
	pageHub().faults.offline = offline;
}

/** Links or unlinks Railway at the fake hub. */
export async function setRailway(connected: boolean): Promise<void> {
	pageHub().railway.connected = connected;
}

/** Adds a connected computer at the fake hub, wakes the sync and answers its ConnectedMachine thing in Pi. */
export async function addConnectedMachine(options: {
	readonly id: string;
	readonly name: string;
	readonly platform?: string;
	readonly version?: string;
	readonly status?: string;
}): Promise<ConnectedMachineId> {
	pageHub().addMachine(options);
	await caseServer().host.root(async (ctx) => {
		const sync = await ctx.get(MachineSync, {});
		await sync.wake({}, ctx);
	}, context);
	const store = await thingsStore(caseServer().host, context);
	const places = await store.placesIn(store.pi, context);
	const place = places.find((row) => row.kind === ConnectedMachine.name && row.name === options.name);
	if (place === undefined) throw new Error(`addConnectedMachine: no ConnectedMachine thing named ${options.name}`);
	return place.thing as ConnectedMachineId;
}

/** Moves session `session`'s main conversation (and its default) to `folder` on machine `machine`, as the server. */
export async function moveTo(session: SessionId, machine: MachineId, folder: string): Promise<void> {
	await caseServer().host.root(async (root) => {
		const access = await root.get(SessionAccess, { session, callerKey: callerKey({ kind: "server" }) });
		try {
			const answer = await until(access.answer, (value) => value !== undefined && value !== null, root);
			const agent = await root.get(AgentKind.contract, { workspace: session, thing: answer!.agentThing });
			try {
				const configure = withTicks(agent, "configure");
				if (configure === undefined) throw new Error("moveTo: no Configure on the session's agent");
				const main = await until(configure.main, (value) => value !== undefined, root);
				await configure.moveLocation(
					{ ...(main === null ? {} : { conversation: main }), location: { machine, folder } },
					root,
				);
			} finally {
				agent.release();
			}
		} finally {
			access.release();
		}
	}, context);
}
