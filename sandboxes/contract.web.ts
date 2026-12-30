// The web page's contract for the Preview pane: its side part token, declared here so the address can name it.

import { plugin } from "@earendil-works/pi-roam/v1/web";

/** The plugin's names on the page. */
const sandboxesWeb = plugin("hatchway-sandboxes");

/** The Preview pane's side part: no value of its own beyond being open. */
export const PreviewPane = sandboxesWeb.sidePart<undefined>("preview");
