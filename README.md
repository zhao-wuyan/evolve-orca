# Evolve Studio for Orca

An Orca-native sidebar workbench for [`self-evolving-workflow`](https://github.com/catlog22/self-evolving-workflow), built as a thin shell over the local `evolve` CLI (`evolve kb ui --port 0 --format json`).

## Architecture

- **Zero upstream vendoring**: Does not bundle `self-evolving-workflow` source code or native binaries (`@colbymchenry/codegraph`, `@node-rs/jieba`).
- **Transparent Worker Proxy (`src/worker.ts`)**: Spawns the user's installed `evolve` CLI with a random `EVOLVE_PANEL_TOKEN`, proxies `/api/v1/*` and SSE events over Orca's `plugin.request` / `panels.post` bridge, follows `workspace.changed`, and opens files via `editor.open`.
- **Orca-native single-file UI (`panel.html`)**: Styled exclusively with Orca's `--orca-*` theme tokens and inline SVG visualizations. Works on both Orca desktop (`<webview>` isolated frame) and `orca serve` browser clients.

## Development

```sh
orca plugin validate .
orca plugin test .
orca plugin dev watch .
```

To point at a local checkout of `self-evolving-workflow`, open **Settings -> Plugins -> Evolve Studio -> Evolve CLI command** and set:

```text
node C:/Users/Zhaojinglin/orca/workspaces/self-evolving-workflow/feat-orca-plugin/dist/workflow-cli.js
```
