---
title: Evolve 知识账本运维（晋升消除、冲突裁决与提醒收敛）
mode: reference
status: active
scope:
  - project
categories:
  - coding
  - debug
keywords:
  - promotion_candidates
  - promoted_from
  - promotes_to
  - 健康整理
  - harvest
  - reminders
  - analytics
  - 冲突裁决
  - 20+
sources:
  - evolve-orca@37e3df8:src/panel/tabs/telemetry.js,evolve-orca@37e3df8:src/worker.test.ts
  - receipt:evolve-orca:conv-agy-7ef48f57-762f-4b9c-8866-db7f7e6add08-0e269c9ca1f9#agy:7ef48f57-762f-4b9c-8866-db7f7e6add08:0
  - receipt:evolve-orca:conv-agy-7ef48f57-762f-4b9c-8866-db7f7e6add08-0e269c9ca1f9#agy:7ef48f57-762f-4b9c-8866-db7f7e6add08:46
---

2026-12-11 建立（证据：closeout 7ac0c662 / session 7ef48f57；基线 evolve-orca@37e3df8）。本条目只讲知识账本的操作性事实；插件开发与平台约束见 entry-20b81f3571 与 entry-22936d9616。

## 一、promotion_candidates 卡片为何清不掉

- 消除条件是记忆上挂 `promotes_to` 血缘边；analytics 只认由 `promoted_from` 派生的边，不是“正文里写过”就算。
- `kb propose` / `kb apply` 的**新建与合并更新**都必须声明 `promoted_from: [memory:<id>, ...]`；`wiki-change.js` 仅在 `promoted_from` 非空时写 `promotes_to` 边。
- 更新既有条目时先合并原 `promoted_from` 数组，避免覆盖丢血缘；噪音元记忆用 `kb update <id> --status superseded` 或删除处理，不要硬塞进 Wiki。
- 面板「健康整理」中英文 Prompt 已带该强提醒（telemetry.js，79/79 单测）；`ew-knowledge-curate` 的 `curation-playbook.md` 仍只写“新建时”，属已知 Skill 文档缺口。

## 二、默认截断 20 条

- `kb analytics` 默认 `topLimit=20`（最大 `--limit 100`）。诊断时必须显式带 `--limit 100`，否则清完前 20 条才会浮现后续候选，形成“清不完”的假象。
- 面板在 `promotion_candidates` 达到 20 条时显示 `20+`，有上游 `promotion_candidates_total` 时优先显示精确值。

## 三、诊断时不要逐条 kb get

- `kb get` 会累计 `read_count`，而晋升候选的入选条件含 `read_count >= 2`；逐条读取会把噪音记忆推进候选列表，形成“越查越进榜”的回环。
- 批量诊断用 `kb analytics --format compact` 一次拿元数据，只在确认合并时读正文。

## 四、提醒与收割

- `evolve kb harvest conversation` 是全量重扫，只产暂存候选、不写 Wiki；对大部分内容已入库、仅剩少量增量的会话，优先 `kb reminders ack` + 单条 `kb add`，避免重复候选与冲突。
- 待处理页目前按条目平铺而非按 session 归并（同一会话可占多条）；按 session 归并展示是待实现的 UX 缺口（triage.js 的 `buildRemindersPrompt` 与列表呈现）。
- ack 不会丢失会话信号；signals 仍留在 `.evolve/history-signals.db`。

## 五、冲突账本裁决

- 当前版本（0.12.0-cli.3）`upsertConflictInDb` 对已 dismissed/resolved 的记录保持原状态，重跑 lint 不会把裁决改回 open；“重跑 lint 会写回”的旧结论已过时。
- 海量 `overlap` 多为 topic 级相似度误报（harvest 阈值宽松），不等于矛盾；需要逐条看的是 `conflict` 关系。
- episodic 的 `subset_duplicate`（相似度 0.5–0.7）多为不同会话的总结，按误报处理；`exact_duplicate` 才用 `kb update <id> --status superseded --superseded-by <canonical>` 做非破坏合并。

## 相关条目

- [[entry-20b81f3571]] — 插件开发联调与协议手册（§二 Triage 与提炼）
- [[entry-22936d9616]] — 插件架构与平台硬约束
- [[workspace-scratch-guardrail]] — 工作区临时文件约束
