// Pages people see, on a fake hub: the dropdown's From a workspace group and the frame it gives, and a project made
// from a workspace whose sessions start from it (see workspaces-page.node.ts).
import { it } from "node:test";
import { dropdownCase, projectCase } from "./workspaces-page.node.ts";

it("the dropdown lists workspaces under From a workspace, shows a building or failed one not choosable with why, and frames a choice", async () => {
	await dropdownCase();
});

it("a project made from a workspace starts on it, shows it in the dropdown, and choosing This Pi and coming back works", async () => {
	await projectCase();
});
