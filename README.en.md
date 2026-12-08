# Evolve Studio for Orca

<p align="center">
  <a href="README.md">简体中文</a> · <strong>English</strong> · <a href="docs/guide.en.md">Full Guide</a>
</p>

<p align="center">
  <img alt="Version" src="https://img.shields.io/badge/version-v0.6.0-38bdf8?style=flat-square" />
  <img alt="Orca Engine" src="https://img.shields.io/badge/Orca-%3E%3D1.4.276-6366f1?style=flat-square" />
  <img alt="Zero Dependencies" src="https://img.shields.io/badge/dependencies-zero-22c55e?style=flat-square" />
  <img alt="License" src="https://img.shields.io/badge/license-MIT-94a3b8?style=flat-square" />
</p>

An Orca-native sidebar workbench for [`self-evolving-workflow`](https://github.com/catlog22/self-evolving-workflow) — zero external dependencies, ready out of the box, with automatic connection for local and remote Paired Server / SSH / WSL workspaces.

![Evolve Studio Overview](docs/images/en/00-overview.png)

---

## Quick Start

**Prerequisites**: Orca `>= 1.4.276` and [`self-evolving-workflow`](https://github.com/catlog22/self-evolving-workflow) (`evolve` CLI on `PATH`, or configured via `evolveBin`) installed on your local or remote host.

```sh
# Install plugin
orca plugin install zhao-wuyan/evolve-orca

# Update to latest release
orca plugin update zhao-wuyan.evolve
```

Select any local or remote workspace in Orca and open the **Evolve Studio** sidebar panel — it connects automatically, remembers per-host transports, and keeps connections warm across host switches.

---

## Features at a Glance

> *All screenshots below are rendered directly from the real plugin UI (`panel.html`) with simulated project data.*

| Module | Highlights | Preview |
| --- | --- | --- |
| **Triage & Agent Launcher** | Unified review inbox, inline red/green diffs, candidate routing, side-by-side conflicts, and one-click Orca Agent launch (Claude / Codex) | <img src="docs/images/en/01-triage-agent.png" width="380" alt="Triage Governance and Orca Agent Launcher" /> |
| **Tiered & Fuzzy KB** | Unified Wiki + episodic search (Merged / Context Gate), `hot`/`warm`/`fuzzy`/`deep` tiers, cluster drill-down, and lineage tracking | <img src="docs/images/en/02-knowledge-base.png" width="380" alt="Tiered and Fuzzy Memory Knowledge Base" /> |
| **Telemetry & Consolidation** | Freshness & hit-rate telemetry, signal-driven alerts, fuzzy memory consolidation (dry-run / force-fold), lint checks, and multi-format export | <img src="docs/images/en/03-telemetry-health.png" width="380" alt="Telemetry Health and Fuzzy Consolidation" /> |
| **Sessions & Artifact Reader** | Workflow wave progress & cross-worktree tracking, one-click Orca terminal focus, wide Markdown reader, and read-only LLM translation | <img src="docs/images/en/04-sessions-artifacts.png" width="380" alt="Sessions, Workspace Terminals and Artifact Preview" /> |
| **CodeGraph & `Cmd/Ctrl+K`** | 3-column inline SVG call graph (1–3 hops) with direct editor jump, plus cross-source command bar for KB, symbols, and Skill actions | <img src="docs/images/en/05-codegraph-cmdk.png" width="380" alt="CodeGraph Call Graph and Cross-Source Quick Search" /> |
| **Doctor & Skill Governance** | Dynamic CLI capability matrix, write-only `0o600` API key storage, multi-host symlink checks, and conflict-aware Skill safe updates | <img src="docs/images/en/06-doctor-skills.png" width="380" alt="Doctor, CLI Feature Matrix and Skill Safe Update" /> |

Also includes **zero-config remote workspace transport** (SSH Tunnel → LAN Direct Relay → Terminal Frame Relay), an async **Background Task Drawer**, and **native bilingual (`zh-CN` / `en`) Orca theme integration**.

---

## Documentation

- [Feature Details](docs/guide.en.md#feature-details)
- [Remote Workspaces & Full Plugin Settings](docs/guide.en.md#remote-workspaces--settings)
- [Architecture & Local Development](docs/guide.en.md#architecture--development)
- [Versioning & Release Workflow](docs/guide.en.md#versioning--release) · [Changelog](CHANGELOG.md)

## License

[MIT](orca-plugin.json)
