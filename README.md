# Evolve Studio for Orca

<p align="center">
  <strong>English</strong> · <a href="README.zh-CN.md">简体中文</a>
</p>

<p align="center">
  <img alt="Version" src="https://img.shields.io/badge/version-v0.4.0-38bdf8?style=flat-square" />
  <img alt="Orca Engine" src="https://img.shields.io/badge/Orca-%3E%3D1.4.276-6366f1?style=flat-square" />
  <img alt="Zero Dependencies" src="https://img.shields.io/badge/dependencies-zero-22c55e?style=flat-square" />
  <img alt="License" src="https://img.shields.io/badge/license-MIT-94a3b8?style=flat-square" />
</p>

An Orca-native sidebar workbench for [`self-evolving-workflow`](https://github.com/catlog22/self-evolving-workflow), built as a zero-dependency thin shell over your local `evolve` CLI (`evolve kb ui --port 0 --format json`).

Manage your project's **Triage inbox**, **Tiered & Fuzzy Knowledge Base**, **Telemetry & Health**, **Sessions & Artifacts**, **CodeGraph**, and **Doctor & Skill Governance** directly inside Orca — with built-in **Orca Agent Launcher**, **read-only LLM artifact translation**, **cross-source `Cmd/Ctrl+K` search**, and **native bilingual (`en` / `zh-CN`) UI**.

> *All screenshots below are rendered directly from the real plugin UI (`panel.html`) using simulated project data (`acme-cloud`).*

![Evolve Studio Overview](docs/images/en/00-overview.png)

---

## Key Features

### 1. Triage Governance & Built-in Orca Agent Launcher

- **Unified Inbox & Live Badge**: Aggregates pending Wiki proposals, unharvested sessions, closeout queues, open/contested conflicts, reminders, and hook jobs into one triage workbench and Orca status bar badge.
- **Inline Diff & Candidate Routing**: Review pending Wiki changes with an inline red/green diff viewer before applying, or publish/route harvested candidates via `kb candidates publish` and `kb candidates route`.
- **Conflict Arbitration & Agent Launcher**: Compare conflicting entries side by side and launch local Orca agents (**Claude Code**, **Codex CLI**, etc.) directly into a Chat or Terminal tab — complete with lazy-loaded model & reasoning effort selection, persistent per-agent preferences, and structured governance prompts.

![Triage Governance and Orca Agent Launcher](docs/images/en/01-triage-agent.png)

### 2. Tiered & Fuzzy Memory Knowledge Base

- **Wiki + Episodic Unified View**: Browse, create, edit, and stage-propose `constraint`, `reference`, and `episodic` records with full **Merged** and **Knowledge Gate (`context`)** search modes.
- **4-Tier & Dynamic Topic Filtering**: Filter memories across `hot`, `warm`, `fuzzy`, and `deep` tiers and dynamic topic pills, with automatic capability gating when connected to older `evolve` CLIs.
- **Fuzzy Cluster Drill-Down & Lineage**: Inspect `[FUZZY · N]` consolidated clusters, browse folded/promoted member memories (`withinFuzzyId`), record adoption feedback, and trace lineage relations (`consolidates`, `promotes_to`, `supersedes`, `tier_promotions`).

![Tiered and Fuzzy Memory Knowledge Base](docs/images/en/02-knowledge-base.png)

### 3. Telemetry, Health Alerts & Fuzzy Consolidation

- **Visual Health Telemetry**: Track Wiki & episodic freshness, query hit rate, top/zero-hit queries, and the **4-tier episodic distribution bar** at a glance.
- **Signal-Driven Governance Alerts**: Surface actionable alerts from real backend signals such as `promotion_candidates`, structural imbalance, and remote retrieval zero-hit anomalies.
- **Fuzzy Consolidation & Lint Remediation**: Run `Dry-Run` or live fuzzy memory consolidation (with mode selection and `force-fold` toggle), inspect P0/P1/P2 lint findings, filter active vs. resolved conflict history, and export bundles (`markdown`, `json`, `notion`).

![Telemetry Health and Fuzzy Consolidation](docs/images/en/03-telemetry-health.png)

### 4. Multi-Tier Sessions, Workspace Terminals & Artifact Preview

- **Complete Session Traceability**: Inspect **Workflow Sessions** (step timeline, Run evidence, knowledge reads, artifacts), active **Orca Workspace Terminals** (with one-click **Focus Terminal**), **Managed Agents**, and **Host Sessions** (Claude, Codex, AGY).
- **Artifact Preview Modal & Read-Only Translation**: Open session Markdown artifacts right inside the panel with clean formatting, raw source toggle, one-click copy, and **read-only LLM multi-language translation** (displays translated view without ever modifying source files).

![Sessions, Workspace Terminals and Artifact Preview](docs/images/en/04-sessions-artifacts.png)

### 5. Interactive CodeGraph & Cross-Source Quick Search (`Cmd/Ctrl+K`)

- **Inline SVG Symbol Call Graph**: Explore indexed files, hub symbols, and an interactive **3-column SVG call graph** (`Callers | Selected Symbol | Callees`, 1–3 hops) with breadcrumb navigation and direct **Open in Editor** (`editor.open`) support.
- **Unified Command Bar (`Cmd/Ctrl+K`)**: Search Knowledge Base entries, CodeGraph symbols (`file:line`), and quick Skill governance shortcuts in parallel from anywhere in the workbench.

![CodeGraph Call Graph and Cross-Source Quick Search](docs/images/en/05-codegraph-cmdk.png)

### 6. Doctor, CLI Feature Matrix & Skill Safe Update

- **Collapsible Environment & Write-Only Model Config**: Inspect storage readiness, hooks, and LLM settings in persisted collapsible cards. API keys are written directly to config files with `0o600` permissions and are never echoed back or passed via CLI arguments.
- **Dynamic CLI Feature Matrix**: Automatically probes `/api/v1/health` capabilities and CLI SemVer to display enabled vs. upgrade-required features (`6/6 enabled`) and cleanly hide unsupported controls.
- **Skill Governance & Safe Update**: Audit installed skills (`up_to_date` / `outdated` / `locally_modified`), multi-host symlink health, contract validation (`skill-validate`), inline learnings, and conflict-aware **Safe Update / Force Overwrite / Agent Merge**.

![Doctor, CLI Feature Matrix and Skill Safe Update](docs/images/en/06-doctor-skills.png)

### Additional Workbench Highlights

- **Background Task Drawer (`Tasks`)**: Long-running actions (`harvest-pending`, `harvest-session`, `kb-consolidate`, etc.) execute asynchronously with live log streaming, cancellation, external worker lock merging, and idle-timeout reset on progress.
- **Workspace Auto-Follow**: Automatically follows the focused Orca workspace, displaying deduplicated `project` / `worktree` / `branch` metadata and detecting remote SSH/WSL hosts gracefully.
- **Orca Theme & Multi-Surface Native**: Styled exclusively with Orca's `--orca-*` CSS variables and inline SVGs; compatible with Orca Desktop, `orca serve` web clients, and narrow viewports.

---

## Architecture

- **Zero Upstream Vendoring & Zero Dependencies**: Bundles only the thin Orca plugin shell (`orca-plugin.json`, `src/protocol.ts`, `src/worker.ts`, `src/panel/**`, `panel.html`). No `self-evolving-workflow` source code, no native binaries (`@colbymchenry/codegraph`, `@node-rs/jieba`), and no `npm install` step required.
- **Trusted Worker Proxy (`src/worker.ts`)**:
  - Launches your installed `evolve` CLI with a random 48-char hex `EVOLVE_PANEL_TOKEN` passed via environment variable (never written to disk or CLI args).
  - Proxies allowlisted `/api/v1/*` requests and SSE events (`agent`, `mutation`) over Orca's `plugin.request` / `panels.post` bridge with stat-fingerprint GET caching, in-flight deduplication, and domain-scoped cache invalidation.
  - Exposes allowlisted sync/async CLI actions (`panel.runAction`, `panel.startAction`), Orca Agent & Terminal RPCs, and read-only LLM translation.
- **Isolated-Frame Self-Contained UI (`src/panel/` → `panel.html`)**: Authored as modular CSS/JS files and compiled via zero-dependency `node scripts/build-panel.mjs` into a single inline `panel.html` compatible with Orca's network-isolated `ui: "html"` sandbox (no external `<script>`/`<link>`, no direct `fetch()` or `EventSource`).

---

## Installation

### Prerequisites

- **Orca** `>= 1.4.276`
- **[`self-evolving-workflow`](https://github.com/catlog22/self-evolving-workflow)** (`evolve` CLI available on `PATH`, or configured via the `evolveBin` setting)

### Install via Orca CLI

```sh
orca plugin install zhao-wuyan/evolve-orca
```

### Update to the Latest Release

```sh
orca plugin update zhao-wuyan.evolve
```

---

## Settings, Commands & MCP

### Plugin Settings (`Settings -> Plugins -> Evolve Studio`)

| Setting Key | Type | Default | Description |
| --- | --- | --- | --- |
| `evolveBin` | `string` | `""` | Optional override for launching Evolve (defaults to `evolve` on `PATH`; e.g. `node /path/to/self-evolving-workflow/dist/workflow-cli.js`). |
| `autoFollowWorkspace` | `boolean` | `true` | Automatically switch the active Evolve workspace when focus changes in Orca. |
| `language` | `enum` | `"auto"` | Display language: `auto` (follow `window.orca.locale`), `zh-CN`, or `en`. |

### Contributed Capabilities

- **Sidebar Panel**: `Evolve Studio`
- **Status Bar Item**: `triage-badge` (shows live pending count & tone; click to refresh and focus Triage)
- **Commands**:
  - `evolve.refreshStatus` — *Evolve: Refresh Status & Focus Triage*
  - `evolve.quickSearch` — *Evolve: Quick Search (Cmd/Ctrl+K)*
- **MCP Server**: `evolve` (`evolve kb mcp`)

---

## Development

### Repository Layout

```text
├── orca-plugin.json                # Orca Manifest v2 declaration
├── panel.html                      # Compiled self-contained panel (generated from src/panel/)
├── src/
│   ├── protocol.ts                 # Panel <-> Worker RPC & event contract
│   ├── worker.ts                   # Trusted worker proxy, CLI runner & cache layer
│   ├── worker.test.ts              # Worker & VM-based panel regression test suite (53 tests)
│   └── panel/
│       ├── template.html           # Panel HTML shell & modal containers
│       ├── main.js                 # Bootstrap & lifecycle entrypoint
│       ├── core/                   # i18n, state, controls, capabilities, api, navigation, charts, command-bar, activity, agent-launch
│       ├── tabs/                   # triage, kb, telemetry, sessions, codegraph, doctor
│       └── styles/                 # base.css, components.css, widgets.css (--orca-* tokens)
├── scripts/
│   ├── build-panel.mjs             # Zero-dependency bundler + vm.Script syntax checker
│   ├── check-upstream-sync.mjs     # Upstream CLI/API contract drift detector
│   ├── release.mjs                 # SemVer bumper, pre-flight checker & changelog extractor
│   └── sync-dev-runtime.ps1        # Windows helper to sync & hot-reload into Orca dev runtime
└── docs/images/                    # Bilingual showcase screenshots (en/ & zh-CN/)
```

### Local Workflow

```sh
git config core.hooksPath .githooks     # auto-rebuild & stage panel.html on commit
node scripts/build-panel.mjs            # assemble panel.html from src/panel/ sources
node scripts/build-panel.mjs --check    # verify panel.html is in sync with sources
node scripts/release.mjs --check        # verify manifest, panel, changelog & git symlinks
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

---

## Versioning & Release

Orca plugins use SemVer in `orca-plugin.json` paired with **immutable** `vX.Y.Z` Git tags (never force-push or move a published tag):

```sh
node scripts/release.mjs --bump minor               # or patch | major | X.Y.Z
# Edit CHANGELOG.md under the newly added version section
node scripts/release.mjs --check --tag v0.4.0
orca plugin validate .
orca plugin release-entry .
orca plugin test .
git commit -am "chore(release): v0.4.0"
git tag v0.4.0
git push origin main v0.4.0
```

Pushing a `v*.*.*` tag triggers [`.github/workflows/release.yml`](.github/workflows/release.yml), which validates the tag against `orca-plugin.json`, checks `panel.html` and `CHANGELOG.md`, and publishes a GitHub Release automatically.

## License

[MIT](orca-plugin.json)
