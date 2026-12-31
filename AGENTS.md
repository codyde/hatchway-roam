# Working on Hatchway for Pi Roam

- **Run everything through `dev/limit <seconds> <command>`** (Node 26, ends a hung run): `dev/limit 60 npx tsc -p .`, `dev/limit 180 npm test`. Give the bash tool a `timeout` too, always. A run that hits its limit is a finding: read why, never raise the limit and wait. An agent once sat on one hung page test for five hours. Tabs, not spaces. `npm run format`, `npm run check`, `npm test`, `dev/page` (the page tests; never change package.json for less than a package: Pi then asks for an install).
- Pi Roam's source and docs: `/Users/codydearkland/Library/Application Support/Pi/runtime/5d384d0639b4986f419b418bb3c35e82244a4240e8e81b5ee20ff7b8df262ec0/pi-roam/node_modules/@earendil-works/pi-roam` (`docs/`, `plugins/`, `src/api/`). Quote the path: it has spaces. Read the real API before using it; never guess a signature.
- Design tokens Pi Roam draws with: `/Users/codydearkland/Library/Application Support/Pi/runtime/5d384d0639b4986f419b418bb3c35e82244a4240e8e81b5ee20ff7b8df262ec0/pi-roam/node_modules/@earendil-works/design-tokens/dist/pi/tokens.css`.
- Brand source, read only: `/tmp/hw/brand/kit`. Hatchway Desktop's theme for reference: `/tmp/hw/desktop/src/theme.rs`.
- An earlier plugin existed. It is archived. Do not open or copy it.
- `look/palettes.ts` is the contract between stylesheets and code. Do not change it without telling the main agent.
- `sandboxes/`: read `sandboxes/docs/design.md` first. `contract.ts` and `hub.ts` are its contracts: change them only when the design can't work without it, and say so in your report.
- **Never kill a process you did not start.** Pi Roam runs `pi-env hold`, `pi-env serve`, node and Chrome for the user's live work on this Mac. No `pkill`, no `killall`, no killing by a pattern: keep the PIDs you started and stop only those.
- **Never contact a real Hatchway hub.** No requests to hatchway.run, no `hatchway` command, no reading of `~/.config/hatchway`. Tests use the fake hub in `sandboxes/test/`. The main agent runs the live tests.
- The hub's source, read only: `/tmp/hw/rungate/crates/vmhub/src` (`api.rs`, `exec.rs`, `tunnel.rs`, `trash.rs`); Hatchway Desktop's client: `/tmp/hw/desktop/src/hub`.
- In `look/`, every CSS rule sits below one of its attributes on `:root`, so Pi Roam's own look is untouched when the theme is `original` or the plugin is off.
- Style Pi Roam only through its `--semantic-*` tokens and stable `data-*` hooks. Never target hashed class names. A missing hook must degrade to nothing, not break a screen.
- Never install, apply, restart or configure plugins in the running Pi. Never touch other projects. Do not commit; the main agent does.
- The brand kit's fonts are private. This repository stays private.
- Comments say why, briefly. Text people read is plain and short, in sentence case.
- **Work only in the folder your task names.** `~/projects/hatchway-roam` (branch `installed`) is what the user's Pi runs: never edit it.
