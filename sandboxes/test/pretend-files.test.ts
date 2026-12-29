// New sandbox's pretend file system: it knows folders only, makes and places them, and refuses files and commands in
// plain words.

import assert from "node:assert/strict";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { PRETEND_REFUSED, PretendEnv } from "../pretend-files.ts";

it("knows folders: makes one, answers it as a directory, and lists none", async () => {
	const env = new PretendEnv();
	const made = await env.createDir("/scratch/s1", { recursive: true }, context);
	assert.equal(made.ok, true);
	const info = await env.fileInfo("/scratch/s1", context);
	assert.ok(info.ok && info.value.kind === "directory");
	assert.equal(info.value.path, "/scratch/s1");
	const placed = await env.canonicalPath("/scratch/./s1", context);
	assert.ok(placed.ok && placed.value === "/scratch/s1");
	const listed = await env.listDir("/scratch", context);
	assert.ok(listed.ok && listed.value.length === 0);
});

it("refuses files, commands and watching in plain words", async () => {
	const env = new PretendEnv();
	const written = await env.writeFile("/root/note.txt", "hi", context);
	assert.ok(!written.ok && written.error.message === PRETEND_REFUSED);
	const read = await env.readTextFile("/root/note.txt", context);
	assert.ok(!read.ok && read.error.message === PRETEND_REFUSED);
	const ran = await env.exec("echo hi", undefined, context);
	assert.ok(!ran.ok && ran.error.code === "shell_unavailable" && ran.error.message === PRETEND_REFUSED);
	const watched = await env.watch([{ path: "/root" }], () => {}, context);
	assert.ok(!watched.ok && watched.error.message === PRETEND_REFUSED);
});
