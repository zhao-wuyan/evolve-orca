# Evolve Studio for Orca

An Orca-native sidebar workbench for [`self-evolving-workflow`](https://github.com/catlog22/self-evolving-workflow), built as a thin shell over the local `evolve` CLI (`evolve kb ui --port 0 --format json`).

## Architecture

- **Zero upstream vendoring**: Does not bundle `self-evolving-workflow` source code or native binaries (`@colbymchenry/codegraph`, `@node-rs/jieba`).
- **Transparent Worker Proxy (`src/worker.ts`)**: Spawns the user's installed `evolve` CLI with a random `EVOLVE_PANEL_TOKEN`, proxies `/api/v1/*` and SSE events over Orca's `plugin.request` / `panels.post` bridge, follows `workspace.changed`, and opens files via `editor.open`.
- **Modular UI (`src/panel/` -> `panel.html`)**: Authored as small CSS/JS modules under `src/panel/` and compiled via zero-dependency `node scripts/build-panel.mjs` into the single self-contained `panel.html` required by Orca's `srcdoc` sandbox. Styled exclusively with Orca's `--orca-*` theme tokens and inline SVG visualizations.

## Development

```sh
git config core.hooksPath .githooks   # auto-rebuild & stage panel.html on commit
node scripts/build-panel.mjs          # assemble panel.html from src/panel/ sources
orca plugin validate .
orca plugin test .
```

To sync and hot-reload into a local Orca dev runtime folder (Windows):

```powershell
.\scripts\sync-dev-runtime.ps1 -Reload
```

To point at a local checkout of `self-evolving-workflow`, open **Settings -> Plugins -> Evolve Studio -> Evolve CLI command** and set:

```text
node /path/to/self-evolving-workflow/dist/workflow-cli.js
```
