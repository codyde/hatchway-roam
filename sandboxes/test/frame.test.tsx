// frame.test.tsx: the sandbox frame around a session's message box, as the page draws it on a real server
// (`componentPage`) and a fake Hatchway hub. The frame shows while the shown conversation works on New sandbox or on
// its own sandbox, goes when the session moves elsewhere and comes back when it moves back; it names the sandbox the
// hub made; and it adds no layout: the field's box is the same with the frame and without it, and the tab covers
// neither the message's first line, the controls, the composer's notices nor the presence chip, on a desktop and at
// 390px. A component test because the frame is CSS over the composer's real DOM, and its box is Chromium's to measure.
// roam-test: server sandboxes/test/page-server.ts
// roam-test: own server (the fake hub and the sandbox service are the case's own)

import assert from "node:assert/strict";
import { it } from "node:test";
import type { PluginName, SessionId } from "@earendil-works/pi-roam/v1";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { type ComponentPage, componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { SessionFrame } from "@earendil-works/pi-roam/v1/web/coding";
import { waitFor } from "@testing-library/dom";
import { addConnectedMachine, ensure, moveTo, newSandbox, thisDevice } from "./frame.node.ts";

/** What the test's own server-side writes are by (its plugin source). */
const BY = { kind: "plugin", plugin: "pi.testing" as PluginName } as const;

/** A phone's viewport, as `page.setViewport` takes it. */
const PHONE = { width: 390, height: 844, phone: true } as const;

type Box = {
	readonly left: number;
	readonly top: number;
	readonly right: number;
	readonly bottom: number;
	readonly width: number;
	readonly height: number;
};

function rect(el: Element | null): Box | null {
	if (el === null) return null;
	const r = el.getBoundingClientRect();
	return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
}

function rectOf(selector: string): Box | null {
	return rect(document.querySelector(selector));
}

/** Starts a session in Team that works in a scratch folder on New sandbox. */
async function sessionOnNewSandbox(page: ComponentPage, newSandboxId: string): Promise<SessionId> {
	return sessionOnMachine(page, newSandboxId);
}

/** Starts a session in Team that works in a scratch folder on `machine`. */
async function sessionOnMachine(page: ComponentPage, machine: string): Promise<SessionId> {
	const made = await page.things.makeWorkspace({
		kind: SessionWorkspace.name,
		workspace: page.team,
		name: "Fix login",
		input: { model: null, location: { kind: "scratch", machine } },
		by: BY,
	});
	return made as SessionId;
}

/** What the composer and the frame around it measure now. */
function measure() {
	const field = document.querySelector("[data-composer-field]") as HTMLElement | null;
	const composer = document.querySelector("[data-composer]") as HTMLElement | null;
	const frame = document.querySelector("[data-hatchway-sandbox-tab]") as HTMLElement | null;
	const prompt = field?.querySelector("[data-message]") as HTMLElement | null;
	const head = composer?.firstElementChild as HTMLElement | null;
	const chip = document.querySelector("[data-coding-here]") as HTMLElement | null;
	const promptBox = rect(prompt);
	return {
		field: rect(field),
		composer: rect(composer),
		frame: rect(frame),
		label: frame?.querySelector("[data-hatchway-sandbox-tab-label]") as HTMLElement | null,
		// The first line of the message starts inside the message box's own padding.
		textTop:
			promptBox === null
				? null
				: promptBox.top + Number.parseFloat(prompt === null ? "0" : getComputedStyle(prompt).paddingTop),
		head: head !== null && head.getBoundingClientRect().height > 0 ? rect(head) : null,
		chip: rect(chip),
		controls: field === null ? [] : [...field.querySelectorAll("button")].map((button) => rect(button) as Box),
	};
}

/** Waits until the frame's entry animation is over: its line at full strength. */
async function settled(): Promise<void> {
	await waitFor(() => {
		const field = document.querySelector("[data-composer-field]");
		assert.ok(field !== null, "the field is there");
		assert.equal(getComputedStyle(field, "::after").opacity, "1", "the frame finished appearing");
	});
}

it("the frame appears on New sandbox, goes when the session moves elsewhere, and comes back on its sandbox", async () => {
	const page = await componentPage({ as: "owner" });
	const newSandboxId = await newSandbox();
	const session = await sessionOnNewSandbox(page, newSandboxId);
	page.render(<SessionFrame session={session} />);

	// Before the box exists the frame names Hatchway's sandbox.
	await page.screen.findByText("sandbox · Hatchway");
	await waitFor(() =>
		assert.equal(
			document.querySelector("[data-composer-field]")?.getAttribute("data-hatchway-sandbox"),
			"",
			"the field is marked",
		),
	);
	assert.ok(document.querySelector("[data-hatchway-sandbox-marker]") !== null, "the composer part marks the composer");

	// Moved to This device: the frame goes, with the mark and the tab.
	await moveTo(session, await thisDevice(), "/");
	await waitFor(() => assert.ok(rectOf("[data-hatchway-sandbox-tab]") === null, "the tab went"));
	await waitFor(() =>
		assert.equal(
			document.querySelector("[data-composer-field]")?.getAttribute("data-hatchway-sandbox"),
			null,
			"the mark went",
		),
	);
	await page.loaded();
	assert.ok(page.screen.queryByText(/^sandbox · /) === null, "no frame words on This device");

	// Its own sandbox, made at the hub: the frame names it as the hub does.
	const sandbox = await ensure(session);
	const named = await page.things.thing(sandbox);
	assert.ok(named !== undefined, "the sandbox thing is there");
	await page.screen.findByText(`sandbox · ${named.name}`);
	assert.equal(
		document.querySelector("[data-composer-field]")?.getAttribute("data-hatchway-sandbox-label"),
		`sandbox · ${named.name}`,
	);
});

it("the frame adds no layout and covers neither the message, the controls, the notices nor the presence chip", async () => {
	const page = await componentPage({ as: "owner" });
	const newSandboxId = await newSandbox();
	const session = await sessionOnNewSandbox(page, newSandboxId);
	page.render(<SessionFrame session={session} />);
	await page.screen.findByText("sandbox · Hatchway");
	await settled();

	const on = measure();
	assert.ok(on.field !== null && on.frame !== null, "the field and the frame are drawn");
	const field = on.field as Box;
	const frame = on.frame as Box;
	// The tab sits on the field's top edge, centred, inside the field's width: 8px above its edge and 8px below.
	assert.ok(Math.abs(frame.top - (field.top - 8)) <= 1, `tab top ${frame.top} vs field top ${field.top}`);
	assert.ok(Math.abs(frame.bottom - (field.top + 8)) <= 1, `tab bottom ${frame.bottom} vs field top ${field.top}`);
	assert.ok(frame.left >= field.left && frame.right <= field.right, "the tab stays inside the field's width");
	// It covers no words: the first line of the message starts below the tab.
	assert.ok(
		on.textTop !== null && frame.bottom <= on.textTop + 0.5,
		`tab bottom ${frame.bottom} over text ${on.textTop}`,
	);
	// Nor a control: every button of the field stands below it.
	for (const control of on.controls) assert.ok(frame.bottom <= control.top + 0.5, "a control is under the tab");
	// Nor a notice: this session has no model, so the composer shows one above the field.
	assert.ok(on.head !== null, "the composer shows its notice above the field");
	assert.ok(frame.top >= (on.head as Box).bottom - 0.5, `tab top ${frame.top} over notice ${(on.head as Box).bottom}`);
	// Nor the presence chip above the composer.
	assert.ok(on.chip !== null, "the session shows its presence chip");
	assert.ok(
		frame.top >= (on.chip as Box).bottom - 0.5,
		`tab top ${frame.top} over the chip ${(on.chip as Box).bottom}`,
	);

	// Without the frame (the session moved to This device): the field's and the composer's boxes are the same.
	await moveTo(session, await thisDevice(), "/");
	await waitFor(() =>
		assert.equal(document.querySelector("[data-composer-field]")?.getAttribute("data-hatchway-sandbox"), null),
	);
	await waitFor(() =>
		assert.equal(
			getComputedStyle(document.querySelector("[data-composer-field]") as HTMLElement, "::after").content,
			"none",
		),
	);
	await page.loaded();
	const off = measure();
	for (const side of ["left", "top", "right", "bottom"] as const) {
		assert.ok(
			Math.abs((off.field as Box)[side] - field[side]) <= 0.5,
			`field ${side}: ${(off.field as Box)[side]} vs ${field[side]}`,
		);
		assert.ok(
			Math.abs((off.composer as Box)[side] - (on.composer as Box)[side]) <= 0.5,
			`composer ${side}: ${(off.composer as Box)[side]} vs ${(on.composer as Box)[side]}`,
		);
	}

	// At 390px the frame still fits: inside the field, inside the screen, and the field still doesn't move.
	await page.setViewport(PHONE);
	await moveTo(session, newSandboxId, "/root");
	await page.screen.findByText("sandbox · Hatchway");
	await settled();
	const phone = measure();
	assert.ok(phone.field !== null && phone.frame !== null, "the field and the frame are drawn at 390px");
	const phoneField = phone.field as Box;
	const phoneFrame = phone.frame as Box;
	assert.ok(
		phoneFrame.left >= phoneField.left && phoneFrame.right <= phoneField.right,
		"the tab stays inside the field at 390px",
	);
	assert.ok(phoneFrame.left >= 0 && phoneFrame.right <= window.innerWidth, "the tab stays on the screen at 390px");
	assert.ok(
		phoneField.left - 6 >= -0.5 && phoneField.right + 6 <= window.innerWidth + 0.5,
		"the frame stays on the screen at 390px",
	);
	assert.ok(phoneFrame.bottom <= (phone.textTop as number) + 0.5, "the tab covers no words at 390px");
	await moveTo(session, await thisDevice(), "/");
	await waitFor(() =>
		assert.equal(document.querySelector("[data-composer-field]")?.getAttribute("data-hatchway-sandbox"), null),
	);
	await page.loaded();
	const phoneOff = measure();
	for (const side of ["left", "top", "right", "bottom"] as const) {
		assert.ok(
			Math.abs((phoneOff.field as Box)[side] - phoneField[side]) <= 0.5,
			`390px field ${side}: ${(phoneOff.field as Box)[side]} vs ${phoneField[side]}`,
		);
	}
});

it("a session on a connected computer shows the machine frame, and its long name stays inside the field at 390px", async () => {
	const page = await componentPage({ as: "owner" });
	const machine = await addConnectedMachine({ id: "m1", name: "m1-pro", platform: "linux", version: "1.0.0" });
	const session = await sessionOnMachine(page, machine);
	page.render(<SessionFrame session={session} />);
	await page.screen.findByText("machine · m1-pro");
	assert.equal(
		document.querySelector("[data-composer-field]")?.getAttribute("data-hatchway-sandbox-kind"),
		"machine",
	);
	assert.equal(document.querySelector("[data-hatchway-sandbox-tab]")?.getAttribute("data-hatchway-sandbox-tab-kind"), "machine");
	await settled();
	const longName = "a-very-long-computer-name-".repeat(6);
	await page.things.rename({ thing: machine, name: longName });
	await page.setViewport(PHONE);
	await page.screen.findByText(`machine · ${longName}`);
	await settled();
	const shown = measure();
	assert.ok(shown.field !== null && shown.frame !== null && shown.label !== null);
	const field = shown.field as Box;
	const frame = shown.frame as Box;
	assert.ok(frame.left >= field.left, "the machine tab starts inside the field at 390px");
	assert.ok(frame.right <= field.right, "the machine tab ends inside the field at 390px");
	assert.ok(frame.left >= 0 && frame.right <= window.innerWidth, "the machine tab stays on the screen at 390px");
	assert.ok(field.left - 6 >= -0.5 && field.right + 6 <= window.innerWidth + 0.5, "the frame stays on screen");
	assert.ok(shown.label.scrollWidth > shown.label.clientWidth, "the machine name is cut");
	assert.ok(frame.width < field.width, "the machine tab is narrower than the field");

	// On This device the machine frame goes.
	await moveTo(session, await thisDevice(), "/");
	await waitFor(() => assert.ok(rectOf("[data-hatchway-sandbox-tab]") === null, "the tab went"));
	await waitFor(() =>
		assert.equal(document.querySelector("[data-composer-field]")?.getAttribute("data-hatchway-sandbox"), null),
	);
	await page.loaded();
	assert.ok(page.screen.queryByText(/^machine · /) === null, "no frame words on This device");
});

it("a long sandbox name is cut with an ellipsis, the tab staying inside the field", async () => {
	const page = await componentPage({ as: "owner" });
	const newSandboxId = await newSandbox();
	const session = await sessionOnNewSandbox(page, newSandboxId);
	page.render(<SessionFrame session={session} />);
	const sandbox = await ensure(session);
	const longName = "a-very-long-sandbox-name-".repeat(8);
	await page.things.rename({ thing: sandbox, name: longName });
	await page.screen.findByText(`sandbox · ${longName}`);
	await settled();
	const shown = measure();
	assert.ok(
		shown.field !== null && shown.frame !== null && shown.label !== null,
		"the field, the frame and its label are drawn",
	);
	assert.ok((shown.frame as Box).left >= (shown.field as Box).left, "the tab starts inside the field");
	assert.ok((shown.frame as Box).right <= (shown.field as Box).right, "the tab ends inside the field");
	assert.ok(shown.label.scrollWidth > shown.label.clientWidth, "the name is cut");
	assert.ok((shown.frame as Box).width < (shown.field as Box).width, "the tab is narrower than the field");
});
