// The sandbox frame: Hatchway Desktop's outline around a session's message box, while the conversation's composer works
// on a Sandbox (its own) or on New sandbox (before the box exists). A composer part of the `below` slot, where it draws
// nothing: it marks the composer's field (`data-hatchway-sandbox`) for `frame.css` to draw the border, glow and corner
// marks over, and draws the tab (the cube and "sandbox · <name>") inside the field, absolutely placed, so neither
// adds any layout. Nothing on a start screen: no public hook says where a session not yet made will work.

import type { SessionId, ThingId } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { createPortal, useMessages, useTargetNames } from "@earendil-works/pi-roam/v1/web";
import { useMachines } from "@earendil-works/pi-roam/v1/web/environments";
import { useConversationLocation } from "@earendil-works/pi-roam/v1/web/sessions";
import type { ComposerButtonProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { useLayoutEffect, useRef, useState } from "react";
import { NewSandbox, Sandbox } from "./contract.ts";
import { SandboxIcon } from "./icon.tsx";
import { messages } from "./messages.ts";

/** No machine to ask about (none picked yet, or no session): an empty ask. */
const NONE: readonly ThingId[] = [];

/** The composer part: inside a session, its shown conversation's frame when that works on a sandbox. */
export function SandboxFramePart({ where }: ComposerButtonProps) {
	// The start screen's composer has no session: its chosen location is the coding app's own state, told to no plugin.
	if (where.session === undefined) return null;
	return <ConversationFrame conversation={where.conversation} session={where.session} />;
}

/** Marks the composer's field with the sandbox frame while `session`'s conversation works on one. */
function ConversationFrame({
	session,
	conversation,
}: {
	readonly session: SessionId;
	readonly conversation: ConversationKey | undefined;
}) {
	const { t } = useMessages(messages);
	const location = useConversationLocation(session, conversation);
	const machines = useMachines(session);
	const chosen = location.kind === "ready" ? location.chosen : null;
	const machine = chosen === null ? undefined : chosen.machine;
	const names = useTargetNames({
		things: machine === undefined ? NONE : [machine as ThingId],
		// Asked from the session: its own sandbox lives there, which the session's reader is let in on.
		at: session,
	});
	if (machine === undefined) return null;
	const named = names.things.get(machine);
	// Only a sandbox of the session's or New sandbox: a session moved to any other machine gets no frame.
	if (named === undefined || (named.kind !== Sandbox.name && named.kind !== NewSandbox.name)) return null;
	const row = machines.kind === "ready" ? machines.rows.find((each) => each.machine === machine) : undefined;
	// Before the box exists it is New sandbox: the machine's name is not the sandbox's yet.
	const label =
		named.kind === NewSandbox.name ? t("frameLabel", t("newKind")) : t("frameLabel", row?.name ?? named.name);
	return <FrameMark label={label} />;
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
function FrameMark({ label }: { readonly label: string }) {
	const marker = useRef<HTMLSpanElement>(null);
	const [field, setField] = useState<HTMLElement | null>(null);
	useLayoutEffect(() => {
		const found = marker.current === null ? null : fieldOf(marker.current);
		if (found === null) return;
		found.setAttribute("data-hatchway-sandbox", "");
		found.setAttribute("data-hatchway-sandbox-label", label);
		setField(found);
		return () => {
			found.removeAttribute("data-hatchway-sandbox");
			found.removeAttribute("data-hatchway-sandbox-label");
			setField(null);
		};
	}, [label]);
	return (
		<>
			<span data-hatchway-sandbox-marker="" data-hatchway-sandbox-label={label} hidden ref={marker} />
			{field === null ? null : createPortal(<FrameTab label={label} />, field)}
		</>
	);
}

/** The tab on the frame's top edge: the cube and its words. Decorative: the location is said in the composer's footer. */
function FrameTab({ label }: { readonly label: string }) {
	return (
		<span aria-hidden="true" data-hatchway-sandbox-tab="">
			<SandboxIcon size={10} />
			<span data-hatchway-sandbox-tab-label="">{label}</span>
		</span>
	);
}
