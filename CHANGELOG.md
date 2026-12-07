# Changelog

All notable changes to **Evolve Studio for Orca** are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html) paired with immutable `vX.Y.Z` Git tags for Orca plugin installs and updates.

## [Unreleased]

## [0.1.0] - 2026-12-07

### Added
- Orca-native sidebar workbench (`Evolve Studio`) proxying the local `evolve` CLI (`evolve kb ui --port 0 --format json`) with automatic workspace following, status bar triage badge, and `editor.open` integration.
- Six modular workbench views compiled into self-contained `panel.html`: **Triage (待处理)**, **Knowledge Base (知识库)**, **Telemetry & Health (健康度)**, **Sessions (会话)**, **CodeGraph (代码图)**, and **Doctor & Config (配置)**.
- Bilingual UI support (`auto` / `zh-CN` / `en`) following Orca locale with manual setting override.
- Background task activity drawer (`任务`) with live log streaming, external worker lock detection, cancellation, per-session serial closeout harvest, idle-timeout reset on CLI progress, and batch-compare toggle.
- Upstream contract drift checker (`scripts/check-upstream-sync.mjs`) and modular panel builder (`scripts/build-panel.mjs`).
- Release validation helper (`scripts/release.mjs`) and automated tag-based GitHub Release workflow.

### Changed
- Optimize panel loading, workspace switching, and backend round-trips via concurrent GET deduplication/domain-scoped cache invalidation, idle tab prefetching, persisted workspace snapshots, and direct Windows Node shim launching.

### Fixed
- Format watched background harvest task completion notices into human-readable bilingual summaries instead of leaking raw CLI JSON or internal log lines into the notice banner.
