# Evolve Studio — Full User & Developer Guide

<p align="center">
  <a href="../README.en.md">← Back to README</a> · <a href="guide.md">简体中文</a> · <strong>English</strong>
</p>

This guide covers full feature details, remote workspace transport architecture, plugin settings, internal architecture, local development, and release workflow for **Evolve Studio for Orca**.

- [Feature Details](#feature-details)
- [Remote Workspaces & Settings](#remote-workspaces--settings)
- [Architecture & Development](#architecture--development)
- [Versioning & Release](#versioning--release)

---

## Feature Details

> *All screenshots below are rendered directly from the real plugin UI (`panel.html`) using simulated project data (`acme-cloud`).*

### 1. Triage Governance & Built-in Orca Agent Launcher

- **Unified Inbox & Live Badge**: Aggregates pending Wiki proposals, unharvested sessions, closeout queues, open/contested conflicts, reminders, and hook jobs into one triage workbench and Orca status bar badge.
- **Inline Diff & Candidate Routing**: Review pending Wiki changes with an inline red/green diff viewer before applying, or publish/route harvested candidates via `kb candidates publish` and `kb candidates route`.
- **Conflict Arbitration & Agent Launcher**: Compare conflicting entries side by side and launch Orca agents (**Claude Code**, **Codex CLI**, etc.) directly into a Chat or Terminal tab — complete with lazy-loaded model & reasoning effort selection, persistent per-agent preferences, and structured governance prompts.

![Triage Governance and Orca Agent Launcher](images/en/01-triage-agent.png)

### 2. Tiered & Fuzzy Memory Knowledge Base

- **Wiki + Episodic Unified View**: Browse, create, edit, and stage-propose `constraint`, `reference`, and `episodic` records with full **Merged** and **Knowledge Gate (`context`)** search modes.
- **4-Tier & Dynamic Topic Filtering**: Filter memories across `hot`, `warm`, `fuzzy`, and `deep` tiers and dynamic topic pills, with automatic capability gating when connected to older `evolve` CLIs.
- **Fuzzy Cluster Drill-Down & Lineage**: Inspect `[FUZZY · N]` consolidated clusters, browse folded/promoted member memories (`withinFuzzyId`), record adoption feedback, and trace lineage relations (`consolidates`, `promotes_to`, `supersedes`, `tier_promotions`).

![Tiered and Fuzzy Memory Knowledge Base](images/en/02-knowledge-base.png)

### 3. Telemetry, Health Alerts & Fuzzy Consolidation

- **Visual Health Telemetry**: Track Wiki & episodic freshness, query hit rate, top/zero-hit queries, and the **4-tier episodic distribution bar** at a glance.
- **Signal-Driven Governance Alerts**: Surface actionable alerts from real backend signals such as `promotion_candidates`, structural imbalance, and remote retrieval zero-hit anomalies.
- **Fuzzy Consolidation & Lint Remediation**: Run `Dry-Run` or live fuzzy memory consolidation (with mode selection and `force-fold` toggle), inspect P0/P1/P2 lint findings, filter active vs. resolved conflict history, and export bundles (`markdown`, `json`, `notion`).

![Telemetry Health and Fuzzy Consolidation](images/en/03-telemetry-health.png)

### 4. Multi-Tier Sessions, Workspace Terminals & Artifact Reader

- **Complete Session Traceability**: Inspect **Workflow Sessions** (step timeline, wave execution progress, cross-worktree tracking, Run evidence, knowledge reads, and sealed artifacts), active **Orca Workspace Terminals** (with one-click **Focus Terminal**), **Managed Agents**, and **Host Sessions** (Claude, Codex, AGY).
- **Sessions → Terminals** shows status, activity time and new replies. Select a session to read it in the full panel. Select its title again to return to the list. The generic view shows up to 5 AI replies from Orca’s last 20 entries. Some CLIs provide only status or the latest preview. Use **Focus** to open the terminal.
- **Project tools**. In **Sessions → Terminals**, hover over a tool for details and connection status. Switch it on to install in this project or off to uninstall. Click the update icon when available. Restart the affected CLI in the project root after changes. Subagents start collapsed. Click the count below a main session to expand its group.
- **Connection indicators**. Green means connected, yellow means checking, waiting or update available, red means error and gray means disabled. AGY uses recent hook events. Switch between the main session and its children above the messages.
- **Pi terminals**. Turn on Pi, start it at the trusted project root or run `/reload`, then check `/evolve-bridge`. Read up to 8 recent messages from the current branch and send to the main session. Submitted means the extension passed the message to Pi. Compatible `pi-subagents` tasks show status and returned text. Reply directly to a single running background task when it supports steering. Other children are read-only. Uninstalling removes only `.pi/extensions/evolve-studio-bridge.js`. The local cache is in `~/.evolve/orca-pi-bridge/`.
- **Local OMP subagents**. Turn on OMP and restart without `--no-extensions`. Enable `evolve-studio-bridge` in `/extensions` and check `/evolve-bridge`. Select a main session or subagent to read the last 8 text previews and reply. Resume parked sessions in Agent Hub first. Previews and receipts stay under `~/.evolve/orca-omp-bridge/`. Uninstalling removes only `.omp/extensions/evolve-studio-bridge.js` from the project.
- **Read-only AGY monitoring**. Install Node.js, turn on AGY and check `/hooks` after restarting. Use one local workspace. CLI 1.5.22 and later support switching between the main conversation and subagents while reading. Hook events cache up to 8 recent text messages per conversation in `~/.evolve/orca-agy/`, excluding thinking and tool output. While disconnected, the panel temporarily keeps replies it has seen. Reply in the terminal. After uninstalling, you can remove existing cache files manually.
- **Show thinking**. Update the project extension under **Sessions → Terminals** and restart OMP. Adjacent visible thinking blocks from OMP share one gray **Thinking** row. Expand it to read the Markdown. In an open session, **Show thinking** and **Original / Translation** appear to the right of the timestamp.
- **Original / Translation**. Each session and subagent starts in Original mode. Translation replaces text in place and follows the plugin interface language, which follows Orca when set to **Auto**. Missing or failed translations leave the original text readable. Collapse the session or switch to Original to stop.
- **What gets translated**. The plugin sends batches of AI prose and visible thinking in the open conversation to the model in **Settings → Extraction Model**, **including collapsed thinking**. Turn off Show thinking first to exclude it. User messages, drafts, images, tool output and code blocks are excluded. Matching sentences and standalone words are cached only in memory for up to 10 minutes, with a limit of 512 entries isolated by workspace, session, language and model settings.
- **Wide Editor Reader & Read-Only Translation**: Open Markdown artifacts and KB entries in Orca's main editor tab (`.evolve-md` custom editor) or inline sidebar modal, with raw toggle, one-click copy, and **read-only LLM multi-language translation** (displays translated view without ever modifying source files).

![Sessions, Workspace Terminals and Artifact Preview](images/en/04-sessions-artifacts.png)

### 5. Interactive CodeGraph & Cross-Source Quick Search (`Cmd/Ctrl+K`)

- **Inline SVG Symbol Call Graph**: Explore indexed files, hub symbols, and an interactive **3-column SVG call graph** (`Callers | Selected Symbol | Callees`, 1–3 hops) with breadcrumb navigation and direct **Open in Editor** (`editor.open`) support.
- **Unified Command Bar (`Cmd/Ctrl+K`)**: Search Knowledge Base entries, CodeGraph symbols (`file:line`), and quick Skill governance shortcuts in parallel from anywhere in the workbench.

![CodeGraph Call Graph and Cross-Source Quick Search](images/en/05-codegraph-cmdk.png)

### 6. Doctor, CLI Feature Matrix & Skill Safe Update

- **Collapsible Environment & Write-Only Model Config**: Inspect storage readiness, hooks, and LLM settings in persisted collapsible cards. API keys are written directly to config files with `0o600` permissions and are never echoed back or passed via CLI arguments.
- **Dynamic CLI Feature Matrix**: Automatically probes `/api/v1/health` capabilities and CLI SemVer to display enabled vs. upgrade-required features and cleanly hide unsupported controls.
- **Skill Governance & Safe Update**: Audit installed skills (`up_to_date` / `outdated` / `locally_modified`), multi-host symlink health, contract validation (`skill-validate`), inline learnings, and conflict-aware **Safe Update / Force Overwrite / Agent Merge**.

![Doctor, CLI Feature Matrix and Skill Safe Update](images/en/06-doctor-skills.png)

### Additional Workbench Highlights

- **Background Task Drawer (`Tasks`)**: Long-running actions (`harvest-pending`, `harvest-session`, `kb-consolidate`, etc.) execute asynchronously with live log streaming, cancellation, external worker lock merging, and idle-timeout reset on progress.
- **Workspace Auto-Follow**: Automatically follows the focused Orca workspace, displaying deduplicated `project` / `worktree` / `branch` metadata and remote host transport badges.
- **Orca Theme & Multi-Surface Native**: Styled exclusively with Orca's `--orca-*` CSS variables and inline SVGs; compatible with Orca Desktop, `orca serve` web clients, and narrow viewports.

---

## Remote Workspaces & Settings

### Remote Workspace Transport

When focusing a **Paired Orca Server**, **SSH**, or **WSL** workspace, Evolve Studio automatically detects and connects to the remote host (requires Node.js and `evolve` CLI installed on the remote host).

The default `auto` mode negotiates across three tiers and persists each host's winning transport and workspace index:

1. **SSH Tunnel (`SSH`)**: If passwordless SSH is available via `~/.ssh/config` or `remoteSshTargets`, launches remote `evolve kb ui` silently over an SSH loopback tunnel without creating a terminal tab.
2. **LAN / Tailscale Direct Relay (`LAN`)**: Zero-SSH fallback via Orca's encrypted terminal channel; automatically upgrades to a 256-bit token-authenticated direct HTTP + SSE relay when the remote private/Tailscale IP is reachable.
3. **Terminal Frame Relay (`Terminal`)**: Firewall-safe fallback routing chunked Base64 RPC frames over Orca's E2EE terminal channel.

- **Per-Host Keep-Alive Pool**: Local and remote backends stay warm independently (up to 4 hosts, 12-minute idle auto-reap with automatic tab cleanup), making local ↔ remote workspace switching near-instant.
- **Persistent Memory**: Resolved `workspaceId -> remote path` mappings and preferred per-host transports are saved in `orca.storage`; clicking **Reconnect** clears cached hints and re-probes cleanly.

### Plugin Settings (`Settings -> Plugins -> Evolve Studio`)

| Setting Key | Type | Default | Description |
| --- | --- | --- | --- |
| `evolveBin` | `string` | `""` | Optional override for launching local Evolve (defaults to `evolve` on `PATH`; e.g. `node /path/to/self-evolving-workflow/dist/workflow-cli.js`). |
| `autoFollowWorkspace` | `boolean` | `true` | Automatically switch the active Evolve workspace when focus changes in Orca. |
| `language` | `enum` | `"auto"` | Display language: `auto` (follow `window.orca.locale`), `zh-CN`, or `en`. |
| `readerMode` | `enum` | `"editor"` | Markdown preview mode: `editor` (Orca wide editor tab) or `modal` (sidebar modal). |
| `remoteTransport` | `enum` | `"auto"` | Remote workspace transport: `auto` (SSH → LAN Relay → Terminal), `ssh` only, or `terminal` bridge only. |
| `remoteSshTargets` | `string` | `""` | Optional host-to-SSH target mapping, one per line (`my-server=user@10.0.0.2`) or JSON; matches `~/.ssh/config` and paired endpoints automatically when empty. |
| `remoteEvolveBin` | `string` | `""` | Optional Evolve CLI path/command on remote hosts (defaults to `evolve` on remote `PATH`). |

### Contributed Capabilities

- **Sidebar Panel**: `Evolve Studio`
- **Custom Editor**: `Evolve Reader` (`.evolve-md` wide Markdown reader)
- **Status Bar Item**: `triage-badge` (shows live pending count & tone; click to refresh and focus Triage)
- **Commands**:
  - `evolve.refreshStatus` — *Evolve: Refresh Status & Focus Triage*
  - `evolve.quickSearch` — *Evolve: Quick Search (Cmd/Ctrl+K)*
- **MCP Server**: Disabled by default (not auto-injected); if you need MCP Apps integration, manually add `evolve kb mcp` under `Settings -> MCP servers`.

---

## Architecture & Development

### Architecture

- **Zero Upstream Vendoring & Zero Dependencies**: Bundles only the thin Orca plugin shell (`orca-plugin.json`, `src/protocol.ts`, `src/worker.ts`, `src/remote-transport.ts`, `src/panel/**`, `panel.html`, `reader.html`). No `self-evolving-workflow` source code, no native binaries (`@colbymchenry/codegraph`, `@node-rs/jieba`), and no `npm install` step required.
- **Trusted Worker Proxy (`src/worker.ts` & `src/remote-transport.ts`)**:
  - Launches your installed local or remote `evolve` CLI with a random 48-char hex `EVOLVE_PANEL_TOKEN` passed via environment variable or stdin (never written to disk or CLI args).
  - Proxies allowlisted `/api/v1/*` requests and SSE events (`agent`, `mutation`) over Orca's `plugin.request` / `panels.post` bridge with stat-fingerprint GET caching, in-flight deduplication, and domain-scoped cache invalidation.
  - Exposes allowlisted sync/async CLI actions (`panel.runAction`, `panel.startAction`), Orca Agent & Terminal RPCs, and read-only LLM translation.
- **Isolated-Frame Self-Contained UI (`src/panel/` → `panel.html` & `reader.html`)**: Authored as modular CSS/JS files and compiled via zero-dependency `node scripts/build-panel.mjs` into single inline HTML files compatible with Orca's network-isolated `ui: "html"` sandbox (no external `<script>`/`<link>`, no direct `fetch()` or `EventSource`).

### Repository Layout

```text
├── orca-plugin.json                # Orca Manifest v2 declaration
├── panel.html                      # Compiled self-contained panel (generated from src/panel/)
├── reader.html                     # Compiled wide Markdown custom editor
├── src/
│   ├── protocol.ts                 # Panel <-> Worker RPC & event contract
│   ├── worker.ts                   # Trusted worker proxy, backend pool, CLI runner & cache layer
│   ├── remote-transport.ts         # SSH tunnel, WSL & zero-SSH Orca terminal bridge transports
│   ├── worker.test.ts              # Worker & VM-based panel regression test suite
│   ├── remote-transport.test.ts    # Remote transport & terminal bridge test suite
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
└── docs/
    ├── guide.md / guide.en.md      # Full bilingual user & developer guides
    └── images/                     # Bilingual showcase screenshots (en/ & zh-CN/)
```

### Local Workflow

```sh
git config core.hooksPath .githooks     # auto-rebuild & stage panel.html / reader.html on commit
node scripts/build-panel.mjs            # assemble panel.html & reader.html from src/panel/ sources
node scripts/build-panel.mjs --check    # verify outputs are in sync with sources
node scripts/release.mjs --check        # verify manifest, panel, changelog & git symlinks
orca plugin validate .
orca plugin check .
orca plugin test .
```

To sync and hot-reload into a clean local Orca dev runtime folder on Windows (avoid loading the Git checkout itself into `devPluginPaths`, as `.evolve/*.db-wal` writes trigger repeated dev reloads):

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
node scripts/release.mjs --check --tag v0.6.0
orca plugin validate .
orca plugin release-entry .
orca plugin test .
git commit -am "chore(release): v0.6.0"
git tag v0.6.0
git push origin main v0.6.0
```

Pushing a `v*.*.*` tag triggers [`.github/workflows/release.yml`](../.github/workflows/release.yml), which validates the tag against `orca-plugin.json`, checks `panel.html` and `CHANGELOG.md`, and publishes a GitHub Release automatically.
