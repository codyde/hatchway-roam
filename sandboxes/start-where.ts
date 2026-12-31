// Which of Hatchway's places the start screen's next session will work at, for the frame around its message box. Pi has
// no hook that says it: the sentence over the field names the machine, or shows a project at its own default, whose
// Session defaults then say it (`use-for-new.ts`).

import { type AnyKind, idOf, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import { useThings } from "@earendil-works/pi-roam/v1/web";
import { useLayoutEffect, useMemo, useState } from "react";
import { ConnectedMachine, NewRailwaySandbox, NewSandbox, Workspace } from "./contract.ts";
import { useForNew } from "./use-for-new.ts";

export type StartWhere = { readonly kind: "sandbox" | "machine"; readonly name: string };

type Said =
	| { readonly kind: "none" }
	| { readonly kind: "default" }
	| { readonly kind: "named"; readonly name: string };

const NONE: Said = { kind: "none" };

/** The text after `marker` inside `within`, in document order. */
function textAfter(marker: Node, within: Element): string {
	const walker = document.createTreeWalker(within, NodeFilter.SHOW_TEXT);
	let text = "";
	for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
		// The marker's own words follow it too, as its contents.
		if (!marker.contains(node) && (marker.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0)
			text += node.textContent ?? "";
	}
	return text.trim();
}

/** Reads the start sentence (`[data-coding-start-places]`): the machine after its joining words, when it names one. */
function readSaid(sentence: Element): Said {
	const scratch = sentence.querySelector("[data-coding-start-scratch]");
	const picker = sentence.querySelector("[data-sessions-location]");
	const within = scratch ?? picker;
	if (within === null) return (sentence.textContent ?? "").trim() === "" ? NONE : { kind: "default" };
	const joiner = scratch?.querySelector("span") ?? picker?.querySelector("[data-sessions-location-joiner]");
	const name = joiner == null ? "" : textAfter(joiner, within);
	return name === "" ? NONE : { kind: "named", name };
}

function useSaid(): Said {
	const [said, setSaid] = useState<Said>(NONE);
	useLayoutEffect(() => {
		const sentence = document.querySelector("[data-coding-start-places]");
		if (sentence === null) return;
		const read = () => {
			const next = readSaid(sentence);
			setSaid((before) => (JSON.stringify(before) === JSON.stringify(next) ? before : next));
		};
		read();
		const observer = new MutationObserver(read);
		observer.observe(sentence, { childList: true, characterData: true, subtree: true });
		return () => observer.disconnect();
	}, []);
	return said;
}

/** The names of every thing of `Kind` at `workspace`, by thing id. */
export function useKindNames<K extends AnyKind>(workspace: WorkspaceId, Kind: K): ReadonlyMap<string, string> {
	const things = useThings(workspace, { kind: Kind });
	return useMemo(() => {
		const found = new Map<string, string>();
		if (things.kind === "ready")
			for (const row of things.rows) {
				const id = idOf(Kind, row);
				if (id !== undefined && !row.hidden) found.set(id, row.name);
			}
		return found;
	}, [things, Kind]);
}

/** The place of Hatchway's the start screen's session will use; none for any other machine, whose frame is not ours. */
export function useStartWhere(workspace: WorkspaceId): StartWhere | undefined {
	const said = useSaid();
	const { choice } = useForNew(workspace);
	const hatchway = useKindNames(workspace, NewSandbox);
	const railway = useKindNames(workspace, NewRailwaySandbox);
	const workspaces = useKindNames(workspace, Workspace);
	const machines = useKindNames(workspace, ConnectedMachine);
	if (said.kind === "none") return undefined;
	for (const [kind, names] of [
		["sandbox", hatchway],
		["sandbox", railway],
		["sandbox", workspaces],
		["machine", machines],
	] as const)
		for (const [id, name] of names)
			if (said.kind === "named" ? name === said.name : id === choice) return { kind, name };
	return undefined;
}
