// settings.test.tsx: the two kinds' Settings parts as the page draws them on a real server (`componentPage`) and a
// fake Hatchway hub. New sandbox's: the account the Mac is signed in as or how to sign in, what it does, and "Use for
// new sessions", which writes the sessions plugin's own Session defaults (a person who may edit them) and opens them;
// an editor below reads it and cannot change it. A sandbox's: its state at the hub in words for each state, its size
// and runner, Nap and Wake, the link to hatchway.run, and Delete behind its question. A component test because these
// are React over the page's holds and actions in Chromium; each case has a server of its own because the fake hub's
// boxes and the plugin's sandbox service live in its memory.
// roam-test: server sandboxes/test/page-server.ts
// roam-test: own server (the fake hub and the sandbox service are the case's own)

import assert from "node:assert/strict";
import { it } from "node:test";
import type { PluginName, SessionId } from "@earendil-works/pi-roam/v1";
import { SessionDefaultsKind, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { type ComponentPage, componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { Settings } from "@earendil-works/pi-roam/v1/web";
import { waitFor } from "@testing-library/dom";
import type { SandboxId } from "../contract.ts";
import {
	addConnectedMachine,
	ensure,
	hubCounts,
	hubOffline,
	hubState,
	newRailwaySandbox,
	newSandbox,
	sessionDefaults,
	setRailway,
	signedIn,
	signedOut,
} from "./settings.node.ts";

/** What the test's own server-side writes are by (its plugin source, as `componentPage`'s own makes are). */
const BY = { kind: "plugin", plugin: "pi.testing" as PluginName } as const;

/** Starts a session in Team that works in a scratch folder on New sandbox. */
async function sessionOnNewSandbox(page: ComponentPage, newSandboxId: string): Promise<SessionId> {
	const made = await page.things.makeWorkspace({
		kind: SessionWorkspace.name,
		workspace: page.team,
		name: "Fix login",
		input: { model: null, location: { kind: "scratch", machine: newSandboxId } },
		by: BY,
	});
	return made as SessionId;
}

/** The state word the Settings part shows now, and its data attribute (`running`, `napping`, and so on). */
function stateShown(): { readonly state: string | null; readonly words: string } {
	const row = document.querySelector("[data-sandbox-state]");
	return { state: row?.getAttribute("data-sandbox-state") ?? null, words: row?.textContent ?? "" };
}

/** Waits until the Settings part says `words` in state `state`. */
async function showsState(state: string, words: string): Promise<void> {
	await waitFor(() => assert.equal(stateShown().state, state));
	assert.ok(stateShown().words.includes(words), `says "${words}", shows "${stateShown().words}"`);
}

/** The session's Sandbox thing made for real at the fake hub, with its Settings face drawn. */
async function sandboxSettings(page: ComponentPage): Promise<SandboxId> {
	const newSandboxId = await newSandbox();
	const session = await sessionOnNewSandbox(page, newSandboxId);
	const sandbox = await ensure(session);
	page.render(<Settings target={{ kind: "thing", workspace: session, thing: sandbox }} />);
	await page.screen.findByText("Running");
	return sandbox;
}

it("New sandbox's Settings says who this Mac is signed in as", async () => {
	const page = await componentPage({ as: "owner" });
	const thing = await newSandbox();
	await signedIn();
	page.render(<Settings target={{ kind: "thing", workspace: page.pi, thing }} />);
	await page.screen.findByText("Signed in as cody");
	await page.screen.findByText("A session you start here gets a sandbox of its own at its first message.");
	await page.loaded();
	assert.ok(page.screen.queryByText(/Run hatchway login/) === null, "no sign-in instructions while signed in");
});

it("New sandbox's Settings says how to sign in when the Mac is signed out", async () => {
	const page = await componentPage({ as: "owner" });
	const thing = await newSandbox();
	await signedOut();
	page.render(<Settings target={{ kind: "thing", workspace: page.pi, thing }} />);
	await page.screen.findByText("Not signed in");
	await page.screen.findByText(
		"This Mac isn't signed in to Hatchway. Run hatchway login, or sign in with Hatchway Desktop.",
	);
	await page.loaded();
	assert.ok(page.screen.queryByText(/Signed in as /) === null, "no account while signed out");
});

it("Use for new sessions writes the Session defaults and opens them", async () => {
	const page = await componentPage({ as: "owner" });
	const thing = await newSandbox();
	const defaults = await sessionDefaults();
	await signedIn();
	page.render(<Settings target={{ kind: "thing", workspace: page.pi, thing }} />);
	let use: HTMLElement | null = null;
	await waitFor(() => {
		use = document.querySelector("[data-new-sandbox-use]");
		assert.ok(use !== null, "the switch is there");
	});
	const toggle = use as unknown as HTMLElement;
	assert.equal(toggle, page.screen.getByRole("switch"));
	await waitFor(() => assert.equal(toggle.getAttribute("data-new-sandbox-use"), "off"));
	assert.equal(toggle.getAttribute("aria-checked"), "false");
	await page.screen.findByText("New sessions you start here work where the Session defaults say.");

	await page.user.click(toggle);
	await waitFor(() => assert.equal(toggle.getAttribute("data-new-sandbox-use"), "on"));
	await waitFor(() => assert.equal(toggle.getAttribute("aria-checked"), "true"));
	const written = page.calls.log.filter((call) => call.contract === SessionDefaultsKind.name);
	assert.deepEqual(
		written.map(({ method, args }) => ({ method, args })),
		[{ method: "setFields", args: [{ location: { kind: "scratch", machine: thing } }] }],
	);
	await page.screen.findByText("New sessions you start here work in a new sandbox.");

	await page.user.click(toggle);
	await waitFor(() => assert.equal(toggle.getAttribute("data-new-sandbox-use"), "off"));
	assert.deepEqual(page.calls.log.filter((call) => call.contract === SessionDefaultsKind.name).at(-1)?.args, [
		{ location: null },
	]);

	// The row under it opens the place's Session defaults.
	await page.user.click(await page.screen.findByRole("button", { name: "Session defaults" }));
	await waitFor(() => assert.ok(page.moves.length > 0, "moved to the Session defaults"));
	assert.ok(page.moves.at(-1)?.to.includes(defaults), `the address names ${defaults}: ${page.moves.at(-1)?.to}`);
});

it("an editor below Pi reads New sandbox's Settings and cannot change the Session defaults", async () => {
	const page = await componentPage({ as: "editor" });
	const thing = await newSandbox();
	await signedIn();
	page.render(<Settings target={{ kind: "thing", workspace: page.team, thing }} />);
	await page.screen.findByText("Signed in as cody");
	await page.screen.findByText("Only someone who may edit the Session defaults can change this.");
	await page.loaded();
	const use = document.querySelector("[data-new-sandbox-use]") as HTMLElement | null;
	assert.ok(use !== null, "the switch is there");
	assert.equal(use.getAttribute("data-new-sandbox-use"), "off");
	assert.equal(use.getAttribute("role"), "switch");
	assert.equal(use.getAttribute("aria-disabled"), "true", "the switch is read only");
	assert.equal(page.calls.log.filter((call) => call.contract === SessionDefaultsKind.name).length, 0);
});

it("a sandbox's Settings says how it stands in words and does what it says", async () => {
	const page = await componentPage({ as: "owner" });
	const sandbox = await sandboxSettings(page);
	const row = await page.things.thing(sandbox);
	assert.ok(row !== undefined, "the Sandbox thing is there");
	const box = sandbox;

	// Running: size, runner, Nap, Delete, the link; no tick and no toggle for the state.
	await showsState("running", "Running");
	await page.screen.findByText("2 vCPUs · 4 GB memory");
	await page.screen.findByText("test-runner");
	assert.ok(page.screen.queryByRole("button", { name: "Wake" }) === null, "no Wake while it runs");
	const link = page.screen.getByRole("link", { name: "Your sandboxes at hatchway.run" });
	assert.equal(link.getAttribute("href"), "https://hatchway.run");
	assert.equal(link.getAttribute("target"), "_blank");

	// Nap: the hub naps it, and the words and the act follow.
	await page.user.click(await page.screen.findByRole("button", { name: "Nap" }));
	await showsState("napping", "Napping");
	await waitFor(() => assert.ok(page.screen.queryByRole("button", { name: "Nap" }) === null, "no Nap while napping"));
	assert.ok(
		page.calls.log.some((call) => call.method === "nap"),
		"Nap called",
	);
	assert.equal((await hubCounts()).naps, 1, "the hub was asked to nap once");

	// Wake: the hub wakes it and it runs again.
	await page.user.click(await page.screen.findByRole("button", { name: "Wake" }));
	await showsState("running", "Running");
	assert.ok(
		page.calls.log.some((call) => call.method === "wake"),
		"Wake called",
	);
	assert.equal((await hubCounts()).resumes, 1, "the hub was asked to resume once");

	// Stopped: Wake is still the act.
	await hubState(box, "stopped");
	await showsState("stopped", "Stopped");
	await page.screen.findByRole("button", { name: "Wake" });

	// Starting: Nap is the act.
	await hubState(box, "creating");
	await showsState("starting", "Starting");
	await page.screen.findByRole("button", { name: "Nap" });

	// The hub can't be asked: neither Nap nor Wake, Delete still offered.
	await hubState(box, "error");
	await showsState("unknown", "Can't reach Hatchway");
	assert.ok(page.screen.queryByRole("button", { name: "Nap" }) === null, "no Nap out of reach");
	assert.ok(page.screen.queryByRole("button", { name: "Wake" }) === null, "no Wake out of reach");
	await page.screen.findByRole("button", { name: "Delete sandbox" });

	// Delete asks first: Cancel writes nothing.
	await hubState(box, "suspended");
	await showsState("napping", "Napping");
	await page.user.click(await page.screen.findByRole("button", { name: "Delete sandbox" }));
	await waitFor(() =>
		assert.ok(document.querySelector("[data-sandbox-delete-confirm][data-open]") !== null, "the question shows"),
	);
	await page.screen.findByText("Delete this sandbox?");
	await page.screen.findByText(
		"It is deleted at Hatchway, with its files, its processes and everything installed in it. This can't be undone.",
	);
	await page.user.click(document.querySelector("[data-things-confirm-cancel]") as HTMLElement);
	await waitFor(() =>
		assert.ok(document.querySelector("[data-sandbox-delete-confirm][data-open]") === null, "the question closed"),
	);
	assert.equal(page.calls.log.filter((call) => call.method === "remove").length, 0, "Cancel deleted nothing");

	// Delete, asked and answered: it is deleted at the hub and gone from the acts.
	await page.user.click(await page.screen.findByRole("button", { name: "Delete sandbox" }));
	await waitFor(() => assert.ok(document.querySelector("[data-sandbox-delete-confirm][data-open]") !== null));
	await page.user.click(document.querySelector("[data-things-confirm-go]") as HTMLElement);
	await showsState("gone", "Deleted at Hatchway");
	await waitFor(() =>
		assert.ok(page.screen.queryByRole("button", { name: "Delete sandbox" }) === null, "no Delete once gone"),
	);
	assert.ok(page.screen.queryByRole("button", { name: "Nap" }) === null, "no Nap once gone");
	assert.ok(
		page.calls.log.some((call) => call.method === "remove"),
		"Delete called",
	);
	assert.equal((await hubCounts()).removes, 1, "the hub was asked to delete once");
});

it("Delete's question stays open and says why when Hatchway refuses", async () => {
	const page = await componentPage({ as: "owner" });
	await sandboxSettings(page);
	await hubOffline(true);
	await page.user.click(await page.screen.findByRole("button", { name: "Delete sandbox" }));
	await waitFor(() => assert.ok(document.querySelector("[data-sandbox-delete-confirm][data-open]") !== null));
	await page.user.click(document.querySelector("[data-things-confirm-go]") as HTMLElement);
	await waitFor(() => {
		const shown = document.querySelector("[data-sandbox-delete-confirm] [data-error-line]");
		assert.ok(shown !== null, "the refusal shows in the question");
		assert.match(shown.textContent ?? "", /offline/, "the refusal's words");
	});
	assert.ok(document.querySelector("[data-sandbox-delete-confirm][data-open]") !== null, "the question stays open");
	await showsState("running", "Running");
});

it("Railway sandbox's Settings says where to connect Railway and writes Railway as the new sessions' place", async () => {
	const page = await componentPage({ as: "owner" });
	const thing = await newRailwaySandbox();
	await signedIn();
	await setRailway(false);
	page.render(<Settings target={{ kind: "thing", workspace: page.pi, thing }} />);
	await page.screen.findByText("Not linked");
	await page.screen.findByText(
		"A session you start here gets a sandbox of its own in your Railway workspace at its first message.",
	);
	await page.screen.findByText("Connect Railway at hatchway.run to make sandboxes in your Railway workspace.");
	let use: HTMLElement | null = null;
	await waitFor(() => {
		use = document.querySelector("[data-railway-sandbox-use]");
		assert.ok(use !== null, "the switch is there");
	});
	const toggle = use as unknown as HTMLElement;
	await waitFor(() => assert.equal(toggle.getAttribute("data-railway-sandbox-use"), "off"));
	assert.equal(toggle.getAttribute("aria-checked"), "false");
	await page.user.click(toggle);
	await waitFor(() => assert.equal(toggle.getAttribute("data-railway-sandbox-use"), "on"));
	assert.deepEqual(
		page.calls.log
			.filter((call) => call.contract === SessionDefaultsKind.name)
			.map(({ method, args }) => ({ method, args })),
		[{ method: "setFields", args: [{ location: { kind: "scratch", machine: thing } }] }],
	);
	await page.screen.findByText("New sessions you start here work in a new Railway sandbox.");
	await page.user.click(toggle);
	await waitFor(() => assert.equal(toggle.getAttribute("data-railway-sandbox-use"), "off"));
	assert.deepEqual(page.calls.log.filter((call) => call.contract === SessionDefaultsKind.name).at(-1)?.args, [
		{ location: null },
	]);
});

it("Railway sandbox's Settings says the linked Railway account", async () => {
	const page = await componentPage({ as: "owner" });
	const thing = await newRailwaySandbox();
	await signedIn();
	await setRailway(true);
	page.render(<Settings target={{ kind: "thing", workspace: page.pi, thing }} />);
	await page.screen.findByText("Linked as Cody");
	await page.loaded();
	assert.ok(page.screen.queryByText("Not linked") === null, "not the unlinked words while linked");
	assert.ok(page.screen.queryByText(/Connect Railway/) === null, "no connect instructions while linked");
});

it("a connected computer's Settings says how it stands, works as its user and writes it as the new sessions' place", async () => {
	const page = await componentPage({ as: "owner" });
	const machine = await addConnectedMachine({
		id: "m1",
		name: "m1-pro",
		platform: "linux",
		version: "0.7.2",
		status: "ready",
	});
	page.render(<Settings target={{ kind: "thing", workspace: page.pi, thing: machine }} />);
	await page.screen.findByText("Online");
	await page.screen.findByText("linux");
	await page.screen.findByText("0.7.2");
	await page.screen.findByText("Sessions work directly on that computer as its user.");
	const link = (await page.screen.findByText("Your computers at hatchway.run")).closest("a");
	assert.ok(link !== null, "the site is a link");
	assert.equal(link.getAttribute("href"), "https://hatchway.run");
	assert.equal(link.getAttribute("target"), "_blank");
	let use: HTMLElement | null = null;
	await waitFor(() => {
		use = document.querySelector("[data-machine-use]");
		assert.ok(use !== null, "the switch is there");
	});
	const toggle = use as unknown as HTMLElement;
	await waitFor(() => assert.equal(toggle.getAttribute("data-machine-use"), "off"));
	await page.user.click(toggle);
	await waitFor(() => assert.equal(toggle.getAttribute("data-machine-use"), "on"));
	assert.deepEqual(
		page.calls.log
			.filter((call) => call.contract === SessionDefaultsKind.name)
			.map(({ method, args }) => ({ method, args })),
		[{ method: "setFields", args: [{ location: { kind: "scratch", machine } }] }],
	);
	await page.screen.findByText("New sessions you start here work on this computer.");
	await page.user.click(toggle);
	await waitFor(() => assert.equal(toggle.getAttribute("data-machine-use"), "off"));
	assert.deepEqual(page.calls.log.filter((call) => call.contract === SessionDefaultsKind.name).at(-1)?.args, [
		{ location: null },
	]);
});

it("a connected computer's Settings says Offline while it is", async () => {
	const page = await componentPage({ as: "owner" });
	const machine = await addConnectedMachine({ id: "m2", name: "studio", status: "offline" });
	page.render(<Settings target={{ kind: "thing", workspace: page.pi, thing: machine }} />);
	await page.screen.findByText("Offline");
	const row = document.querySelector("[data-machine-state]");
	assert.equal(row?.getAttribute("data-machine-state"), "offline");
});
