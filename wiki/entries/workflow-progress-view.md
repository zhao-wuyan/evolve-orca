---
title: 工作流执行进度视图纪律
mode: reference
status: active
scope:
  - project
categories:
  - coding
  - ui
keywords:
  - progress
  - worktree
  - compactDynamicLabels
  - readRunFile
  - SSE
  - 归因
sources:
  - evolve-orca@e287086:src/panel/tabs/sessions.js
  - evolve-orca@e287086:src/worker.ts
type: other
promoted_from:
  - ca022cda44cd9f1c8381434cc0535dd931df0354f565490dfb9b3d89f57ea62c
---

2026-12-10 补记（证据：closeout f211e24d673f / session 6947c9f8；compactDynamicLabels、readRunFile 在 evolve-orca@e287086 在案）。

## 改动归因三重防误配
跨多 git worktree 把文件改动归因到具体任务/波次时：(1) worktree 隔离——文件改动只与任务声明的 `target_worktree` 匹配；(2) 依赖门控——`depends_on` 前驱未完成不得标记任务「改动中」；(3) 共享文件去重——同 worktree 内已完成任务已改动（未提交）的文件，不再归因给同样 targets 该文件的下游任务。回归测试用真实布局：不同 worktree、不同波次的任务引用重叠文件路径，断言只有正确任务被记为 active、被依赖阻塞的任务保持 pending。

## 标签与路径紧凑展示
- `compactDynamicLabels(labels, maxUnits)`：检测标签集合多数共享前缀/后缀，只截中段并以 … 显示，tooltip 保全文；适用工件 chips、任务标签等超宽列表。
- 深层包层级文件路径（如 Java com.a.b.c.d.File.java）：只显示文件名 + 命中/总数头部；可见行数封顶 4–5 行加「+ N more」溢出行；仅当文件名重复时才自动追加最短可区分父目录。

## 状态持久与静默刷新
- 每工作区记忆缓存：不只存列表数据，还存交互状态（展开的会话 ID、选中 step、工件折叠态、执行进度）；切工作区恢复。
- 可折叠区块按会话/工作区持久化用户开关状态；默认展开/折叠按情境启发式（活跃 run → 展开；已完成且条目多 → 折叠）。
- 后台静默刷新：返回数据与当前渲染态比对（忽略 scannedAt 等易变时间戳），数据未变跳过 renderBody() 与按钮状态变更——轮询/SSE 驱动的重渲染不得让未变数据仍闪动。
- innerHTML 替换重挂载 CSS 动画元素时，入场动画置于显式切换 class 后（`.row-expand` → `.row-expanding`），背景刷新（SSE 推送、静默轮询）不重放 opacity/transform 动画造成可见闪烁。

## 未封存工件读取边界
`/api/v1/sessions/artifact` 只认密封 `art-*` 工件与 `report.md`；未封存 run 相对路径（`evidence/summaries/TASK-*.md`、`outputs/tasks/*.json`）返回 Artifact not found → 必须用独立 `panel.readRunFile` RPC 回退，严格防路径遍历 + 512 KiB 大小限制。

## 相关条目
- [[entry-20b81f3571]] — 手册 §四 UI 模式
- [[studio-ui-design-system]] — data-tip tooltip 纪律（70274ed1 已并入该条目）
