// The code a sandbox starts with, on a real Pi server, a fake hub and real git folders: a Pi project's by the sidebar's
// way and by Pi's own location picker, and what the agent reads when it can't come.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, before, beforeEach, it } from "node:test";
import {
	type Ctx,
	BACKGROUND_CONTEXT as context,
	type PiRoamPrincipal,
	type SessionId,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import type { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { thingsStore } from "@earendil-works/pi-roam/v1/testing";
import { CodeStore } from "../code-store.ts";
import type { GitHub } from "../github.ts";
import { SandboxService } from "../own.ts";
import { newSandboxId, type Running, startServer } from "./support.ts";

const FAKE_GITHUB = Symbol.for("hatchway-roam.fake-github");
const BY = { kind: "plugin", plugin: "pi.testing" as never } as const;

let running: Running;
let folder: string;
/** The repositories GitHub has: what is on them, and a branch besides `main`. */
const bundles = new Map<string, Buffer>();
const branches = new Map<string, string>();

const git = (...args: string[]): string =>
	execFileSync("git", ["-C", folder, "-c", "user.name=T", "-c", "user.email=t@t", ...args], {
		encoding: "utf8",
	}).trim();

before(async () => {
	const fake: GitHub = {
		startsAt: async (repo, branch) =>
			!bundles.has(repo) ? null : branch !== "" && branches.get(repo) === branch ? branch : "main",
		fetch: async (repo) => {
			const bundle = bundles.get(repo);
			if (bundle === undefined) throw new Error("no such repository");
			return bundle;
		},
	};
	(globalThis as { [FAKE_GITHUB]?: GitHub })[FAKE_GITHUB] = fake;
	running = await startServer();
});
after(async () => {
	await running?.close();
	delete (globalThis as { [FAKE_GITHUB]?: GitHub })[FAKE_GITHUB];
});

beforeEach(() => {
	folder = realpathSync(mkdtempSync(join(tmpdir(), "hatchway-project-")));
	git("init", "-q", "-b", "main");
	mkdirSync(join(folder, "web"));
	writeFileSync(join(folder, "web", "index.js"), "one\n");
	git("add", "-A");
	git("commit", "-q", "-m", "First");
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

function onGitHub(repo: string): void {
	git("remote", "add", "origin", `git@github.com:${repo}.git`);
	git("update-ref", "refs/remotes/origin/main", "HEAD");
	const file = join(folder, "..", `${repo.replace("/", "-")}-hw.bundle`);
	git("bundle", "create", "-q", file, "HEAD");
	bundles.set(repo, readFileSync(file));
	rmSync(file);
}

const root = <T>(work: (ctx: Ctx<PiRoamPrincipal>) => Promise<T>): Promise<T> =>
	running.server.host.root(work, context);

const project = (name: string, at = folder): Promise<WorkspaceId> =>
	root(async (ctx) => {
		const things = await ctx.get(Things, {});
		const make = { workspace: await things.pi({}, ctx), name, input: { folder: at }, by: BY };
		return (await makeWorkspace(things, Project, make, ctx)).workspace;
	});

/** A session on Hatchway in `workspace`, as Pi's own location picker starts one. */
async function session(workspace: WorkspaceId): Promise<SessionId> {
	const machine = (await newSandboxId(running.server)) as unknown as MachineId;
	return root(async (ctx) => {
		const input = { model: null, location: { kind: "scratch", machine } } as const;
		const make = { workspace, name: "S", input, by: BY };
		return (await makeWorkspace(await ctx.get(Things, {}), SessionWorkspace, make, ctx)).workspace as SessionId;
	});
}

const ensure = (of: SessionId) =>
	root(async (ctx) => (await ctx.get(SandboxService, {})).ensure({ session: of, provider: "hatchway" }, ctx));
const codeOf = (of: SessionId) => root(async (ctx) => (await ctx.get(CodeStore, {})).get({ session: of }, ctx));
const look = (workspace: WorkspaceId) =>
	root(async (ctx) => (await ctx.get(SandboxService, {})).look({ workspace }, ctx));
const notes = async (of: SessionId): Promise<string[]> => {
	const store = await thingsStore(running.server.host, context);
	return (await store.placesIn(of, context)).map(({ name }) => name);
};

it("says what of a project comes along and what stays", async () => {
	assert.equal((await look(await project("Local"))).problem, "github");
	onGitHub("cody/looked");
	const place = await project("Looked", join(folder, "web"));
	writeFileSync(join(folder, "web", "new.js"), "x\n");
	git("checkout", "-q", "-b", "idea");
	git("commit", "-q", "--allow-empty", "-m", "Second");
	assert.deepEqual(await look(place), {
		name: "Looked",
		problem: "none",
		repo: "cody/looked",
		branch: "main",
		here: "idea",
		path: "web",
		uncommitted: 1,
		unpushed: 1,
	});
	bundles.delete("cody/looked");
	assert.equal((await look(place)).problem, "access");
});

it("starts a session of a project in its code, on its branch, able to go on from GitHub", async () => {
	onGitHub("cody/shop");
	const of = await session(await project("Shop", join(folder, "web")));
	const { folder: at } = await ensure(of);
	assert.match(at, /\/work\/shop\/web$/);
	assert.equal(readFileSync(join(at, "index.js"), "utf8"), "one\n");
	const inside = (...args: string[]) => execFileSync("git", ["-C", at, ...args], { encoding: "utf8" }).trim();
	assert.equal(inside("config", "remote.origin.url"), "https://github.com/cody/shop.git");
	assert.equal(inside("rev-parse", "--abbrev-ref", "HEAD@{upstream}"), "origin/main");
	assert.equal(inside("status", "--porcelain"), "", "nothing of ours is left in it");
	assert.equal(existsSync(join(at, "..", "..", "shop", ".git")), true);
	assert.equal((await codeOf(of))?.commit, git("rev-parse", "HEAD"));
	assert.ok((await notes(of)).includes("Project code"));
	// Asked again, as every later command does: the same place, nothing brought twice.
	assert.equal((await ensure(of)).folder, at);
});

it("starts empty without code to bring, and says why when it can't come", async () => {
	const local = await session(await project("Local"));
	assert.match((await ensure(local)).folder, /\/work$/);
	assert.equal(await codeOf(local), null);

	onGitHub("cody/lost");
	const lost = await session(await project("Lost"));
	await root(async (ctx) => {
		const plan = { session: lost, repo: "cody/lost", branch: "main", path: "" };
		return (await ctx.get(SandboxService, {})).plan(plan, ctx);
	});
	bundles.delete("cody/lost");
	assert.match((await ensure(lost)).folder, /\/work$/);
	assert.match((await codeOf(lost))?.error ?? "", /no such repository/);
	assert.ok((await notes(lost)).includes("Project code"));
	assert.match((await ensure(lost)).folder, /\/work$/);
});
