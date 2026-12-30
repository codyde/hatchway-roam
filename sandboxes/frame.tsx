// The sandbox frame: Hatchway Desktop's outline around a session's message box, while the conversation's composer
// works on a Sandbox (its own), on New sandbox, on a Workspace (until its sandbox has its name) or on a connected computer. A composer part of the `below` slot, where
// it draws nothing: it marks the composer's field (`data-hatchway-sandbox`) for `frame.css` to draw the border, glow
// and corner marks over, and draws the tab (the mark and its words) inside the field, absolutely placed, so neither
// adds any layout. On a start screen no hook says where the session will work: the sentence over the field does, and
// the dropdown's choice does when the sentence shows the place's own default (`useStartWhere`).

import type { SessionId, ThingId } from "@earendil-works/pi-roam/v1";
import { ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { createPortal, useMessages, useTargetNames } from "@earendil-works/pi-roam/v1/web";
import { useConversationLocation } from "@earendil-works/pi-roam/v1/web/sessions";
import type { ComposerButtonProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { useLayoutEffect, useRef, useState } from "react";
import { NewRailwaySandbox, NewSandbox, Sandbox, Workspace } from "./contract.ts";
import { MachineIcon, SandboxIcon } from "./icon.tsx";
import { messages } from "./messages.ts";
import { useStartWhere } from "./where-menu.tsx";

/** No machine to ask about (none picked yet, or no session): an empty ask. */
const NONE: readonly ThingId[] = [];

/** What the composer part marks: a sandbox (`sandbox · <name>`) or a computer (`machine · <name>`). */
type FrameKind = "sandbox" | "machine";

/** The composer part: inside a session, its shown conversation's frame when that works on a sandbox or machine. */
export function SandboxFramePart({ where }: ComposerButtonProps) {
	if (where.session === undefined) return <StartFrame workspace={where.workspace} />;
	return <ConversationFrame conversation={where.conversation} session={where.session} />;
}

/** The start screen's frame: what the sentence over the field and the dropdown say the session will use. */
function StartFrame({ workspace }: { readonly workspace: Parameters<typeof useStartWhere>[0] }) {
	const { t } = useMessages(messages);
	const where = useStartWhere(workspace);
	switch (where.kind) {
		case "this-pi":
		case "loading":
			return null;
		case "hatchway":
			return <FrameMark kind="sandbox" label={t("frameLabel", t("whereHatchway"))} />;
		case "railway":
			return <FrameMark kind="sandbox" label={t("frameLabel", t("whereRailway"))} />;
		case "workspace":
			return <FrameMark kind="sandbox" label={t("frameLabel", where.name)} />;
		case "machine":
			return <FrameMark kind="machine" label={t("frameMachine", where.name)} />;
	}
}

/** Marks the composer's field with the frame while `session`'s conversation works on a sandbox or a computer. */
function ConversationFrame({
	session,
	conversation,
}: {
	readonly session: SessionId;
	readonly conversation: ConversationKey | undefined;
}) {
	const { t } = useMessages(messages);
	const location = useConversationLocation(session, conversation);
	const chosen = location.kind === "ready" ? location.chosen : null;
	const machine = chosen === null ? undefined : chosen.machine;
	const names = useTargetNames({
		things: machine === undefined ? NONE : [machine as ThingId],
		// Asked from the session: its own sandbox lives there, which the session's reader is let in on.
		at: session,
	});
	if (machine === undefined) return null;
	const named = names.things.get(machine);
	if (named === undefined) return null;
	if (named.kind === ThisDevice.name) return null;
	if (named.kind === Sandbox.name) return <FrameMark kind="sandbox" label={t("frameLabel", named.name)} />;
	if (named.kind === NewSandbox.name) return <FrameMark kind="sandbox" label={t("frameLabel", t("whereHatchway"))} />;
	if (named.kind === NewRailwaySandbox.name)
		return <FrameMark kind="sandbox" label={t("frameLabel", t("whereRailway"))} />;
	// A workspace: the frame names it until the session's sandbox has its own name.
	if (named.kind === Workspace.name) return <FrameMark kind="sandbox" label={t("frameLabel", named.name)} />;
	// A connected computer, an SSH host, a Radius machine or any other computer: the same frame, a machine's words.
	return <FrameMark kind="machine" label={t("frameMachine", named.name)} />;
}

/**
 * The message box's element around the composer part: the composer's panel stands right before its `below` row in the
 * composer's place (the `[data-composer]` panel, then the row). None where the composer draws no panel.
 */
function fieldOf(marker: HTMLElement): HTMLElement | null {
	const below = marker.closest("[data-composer-below]");
	const panel = below?.previousElementSibling;
	if (panel?.matches("[data-composer]") === true) return panel.querySelector("[data-composer-field]");
	return below?.parentElement?.querySelector("[data-composer] [data-composer-field]") ?? null;
}

/**
 * Draws no box of its own in the composer's row: marks the composer's field around it and draws the tab inside it.
 * Nothing is marked and no tab drawn while the field isn't there (a composer that takes no `below` part).
 */
function FrameMark({ kind, label }: { readonly kind: FrameKind; readonly label: string }) {
	const marker = useRef<HTMLSpanElement>(null);
	const [field, setField] = useState<HTMLElement | null>(null);
	useLayoutEffect(() => {
		const found = marker.current === null ? null : fieldOf(marker.current);
		if (found === null) return;
		found.setAttribute("data-hatchway-sandbox", "");
		found.setAttribute("data-hatchway-sandbox-label", label);
		found.setAttribute("data-hatchway-sandbox-kind", kind);
		setField(found);
		return () => {
			found.removeAttribute("data-hatchway-sandbox");
			found.removeAttribute("data-hatchway-sandbox-label");
			found.removeAttribute("data-hatchway-sandbox-kind");
			setField(null);
		};
	}, [kind, label]);
	return (
		<>
			<span
				data-hatchway-sandbox-kind={kind}
				data-hatchway-sandbox-label={label}
				data-hatchway-sandbox-marker=""
				hidden
				ref={marker}
			/>
			{field === null ? null : createPortal(<FrameTab kind={kind} label={label} />, field)}
		</>
	);
}

/** The tab on the frame's top edge: the mark and its words. Decorative: the location is said in the composer's footer. */
function FrameTab({ kind, label }: { readonly kind: FrameKind; readonly label: string }) {
	return (
		<span aria-hidden="true" data-hatchway-sandbox-tab="" data-hatchway-sandbox-tab-kind={kind}>
			{kind === "machine" ? <MachineIcon size={10} /> : <SandboxIcon size={10} />}
			<span data-hatchway-sandbox-tab-label="">{label}</span>
		</span>
	);
}
