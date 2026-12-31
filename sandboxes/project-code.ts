// What of a Pi project's folder can start in a sandbox: its GitHub repository and branch, and what is only in the
// folder and so stays behind. Read with git on the project's own machine; nothing there is changed.

import type { Context } from "@earendil-works/pi-roam/v1";
import type { MachineHost } from "@earendil-works/pi-roam/v1/server/environments";

export type FolderCode = {
	/** `owner/name`; empty when `origin` isn't on GitHub. */
	readonly repo: string;
	/** Empty on a detached HEAD. */
	readonly branch: string;
	/** Where in the repository the folder is; empty at its top. */
	readonly path: string;
	readonly uncommitted: number;
	/** Commits no branch of `origin` had when it was last fetched. */
	readonly unpushed: number;
};

const LOOK = `export GIT_OPTIONAL_LOCKS=0 GIT_TERMINAL_PROMPT=0
git rev-parse --is-inside-work-tree >/dev/null 2>&1 || exit 3
echo "url $(git remote get-url origin 2>/dev/null)"
echo "branch $(git symbolic-ref -q --short HEAD)"
echo "path $(git rev-parse --show-prefix)"
echo "uncommitted $(git status --porcelain | wc -l | tr -d ' ')"
echo "unpushed $(git rev-list --count HEAD --not --remotes=origin 2>/dev/null)"`;

const ON_GITHUB =
	/^(?:https?:\/\/(?:[^@/]+@)?github\.com\/|(?:ssh:\/\/)?git@github\.com[:/])([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/i;

/** The repository `url` names on GitHub, as `owner/name`; empty for any other. */
export const repoOf = (url: string): string => ON_GITHUB.exec(url.trim())?.[1] ?? "";

/** The code in `folder` on `env`'s machine; `null` where it is no git repository. */
export async function folderCode(
	env: MachineHost["env"],
	folder: string,
	context: Context,
): Promise<FolderCode | null> {
	let out = "";
	const ran = await env.exec(
		LOOK,
		{
			cwd: folder,
			timeout: 20,
			onOutput: (text, _context, { stream }) => {
				if (stream === "stdout") out += text;
			},
		},
		context,
	);
	if (!ran.ok || ran.value.exitCode !== 0) return null;
	const said = new Map(
		out.split("\n").map((line) => {
			const at = line.indexOf(" ");
			return [line.slice(0, at), line.slice(at + 1).trim()] as const;
		}),
	);
	const count = (of: string): number => Number(said.get(of)) || 0;
	return {
		repo: repoOf(said.get("url") ?? ""),
		branch: said.get("branch") ?? "",
		path: (said.get("path") ?? "").replace(/\/+$/, ""),
		uncommitted: count("uncommitted"),
		unpushed: count("unpushed"),
	};
}
