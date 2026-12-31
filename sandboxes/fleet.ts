// Fleet on the server: every sandbox of the Hatchway account, on Hatchway and on Railway, whoever made it, with the
// session of this Pi that works on it. `FleetList` asks the hub while somebody has the sidebar's group on their page;
// `Fleet` shows it to Pi's owners alone (it is the whole account, not what was shared) and naps, wakes and deletes. A
// sandbox of a session goes through the sessions' own service, so its connections close with it.

import {
	arr,
	type Context,
	type FacetHost,
	invalid,
	method,
	obj,
	type PiRoamPrincipal,
	type SessionId,
	sleep,
} from "@earendil-works/pi-roam/v1";
import { admitOwner, callerKey, Things } from "@earendil-works/pi-roam/v1/server";
import { Fleet, FleetItem, FleetState } from "./contract.ts";
import type { Hub, HubBox } from "./hub.ts";
import { HubError } from "./hub-client.ts";
import { messages } from "./messages.ts";
import { SandboxService, SandboxStore } from "./own.ts";
import { sandboxesPlugin } from "./plugin.ts";

/** How often the hub is asked while the list is on a page. */
const EVERY_MS = 20_000;
/** How sandboxes this plugin makes are named: one without a session here is a leftover of a session. */
const OURS = /^pi-[0-9a-f]{6}$/;

const FleetList = sandboxesPlugin.local("fleet-list", {
	version: 1,
	params: {},
	members: { items: arr(FleetItem), asked: FleetState, refresh: method(obj({})) },
});

export function serveFleet(host: FacetHost<PiRoamPrincipal>, hub: Hub): void {
	host.serve(FleetList, (_params, self) => {
		const things = self.get(Things, {});
		const store = self.get(SandboxStore, {});
		const rows = self.liveQuery(store.boxes.all, {}, { first: 500 });
		const listed = self.writable<readonly HubBox[]>([]);
		const names = self.writable<Readonly<Record<string, string>>>({});
		const asked = self.writable<FleetState>("waiting");
		let line: Promise<unknown> = Promise.resolve();

		/** The names of the sessions with a sandbox; one that is gone has none. */
		const readNames = async (ctx: Context): Promise<void> => {
			const found: Record<string, string> = {};
			for (const { session } of rows.value.rows) {
				const answer = await things.answerOf(
					{ workspace: session, thing: session, callerKey: callerKey({ kind: "server" }) },
					ctx,
				);
				if (answer?.name !== undefined) found[session] = answer.name;
			}
			names.set(found);
		};
		const ask = async (ctx: Context): Promise<void> => {
			try {
				const boxes = await hub.boxes(ctx);
				await readNames(ctx);
				listed.set(boxes);
				asked.set("ok");
			} catch (error) {
				if (ctx.abortSignal?.aborted === true) throw error;
				// The last list stays; signed out, it is nobody's.
				const signedOut = error instanceof HubError && error.kind === "signed-out";
				if (signedOut) listed.set([]);
				asked.set(signedOut ? "signed-out" : "failed");
			}
		};
		const refresh = (ctx: Context): Promise<void> => {
			const run = line.then(() => ask(ctx));
			line = run.catch(() => {});
			return run;
		};
		return {
			items: self.derive([listed, rows, names], ([boxes, { rows: own }, sessions]): FleetItem[] =>
				fleetItems(boxes, own, sessions),
			),
			asked: self.derive([asked], ([now]) => now),
			refresh: async (_args, ctx) => {
				await refresh(ctx);
				return null;
			},
		};
	});

	host.serve(
		Fleet,
		(_params, _principal, _admitted, self) => {
			const list = self.get(FleetList, {});
			const service = self.get(SandboxService, {});
			// Only while a page shows it: nobody looking, nothing asked.
			self.onLive(async (ctx) => {
				for (;;) {
					await list.refresh({}, ctx);
					await sleep(EVERY_MS, ctx);
				}
			});
			// A sandbox was made here, or let go: it is on the list at once.
			const own = self.liveQuery(self.get(SandboxStore, {}).boxes.all, {}, { first: 500 });
			self.on(own, async (_rows, ctx) => {
				await list.refresh({}, ctx);
			});
			/** The listed sandbox; a workspace's template is refused: its new sandboxes are copies of it. */
			const item = (box: string): FleetItem => {
				const found = list.items.value.find((each) => each.box === box);
				if (found === undefined) {
					throw invalid("args", "hatchway-sandboxes: that sandbox isn't listed", {
						message: messages.message("fleetGone"),
					});
				}
				if (found.template !== "") {
					throw invalid("args", "hatchway-sandboxes: that sandbox is a workspace's template", {
						message: messages.message("fleetTemplate", found.template),
					});
				}
				return found;
			};
			const act = async (box: string, act: "nap" | "wake" | "remove", ctx: Context): Promise<null> => {
				const { thing } = item(box);
				try {
					if (thing !== "") await service[act]({ thing }, ctx);
					else await hub[act](box, ctx);
				} catch (error) {
					if (!(error instanceof HubError)) throw error;
					throw invalid("args", `hatchway-sandboxes: ${error.message}`, {
						message: messages.message("fleetFailed", error.message),
					});
				}
				await list.refresh({}, ctx);
				return null;
			};
			return {
				items: self.derive([list.items], ([now]) => now),
				asked: self.derive([list.asked], ([now]) => now),
				nap: ({ box }, ctx) => act(box, "nap", ctx),
				wake: ({ box }, ctx) => act(box, "wake", ctx),
				remove: ({ box }, ctx) => act(box, "remove", ctx),
			};
		},
		{ admit: admitOwner },
	);
}

type OwnRow = { readonly box: string; readonly session: SessionId; readonly thing: string };

/**
 * The hub's `boxes` as Fleet lists them: with a session of this Pi and running ones first, then by name. `own` says
 * which session each of ours belongs to; one whose session is gone (no name) has none.
 */
export function fleetItems(
	boxes: readonly HubBox[],
	own: readonly OwnRow[],
	sessions: Readonly<Record<string, string>>,
): FleetItem[] {
	const rows = new Map(own.map((row) => [row.box, row]));
	const items = boxes
		.filter(({ facts }) => facts.state !== "gone")
		.map((box): FleetItem => {
			const row = rows.get(box.id);
			const sessionName = row === undefined ? undefined : sessions[row.session];
			return {
				box: box.id,
				name: box.name,
				facts: box.facts,
				provider: box.provider,
				recoverable: box.recoverable,
				template: box.template,
				ours: row !== undefined || OURS.test(box.name),
				thing: (row?.thing ?? "") as FleetItem["thing"],
				session: sessionName === undefined ? null : row!.session,
				sessionName: sessionName ?? "",
			};
		});
	const rank = (item: FleetItem): number =>
		(item.facts.state === "running" || item.facts.state === "starting" ? 0 : 2) + (item.session === null ? 1 : 0);
	return items.toSorted((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
}
