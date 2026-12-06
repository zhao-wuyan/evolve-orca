---
name: orca-upstream-sync
description: "Audit upstream self-evolving-workflow updates and sync evolve-orca API, CLI, and i18n contracts."
disable-model-invocation: true
session-mode: none
version: 0.1.0
---

# Orca Upstream Sync

Run this Skill via `/orca-upstream-sync` after `self-evolving-workflow` updates, refactors panel routes/schemas, or adds CLI capabilities. This is a `static` standalone workflow that pairs a deterministic drift scanner (`scripts/check-upstream-sync.mjs`) with explicit boundary triage before modifying plugin code.

## Core Invariants

- **Deterministic scan first**: Run `scripts/check-upstream-sync.mjs` before manually reading upstream files so route, enum, CLI, and commit diffs are grounded in mechanical evidence.
- **Boundary preservation**: Apply [the boundary matrix](references/boundary-matrix.md) strictly — keep OpenViking fork-only capabilities excluded from `evolve-orca` main and avoid duplicating Orca-native host features.
- **Modular source discipline**: Edit UI modules under `src/panel/` and compile `panel.html` via `node scripts/build-panel.mjs`; keep all user-visible labels and enum pills bilingual (`zh-CN` / `en`) in `src/panel/core/i18n.js`.
- **Safe reload guard**: Inspect `.evolve/closeout-worker.lock` and active tasks before reloading Orca so running background harvest jobs are never interrupted.

## Workflow

### 1. Run Deterministic Drift Scan

Execute the mechanical contract scanner against the target upstream checkout (auto-detects sibling checkout or accepts `--upstream <dir>`):

```text
node scripts/check-upstream-sync.mjs [--upstream <path>]
node scripts/check-upstream-sync.mjs [--upstream <path>] --json
```

Inspect every reported item: commits since `scripts/upstream-baseline.json`, `brokenPluginRoutes`, `missingCliProbes`, `unintegratedUpstreamRoutes`, `missingEnums`, and `dirtyWatchedFiles`. When commits touch `src/panel/` or `src/closeout.ts` without changing route names, run `git -C <upstream> diff <baseline>..HEAD -- <file>` to inspect request/response field and status-enum changes.

*Done when*: Every upstream commit, route diff, enum diff, and CLI diff since the baseline SHA is enumerated with file:line evidence.

### 2. Classify Drift via Boundary Matrix

Classify each finding into one of three buckets using [the boundary matrix](references/boundary-matrix.md):

| Bucket | Criteria | Action |
| --- | --- | --- |
| **Must Fix (Breaking)** | Removed/renamed `/api/v1/*` route, changed payload/response field, new required header/revision, or changed CLI flag | Update `src/worker.ts`, `src/protocol.ts`, and `src/panel/` immediately |
| **Evaluate & Adopt (Parity/Value)** | New upstream panel route, CLI action, or diagnostic field that adds real workbench value and fits Orca boundaries | Propose scoped integration with caching and bilingual i18n |
| **Skip & Record (Boundary)** | OpenViking fork-only endpoints or Orca-native host capabilities (workspace switching, theme switching, agent/worktree launching, code editing) | Add to `excludedRoutes` / `excludedRoutePrefixes` in `scripts/upstream-baseline.json` with rationale |

*Done when*: Every finding from Step 1 is assigned a bucket and an explicit file-level action.

### 3. Confirm Adaptation Plan

Present a concise sync summary to the user before editing code:
- Upstream commit range and version delta.
- Breaking fixes required (`Must Fix`), optional new features (`Evaluate & Adopt`), and boundary skips (`Skip & Record`).
- Exact plugin files to modify (`src/worker.ts`, `src/protocol.ts`, `src/panel/**`, `src/worker.test.ts`, `scripts/upstream-baseline.json`).

If the scan reports `SYNCED` with zero behavioral drift, report clean status and stop without unnecessary edits.

*Done when*: The user approves the proposed scope, or `SYNCED` status terminates the run cleanly.

### 4. Implement, Rebuild & Verify

Apply the approved changes across `src/worker.ts`, `src/protocol.ts`, `src/panel/` (including `src/panel/core/i18n.js` for any new enums/labels and caching rules for expensive CLI queries), and regression tests in `src/worker.test.ts`. Then run the full verification chain:

```text
node scripts/build-panel.mjs
orca plugin validate .
orca plugin check .
orca plugin test .
```

*Done when*: `panel.html` matches `src/panel/` (`build-panel.mjs --check` passes), and `orca plugin validate`, `check`, and `test` all pass with zero failures.

### 5. Advance Baseline & Safe Reload

1. Update `scripts/upstream-baseline.json` (`node scripts/check-upstream-sync.mjs [--upstream <path>] --update-baseline`) and record any new intentional exclusions in `excludedRoutes`.
2. Re-run `node scripts/check-upstream-sync.mjs [--upstream <path>] --strict` to confirm `SYNCED`.
3. Check `.evolve/closeout-worker.lock` before reloading Orca:
   - If a live background harvest worker holds the lock, skip reload and report the one-line reload command (`.\scripts\sync-dev-runtime.ps1 -Reload`) for the user to run after completion.
   - If idle and the user wants immediate activation, run `.\scripts\sync-dev-runtime.ps1 -Reload`.
4. Record durable contract decisions or non-obvious upstream changes via `evolve kb add "..." --kind episodic --type decision --scene upstream-sync --evidence <upstream-sha>`.

*Done when*: Baseline SHA is updated, `--strict` check passes `SYNCED`, reload safety is respected, and durable contract changes are recorded.
