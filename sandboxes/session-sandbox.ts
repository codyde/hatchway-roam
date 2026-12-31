// `SessionSandbox { session }` on the server: a session's own worker's way to its sandbox. Admitted for that worker
// only and only while the session is live; it answers the per-session `ensure` and the relay target of a Sandbox thing
// of the session. The Work follow object (`SandboxHolder`) the relay checks by is served here too.

import {
	type Admission,
	type AdmitSelf,
	allow,
	constant,
	deny,
	type FacetHost,
	type PiRoamPrincipal,
	type SessionId,
	type Watchable,
} from "@earendil-works/pi-roam/v1";
import { callerKey, Gives, givesTo } from "@earendil-works/pi-roam/v1/server";
import { CodeStore } from "./code-store.ts";
import { messages } from "./messages.ts";
import { SandboxHolder, SandboxService, SessionSandbox } from "./own.ts";
import { works } from "./works.ts";

/** Serves `SessionSandbox`, `SandboxHolder` and the Work rule on `host`. */
export function serveSessionSandbox(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(SandboxHolder, ({ workspace, machine, session }, self) => {
		const caller = { kind: "agent", session } as const;
		const answers = givesTo(self, workspace, caller);
		return { works: self.derive([answers], ([now]) => works(now, machine, caller)) };
	});
	host.serve(
		SessionSandbox,
		({ session }, _principal, _admitted, self) => {
			const service = self.get(SandboxService, {});
			const codes = self.get(CodeStore, {});
			return {
				ensure: ({ provider, from }, ctx) => service.ensure({ session, provider, from }, ctx),
				target: ({ machine }, ctx) =>
					service.target({ machine, holder: { kind: "agent", workspace: session, session } }, ctx),
				code: (_args, ctx) => codes.get({ session }, ctx),
			};
		},
		{ admit: admitOwnWorker },
	);
}

/** The denial of a caller that is no worker of this session. */
const NOT_OWN_WORKER: Admission<never> = deny(
	"hatchway-sandboxes: a session's own worker only",
	messages.message("notAgent"),
);

/** The denial of a worker whose session is no workspace of the World now (archived or removed). */
const ENDED: Admission<never> = deny("hatchway-sandboxes: this session's work ended");

/** An admitted worker's admission: one value, so an unchanged one re-admits nobody. */
const ALLOWED: Admission<Record<string, never>> = allow({});

/** `SessionSandbox`'s admission: session `session`'s own worker, while the session is live in the World. */
function admitOwnWorker(
	{ session }: { readonly session: SessionId },
	principal: PiRoamPrincipal,
	self: AdmitSelf,
): Watchable<Admission<Record<string, never>>> {
	if (principal.kind !== "worker" || principal.session !== session) return constant(NOT_OWN_WORKER);
	const live = self.get(Gives, { workspace: session, callerKey: callerKey({ kind: "server" }) }).answers;
	return self.derive([live], ([answers]) => (answers[session] === undefined ? ENDED : ALLOWED));
}
