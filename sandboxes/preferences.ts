// Where new sessions started before a place's sandbox switch went on, per person: by the Session defaults thing, its
// location then, so switching off puts a project's own folder back.

import { map } from "@earendil-works/pi-roam/v1";
import { type LocationChoiceOrNull, LocationChoiceOrNull as LocationSchema } from "@earendil-works/pi-roam/v1/sessions";
import { sandboxesPlugin } from "./plugin.ts";

export const BeforeSandbox = sandboxesPlugin.preference<Readonly<Record<string, LocationChoiceOrNull>>>("before", {
	version: 1,
	schema: map(LocationSchema),
	default: {},
});
