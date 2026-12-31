// `Starts` on the server: what of a Pi project's code can start in a sandbox, and a session started with it. For Pi's
// owners: it reads a project's folder and uses this Mac's GitHub login.

import { type FacetHost, invalid, type PiRoamPrincipal, sessionOf, until } from "@earendil-works/pi-roam/v1";
import type { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { admitOwner, makeWorkspace, OneThing, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { NewRailwaySandbox, NewSandbox, Starts } from "./contract.ts";
import { SandboxService } from "./own.ts";

export function serveStarts(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(
		Starts,
		(_params, principal, _admitted, self) => {
			// `admitOwner` lets only people in.
			const { person } = principal as Extract<PiRoamPrincipal, { kind: "person" }>;
			const service = self.get(SandboxService, {});
			return {
				look: ({ workspace }, ctx) => service.look({ workspace }, ctx),
				startFrom: async ({ workspace, provider, code, model }, ctx) => {
					// Refuses a place that is no project before a session is made there.
					const looked = await service.look({ workspace }, ctx);
					if (code && looked.problem !== "none")
						throw invalid("args", "hatchway-sandboxes: that project's code can't come along now");
					const kind = provider === "railway" ? NewRailwaySandbox : NewSandbox;
					const one = await ctx.get(OneThing, { kind: kind.name });
					const machine = (await until(one.thing, (thing) => thing !== "", ctx)) as unknown as MachineId;
					const { workspace: made } = await makeWorkspace(
						await ctx.get(Things, {}),
						SessionWorkspace,
						{
							workspace,
							name: looked.name,
							input: { model, location: { kind: "scratch", machine }, nameFromFirstMessage: true },
							by: { kind: "person", person },
						},
						ctx,
					);
					const { repo, branch, path } = code ? looked : { repo: "", branch: "", path: "" };
					await service.plan({ session: sessionOf(made), repo, branch, path }, ctx);
					return made;
				},
			};
		},
		{ admit: admitOwner },
	);
}
