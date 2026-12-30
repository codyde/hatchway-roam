// The hub client's workspace calls against the fake hub: the list as the hub answers it, a sandbox copied from a
// workspace (its folder, commit and fast-forward result; pending answers and a dropped answer under one key), and a
// rebuild asked for, with the hub's refusals as a person reads them.

import assert from "node:assert/strict";
import { readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { HubError, hubClient } from "../hub-client.ts";
import { fakeHub } from "./fake-hub.ts";

it("lists the account's workspaces as the hub gives them, and none when the hub has none", async () => {
	const fake = await fakeHub();
	try {
		const hub = hubClient({ config: fake.config });
		fake.addWorkspace({
			id: "ws-1",
			name: "railgate",
			repo: "codyde/railgate",
			repos: ["codyde/railgate", "codyde/web"],
			behind: 3,
			rebuildNeeded: true,
			notes: "pnpm test",
		});
		fake.addWorkspace({ id: "ws-2", name: "fresh", repo: "codyde/fresh", state: "provisioning", builtAt: null });
		const listed = await hub.workspaces(context);
		assert.equal(listed.length, 2);
		const railgate = listed.find((each) => each.id === "ws-1");
		assert.ok(railgate !== undefined);
		assert.equal(railgate.name, "railgate");
		assert.equal(railgate.repo, "codyde/railgate");
		assert.deepEqual(railgate.repos, ["codyde/railgate", "codyde/web"]);
		assert.equal(railgate.repoDir, "/root/work/railgate");
		assert.equal(railgate.state, "ready");
		assert.equal(railgate.ready, true);
		assert.equal(railgate.behind, 3);
		assert.equal(railgate.rebuildNeeded, true);
		assert.equal(railgate.builtAt, 1_700_000_000);
		assert.equal(railgate.commit, "abc1234");
		assert.equal(railgate.vcpus, 4);
		assert.equal(railgate.memMib, 8192);
		const fresh = listed.find((each) => each.id === "ws-2");
		assert.ok(fresh !== undefined);
		assert.equal(fresh.state, "provisioning");
		assert.equal(fresh.ready, false);
		assert.equal(fresh.step, "clone");
		assert.equal(fresh.builtAt, null);

		// A hub with workspaces off is refused in its words, not an empty list.
		fake.faults.workspacesDisabled = true;
		await assert.rejects(
			hub.workspaces(context),
			(error: unknown) =>
				error instanceof HubError && error.kind === "refused" && /doesn't offer workspaces/.test(error.message),
		);
	} finally {
		await fake.close();
	}
});

it("makes a sandbox of a workspace: its box, folder, commit and sync result, waiting and resuming under one key", async () => {
	const fake = await fakeHub();
	try {
		const hub = hubClient({ config: fake.config });
		fake.addWorkspace({
			id: "ws-1",
			name: "railgate",
			repo: "codyde/railgate",
			notes: "Run pnpm test before you push.",
			agents: "Use pnpm.",
			commit: "deadbeef",
		});
		fake.faults.createPending = 2;
		const made = await hub.workspaceSandbox("ws-1", { name: "pi-abc123", key: "key-1" }, context);
		assert.equal(made.box.name, "pi-abc123");
		assert.equal(made.box.facts.state, "running");
		assert.equal(made.box.facts.vcpus, 4);
		assert.equal(made.repoDir, "/root/work/railgate");
		assert.equal(made.commit, "deadbeef");
		assert.equal(made.synced, true);
		assert.equal(made.syncError, null);
		assert.equal(fake.counts.workspaceSandboxes, 1);
		assert.equal(fake.boxes.get(made.box.id)?.provider, "hatchway");
		assert.equal(fake.boxes.get(made.box.id)?.workspace, "ws-1");
		const home = realpathSync(fake.home(made.box.id) ?? "");
		assert.equal(readFileSync(join(home, "work", "AGENTS.md"), "utf8"), "Run pnpm test before you push.");
		assert.equal(readFileSync(join(home, "work", "railgate", "AGENTS.md"), "utf8"), "Use pnpm.");

		// A dropped answer is recovered with the same key: one sandbox, the replay.
		fake.faults.createDrops = 1;
		const replay = await hub.workspaceSandbox("ws-1", { name: "pi-abc123", key: "key-1" }, context);
		assert.equal(replay.box.id, made.box.id);
		assert.equal(fake.counts.workspaceSandboxes, 1);

		// A fast-forward that fails is an answer, not an error.
		const ws = fake.workspaces.get("ws-1");
		assert.ok(ws !== undefined);
		ws.syncError = "the branch has diverged";
		const diverged = await hub.workspaceSandbox("ws-1", { name: "pi-other", key: "key-2" }, context);
		assert.equal(diverged.synced, false);
		assert.equal(diverged.syncError, "the branch has diverged");
		assert.equal(diverged.box.name, "pi-other");
	} finally {
		await fake.close();
	}
});

it("refuses a workspace sandbox the hub can't copy yet, with its words and no box", async () => {
	const fake = await fakeHub();
	try {
		const hub = hubClient({ config: fake.config });
		fake.addWorkspace({ id: "ws-1", name: "fresh", state: "provisioning", builtAt: null });
		await assert.rejects(
			hub.workspaceSandbox("ws-1", { name: "pi-1", key: "k1" }, context),
			(error: unknown) =>
				error instanceof HubError && error.kind === "refused" && /no finished template yet/.test(error.message),
		);
		// A failed first build is the same refusal.
		const ws = fake.workspaces.get("ws-1");
		assert.ok(ws !== undefined);
		ws.state = "error";
		ws.error = "clone: repository not found";
		await assert.rejects(
			hub.workspaceSandbox("ws-1", { name: "pi-1", key: "k1" }, context),
			(error: unknown) => error instanceof HubError && error.kind === "refused",
		);
		fake.faults.offline = true;
		ws.builtAt = 1_700_000_000;
		ws.state = "ready";
		await assert.rejects(
			hub.workspaceSandbox("ws-1", { name: "pi-1", key: "k1" }, context),
			(error: unknown) => error instanceof HubError && error.kind === "offline",
		);
		assert.equal(fake.counts.workspaceSandboxes, 0);
		assert.equal(fake.boxes.size, 0);
	} finally {
		await fake.close();
	}
});

it("asks for a rebuild, keeps the old template serving, and says why when the workspace is already building", async () => {
	const fake = await fakeHub();
	try {
		const hub = hubClient({ config: fake.config });
		fake.addWorkspace({ id: "ws-1", name: "railgate", behind: 4, rebuildNeeded: true });
		const asked = await hub.workspaceRefresh("ws-1", context);
		assert.equal(asked.state, "refreshing");
		assert.equal(asked.ready, true, "the old template still serves while the new one builds");
		assert.equal(asked.builtAt, 1_700_000_000);
		assert.equal(fake.counts.workspaceRefreshes, 1);
		await assert.rejects(
			hub.workspaceRefresh("ws-1", context),
			(error: unknown) =>
				error instanceof HubError && error.kind === "refused" && /already building/.test(error.message),
		);
		await assert.rejects(
			hub.workspaceRefresh("nope", context),
			(error: unknown) => error instanceof HubError && error.kind === "not-found",
		);
	} finally {
		await fake.close();
	}
});
