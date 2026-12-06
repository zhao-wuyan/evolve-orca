# Upstream Sync Boundary Matrix & Contract Checklist

Use this reference during Step 2 and Step 4 of `/orca-upstream-sync` to decide which upstream `self-evolving-workflow` changes belong in `evolve-orca` and which stay excluded.

## 1. Three-Way Boundary Rules

### Must Fix (Always Sync)
- Any `/api/v1/*` route called in `src/panel/` or `src/worker.ts` that was renamed, moved, or changed HTTP method/query/body shape.
- Any response field or enum read by the UI (e.g., `conflict_id`, `CandidateRouteState`, `ReminderKind`, `candidate_kind`, `s.artifacts`, `orchestration_revision`, `runRevision`, `last_error`).
- Any `evolve` CLI subcommand or flag constructed in `src/worker.ts` (`buildCliActionArgs`) or expected JSON output shape (`slimSkillValidateOutput`, `kb doctor --llm`).
- Any SQLite / backend compatibility issue surfaced through `evolve kb ui`.

### Evaluate & Adopt (High-Value Parity)
- New read-only observability views (diagnostics, lineage graphs, step/run evidence, telemetry metrics).
- Governed knowledge actions (`kb propose`/`apply`, candidate routing/publishing, conflict resolution, reminder ack, hook toggle, skill governance, LLM config/probe).
- Performance & reliability guardrails:
  - Cache expensive read-only CLI actions (`statSync` fingerprint + TTL + in-flight dedup) and slim large payloads (such as `skill validate --all`) inside `src/worker.ts`.
  - Keep long LLM harvest jobs on async background dispatch (`panel.startAction`, 5m worker timeout) rather than synchronous Orca RPC (`timeoutMs <= 120000`).

### Skip & Record (Intentional Exclusions)
- **OpenViking fork-only capabilities**: Any `/api/v1/openviking*`, `/api/v1/ov/*`, or fork-only OpenViking sync/publish UI stays out of `evolve-orca` main branch.
- **Orca-native host features**:
  - Workspace switcher (`GET /api/v1/workspaces`, `POST /api/v1/workspaces/select`) — Orca's sidebar and `workspace.changed` own this.
  - Theme switcher — `panel.html` inherits Orca's `--orca-*` tokens automatically.
  - Interactive agent & worktree launching (`POST /api/v1/sessions/managed`, `POST /api/v1/sessions/managed/turn`) — Orca owns terminals and worktrees; `evolve-orca` observes existing managed agents (`GET`, `interrupt`, `close`) only.
  - Standalone code/file editor — use `openFileInOrca` (`editor.open`) instead.

## 2. Adaptation Craft Checklist

Before completing Step 4, verify every adapted change against these plugin contracts:
- **Self-contained `panel.html`**: Rebuilt via `node scripts/build-panel.mjs`, zero external `<script src>` / `<link rel="stylesheet">`, zero direct `fetch()` or `EventSource`, under 10 MiB.
- **Bilingual parity**: Every new label, button, tooltip (`data-tip`), notice, and backend enum value is mapped in `src/panel/core/i18n.js` (`tr(zh, en)` and `ENUM_MAP`).
- **Security**: Never pass secrets (`apiKey`) in CLI `argv` or echo them in `TaskSnapshot` / `ModelContextSummary` / UI responses; never pass `undefined` property values into `window.orca.plugin.request`.
- **Safe reload**: Never run `sync-dev-runtime.ps1 -Reload` while `.evolve/closeout-worker.lock` holds a live PID.
