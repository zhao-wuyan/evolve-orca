# Evolve Studio for Orca

An Orca-native sidebar workbench for [`self-evolving-workflow`](https://github.com/catlog22/self-evolving-workflow), built as a thin shell over the local `evolve` CLI (`evolve kb ui --port 0 --format json`).

## Architecture

- **Zero upstream vendoring**: Does not bundle `self-evolving-workflow` source code or native binaries (`@colbymchenry/codegraph`, `@node-rs/jieba`).
- **Transparent Worker Proxy (`src/worker.ts`)**: Spawns the user's installed `evolve` CLI with a random `EVOLVE_PANEL_TOKEN`, proxies `/api/v1/*` and SSE events over Orca's `plugin.request` / `panels.post` bridge, follows `workspace.changed`, and opens files via `editor.open`.
- **Modular UI (`src/panel/` -> `panel.html`)**: Authored as small CSS/JS modules under `src/panel/` and compiled via zero-dependency `node scripts/build-panel.mjs` into the single self-contained `panel.html` required by Orca's `srcdoc` sandbox. Styled exclusively with Orca's `--orca-*` theme tokens and inline SVG visualizations.

## Installation

Install the latest tagged release directly from GitHub via Orca CLI:

```sh
orca plugin install zhao-wuyan/evolve-orca
```

Update to the newest `vX.Y.Z` tag:

```sh
orca plugin update zhao-wuyan.evolve
```

## Development

```sh
git config core.hooksPath .githooks   # auto-rebuild & stage panel.html on commit
node scripts/build-panel.mjs          # assemble panel.html from src/panel/ sources
node scripts/release.mjs --check      # verify panel sync, manifest, changelog & git symlinks
orca plugin validate .
orca plugin test .
```

## Versioning & Release

Orca plugins use SemVer in `orca-plugin.json` paired with **immutable** `vX.Y.Z` Git tags (never move or overwrite a published tag):

```sh
node scripts/release.mjs --bump minor               # or patch | major | X.Y.Z
# Edit CHANGELOG.md under the newly added version section
node scripts/release.mjs --check --tag v0.2.0
orca plugin validate . && orca plugin test .
git commit -am "chore(release): v0.2.0"
git tag v0.2.0
git push origin main v0.2.0
```

Pushing a `v*.*.*` tag triggers `.github/workflows/release.yml`, which verifies the tag matches `orca-plugin.json`, checks `panel.html` and `CHANGELOG.md`, and publishes a GitHub Release automatically. To list on Orca's community catalog (`stablyai/orca-community-plugins`), add the GitHub repository topic `orca-plugin`.

To sync and hot-reload into a local Orca dev runtime folder (Windows):

```powershell
.\scripts\sync-dev-runtime.ps1 -Reload
```

To point at a local checkout of `self-evolving-workflow`, open **Settings -> Plugins -> Evolve Studio -> Evolve CLI command** and set:

```text
node /path/to/self-evolving-workflow/dist/workflow-cli.js
```
