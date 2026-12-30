// hub-client.ts's exposure calls against the fake hub: creating a public link with its idempotency key, the hub's
// refusal words for a taken name and a port it won't expose, changing visibility, listing and removing.

import assert from "node:assert/strict";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { HubError, hubClient } from "../hub-client.ts";
import { fakeHub } from "./fake-hub.ts";

async function withHub(run: (fake: Awaited<ReturnType<typeof fakeHub>>) => Promise<void>): Promise<void> {
	const fake = await fakeHub();
	try {
		await run(fake);
	} finally {
		await fake.close();
	}
}

async function aBox(fake: Awaited<ReturnType<typeof fakeHub>>): Promise<string> {
	const hub = hubClient({ config: fake.config });
	const box = await hub.create({ name: "web", key: "box-key", provider: "hatchway" }, context);
	return box.id;
}

it("creates a public exposure once under its idempotency key, lists it and removes it", async () => {
	await withHub(async (fake) => {
		const hub = hubClient({ config: fake.config });
		const box = await aBox(fake);
		const first = await hub.createExposure(
			{ box, port: 3000, name: "web-preview", visibility: "public", key: "expose-1" },
			context,
		);
		assert.equal(first.name, "web-preview");
		assert.equal(first.hostname, "web-preview.hatchway.run");
		assert.equal(first.url, "https://web-preview.hatchway.run/");
		assert.equal(first.port, 3000);
		assert.equal(first.visibility, "public");
		assert.equal(first.boxId, box);
		assert.equal(first.runnerOnline, true);
		// A retry with the same key answers the first exposure, not a second.
		const again = await hub.createExposure(
			{ box, port: 3000, name: "web-preview", visibility: "public", key: "expose-1" },
			context,
		);
		assert.equal(again.id, first.id);
		assert.equal(fake.counts.exposuresCreated, 1);

		const listed = await hub.exposures(context);
		assert.equal(listed.length, 1);
		assert.deepEqual(listed[0], first);

		await hub.removeExposure(first.id, context);
		assert.deepEqual(await hub.exposures(context), []);
		// Removing one already gone does nothing.
		await hub.removeExposure(first.id, context);
		assert.equal(fake.counts.exposuresRemoved, 1);
	});
});

it("refuses a taken name with the hub's words and leaves the first exposure alone", async () => {
	await withHub(async (fake) => {
		const hub = hubClient({ config: fake.config });
		const box = await aBox(fake);
		await hub.createExposure({ box, port: 3000, name: "taken", visibility: "public", key: "a" }, context);
		await assert.rejects(
			hub.createExposure({ box, port: 4000, name: "taken", visibility: "public", key: "b" }, context),
			(error: unknown) => {
				assert.ok(error instanceof HubError);
				assert.equal(error.kind, "refused");
				assert.match(error.message, /already in use/);
				return true;
			},
		);
		assert.equal(fake.exposures.size, 1);
	});
});

it("refuses the ports the hub won't expose publicly with its words, and keeps them private", async () => {
	await withHub(async (fake) => {
		const hub = hubClient({ config: fake.config });
		const box = await aBox(fake);
		await assert.rejects(
			hub.createExposure({ box, port: 22, name: "ssh", visibility: "public", key: "ssh" }, context),
			(error: unknown) => {
				assert.ok(error instanceof HubError);
				assert.equal(error.kind, "refused");
				assert.match(error.message, /port 22 \(SSH\) can't be exposed public/);
				return true;
			},
		);
		const privateOne = await hub.createExposure(
			{ box, port: 22, name: "ssh-private", visibility: "private", key: "ssh-private" },
			context,
		);
		assert.equal(privateOne.url, null);
		await assert.rejects(
			hub.patchExposure(privateOne.id, { visibility: "public" }, context),
			(error: unknown) => {
				assert.ok(error instanceof HubError);
				assert.equal(error.kind, "refused");
				assert.match(error.message, /port 22 \(SSH\) can't be exposed public/);
				return true;
			},
		);
		const back = await hub.patchExposure(privateOne.id, { visibility: "public", port: 3000 }, context);
		assert.equal(back.url, "https://ssh-private.hatchway.run/");
	});
});

it("makes an exposure private again and answers not-found for one that has gone", async () => {
	await withHub(async (fake) => {
		const hub = hubClient({ config: fake.config });
		const box = await aBox(fake);
		const made = await hub.createExposure(
			{ box, port: 3000, name: "shop", visibility: "public", key: "shop" },
			context,
		);
		const hidden = await hub.patchExposure(made.id, { visibility: "private" }, context);
		assert.equal(hidden.visibility, "private");
		assert.equal(hidden.url, null);
		await hub.removeExposure(made.id, context);
		await assert.rejects(
			hub.patchExposure(made.id, { visibility: "public" }, context),
			(error: unknown) => error instanceof HubError && error.kind === "not-found",
		);
	});
});
