// GitHub with the login its CLI has on this Mac: which branch a sandbox can start on, and that branch as a git bundle.
// The login never leaves this Mac: a sandbox gets the bundle, and pushes through Hatchway's own GitHub access.

import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { delimiter, join } from "node:path";

export type GitHub = {
	/** `branch` of `repo`, or its default branch where GitHub has no such one; `null` when this login can't read it. */
	startsAt(repo: string, branch: string): Promise<string | null>;
	/** `branch` of `repo` with its history, as a bundle whose HEAD it is. */
	fetch(repo: string, branch: string): Promise<Buffer>;
};

/** This Mac's own credential helpers left out: GitHub's CLI is the one asked. */
const WITH_GH = ["-c", "credential.helper=", "-c", "credential.helper=!gh auth git-credential"];
/** Pi's server may run without the login shell's PATH. */
const PLACES = [join(homedir(), ".local/share/mise/shims"), join(homedir(), ".local/bin"), "/opt/homebrew/bin"];

type Ended = { readonly code: number | null; readonly stdout: string; readonly stderr: string };

/** Runs git without a shell; it fails, never asks, where nobody can answer. */
function git(args: readonly string[], timeout: number): Promise<Ended> {
	const PATH = [process.env.PATH, ...PLACES, "/usr/local/bin", "/usr/bin", "/bin"].join(delimiter);
	return new Promise((resolve) => {
		const child = spawn("git", args, {
			env: { ...process.env, PATH, GIT_TERMINAL_PROMPT: "0", GH_PROMPT_DISABLED: "1" },
			stdio: ["ignore", "pipe", "pipe"],
			timeout,
		});
		let stdout = "";
		let stderr = "";
		child.stdout.on("data", (chunk: Buffer) => {
			stdout += chunk.toString("utf8");
		});
		child.stderr.on("data", (chunk: Buffer) => {
			stderr += chunk.toString("utf8");
		});
		child.on("error", (error) => resolve({ code: null, stdout, stderr: error.message }));
		child.on("close", (code) => resolve({ code, stdout, stderr }));
	});
}

export function github(): GitHub {
	return {
		startsAt: async (repo, branch) => {
			const asked = branch === "" ? [] : [`refs/heads/${branch}`];
			const url = `https://github.com/${repo}.git`;
			const ran = await git([...WITH_GH, "ls-remote", "--symref", url, "HEAD", ...asked], 20_000);
			if (ran.code !== 0) return null;
			if (branch !== "" && ran.stdout.split("\n").some((line) => line.endsWith(`\trefs/heads/${branch}`)))
				return branch;
			return /^ref: refs\/heads\/(.+)\tHEAD$/m.exec(ran.stdout)?.[1] ?? null;
		},
		fetch: async (repo, branch) => {
			const folder = await mkdtemp(join(tmpdir(), "pi-hatchway-fetch-"));
			try {
				const bare = join(folder, "repo");
				const file = join(folder, "bundle");
				const from = `https://github.com/${repo}.git`;
				for (const step of [
					[...WITH_GH, "clone", "-q", "--bare", "--single-branch", "--branch", branch, from, bare],
					["-C", bare, "bundle", "create", "-q", file, "HEAD"],
				]) {
					const ran = await git(step, 5 * 60_000);
					if (ran.code !== 0)
						throw new Error(`Couldn't fetch ${repo}: ${ran.stderr.trim().split("\n").slice(-3).join("\n")}`);
				}
				return await readFile(file);
			} finally {
				await rm(folder, { recursive: true, force: true });
			}
		},
	};
}
