// A workspace's Settings part as the page draws it on a real server (`componentPage`) and a fake Hatchway hub: its
// repository (all when several), its state in words, built when, how many commits behind, the note that the settings
// changed since the last build, Rebuild behind its question (the old template keeps serving), New project from this
// workspace through Project's own make as the person, and the link to hatchway.run.
// roam-test: server sandboxes/test/page-server.ts
// roam-test: own server (the fake hub and the plugin's data are each case's own)

import assert from "node:assert/strict";
import { it } from "node:test";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { Settings } from "@earendil-works/pi-roam/v1/web";
import { waitFor } from "@testing-library/dom";
import { addWorkspace, changeWorkspace, hubWorkspace, projectId, projectLocation } from "./workspace-settings.node.ts";

/** Waits until `done` holds, asking again every 25 ms. */
async function until(done: () => boolean | Promise<boolean>): Promise<void> {
	for (let i = 0; i < 2000; i += 1) {
		if (await done()) return;
		await new Promise((resolve) => setTimeout(resolve, 25));
	}
	throw new Error("until: the condition never held");
}

const stateAttr = () => document.querySelector("[data-workspace-state]")?.getAttribute("data-workspace-state");

it("a workspace's Settings says its repository, state, build and commits behind, and Rebuild asks first and asks the hub", async () => {
	const page = await componentPage({ as: "owner" });
	const thing = await addWorkspace({
		id: "ws-1",
		name: "railgate",
		repo: "codyde/railgate",
		repos: ["codyde/railgate", "codyde/web"],
		behind: 3,
		rebuildNeeded: true,
	});
	page.render(<Settings target={{ kind: "thing", workspace: page.pi, thing }} />);
	await page.screen.findByText("codyde/railgate, codyde/web");
	await waitFor(() => assert.equal(stateAttr(), "ready"));
	await page.screen.findByText("Ready");
	await page.screen.findByText("3 commits behind");
	await page.screen.findByText("Settings changed since the last build.");
	assert.equal(document.querySelector("[data-workspace-built]")?.getAttribute("data-workspace-built"), "yes");
	const link = document.querySelector("[data-workspace-site] a");
	assert.ok(link !== null, "the link to hatchway.run is there");
	assert.equal(link.getAttribute("href"), "https://hatchway.run");
	assert.equal(link.getAttribute("target"), "_blank");

	// Rebuild asks first: Cancel asks nothing of the hub.
	await page.user.click(await page.screen.findByRole("button", { name: "Rebuild" }));
	await waitFor(() => assert.ok(document.querySelector("[data-workspace-rebuild-confirm][data-open]") !== null));
	await page.screen.findByText("Rebuild this workspace?");
	await page.screen.findByText(
		"A new template is built from the current settings. The old template keeps serving sandboxes until the new one is ready.",
	);
	await page.user.click(document.querySelector("[data-things-confirm-cancel]") as HTMLElement);
	await waitFor(() => assert.ok(document.querySelector("[data-workspace-rebuild-confirm][data-open]") === null));
	assert.equal((await hubWorkspace("ws-1"))?.state, "ready");

	// Rebuild: the hub is asked, and the workspace shows Rebuilding with the old template still serving.
	await page.user.click(await page.screen.findByRole("button", { name: "Rebuild" }));
	await waitFor(() => assert.ok(document.querySelector("[data-workspace-rebuild-confirm][data-open]") !== null));
	await page.user.click(document.querySelector("[data-things-confirm-go]") as HTMLElement);
	await until(async () => (await hubWorkspace("ws-1"))?.state === "refreshing");
	await waitFor(() => assert.equal(stateAttr(), "refreshing"));
	await page.screen.findByText("Rebuilding");
	assert.equal((await hubWorkspace("ws-1"))?.ready, true, "the old template still serves");
	await page.loaded();
});

it("New project from this workspace makes a project on the workspace at its repository folder, and opens it", async () => {
	const page = await componentPage({ as: "owner" });
	const thing = await addWorkspace({ id: "ws-1", name: "railgate", repo: "codyde/railgate" });
	page.render(<Settings target={{ kind: "thing", workspace: page.pi, thing }} />);
	await waitFor(() => assert.ok(document.querySelector("[data-workspace-new-project]") !== null));
	await page.user.click(await page.screen.findByRole("button", { name: "New project from this workspace" }));
	let project: string | undefined;
	await until(async () => {
		project = await projectId("railgate");
		return project !== undefined;
	});
	assert.ok(project !== undefined, "the project is made");
	const location = await projectLocation(project);
	assert.deepEqual(location, {
		kind: "folder",
		location: { machine: thing, folder: "/root/work/railgate" },
	});
	// Through Project's own make as the person: one makeWorkspace call for a project.
	const calls = page.calls.log.filter((call) => call.method === "makeWorkspace");
	assert.equal(calls.length, 1);
	assert.equal((calls[0]?.args[0] as { kind?: string } | undefined)?.kind, Project.name);
	await until(() => page.moves.some((move) => move.to.includes(project ?? "none")));
	await page.loaded();
});

it("a building or failed workspace says so, and a failed rebuild says the old template still serves", async () => {
	const page = await componentPage({ as: "owner" });
	const thing = await addWorkspace({
		id: "ws-1",
		name: "fresh",
		repo: "codyde/fresh",
		state: "provisioning",
		builtAt: null,
	});
	page.render(<Settings target={{ kind: "thing", workspace: page.pi, thing }} />);
	await waitFor(() => assert.equal(stateAttr(), "provisioning"));
	await page.screen.findByText("Building · clone");
	await page.screen.findByText("Not built yet");

	await changeWorkspace("ws-1", { state: "error", error: "clone: repository not found", step: null });
	await waitFor(() => assert.equal(stateAttr(), "failed"));
	await page.screen.findByText("Failed");
	await page.screen.findByText("clone: repository not found");
	assert.ok(page.screen.queryByText("The old template still serves sandboxes.") === null);

	await changeWorkspace("ws-1", { state: "error", error: "setup: failed", builtAt: 1_700_000_000, behind: 0 });
	await page.screen.findByText("The old template still serves sandboxes.");
	await page.screen.findByText("Up to date");

	await changeWorkspace("ws-1", { state: "ready", error: null });
	await waitFor(() => assert.equal(stateAttr(), "ready"));
	await page.screen.findByText("Ready");
	await page.loaded();
});
