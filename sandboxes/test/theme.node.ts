// The Hatchway Theme plugin for the screenshots: its checkout beside this repository, or none, and the pictures are
// then in Pi Roam's own look.

import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

const FOLDER = fileURLToPath(new URL("../../../hatchway-theme/theme", import.meta.url));

export const THEME: readonly string[] = existsSync(FOLDER) ? [FOLDER] : [];
