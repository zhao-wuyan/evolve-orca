---
title: Evolve Studio 面板 UI 设计系统与护栏
mode: constraint
status: active
scope:
  - project
categories:
  - ui
  - coding
keywords:
  - 按钮层级
  - btn.primary
  - data-tip
  - tooltip
  - 响应式
  - 侧边栏
  - statusBar
  - popover
  - controls
  - 折叠
  - 拖拽排序
  - scrollbar-gutter
sources:
  - evolve-orca@e287086:src/panel/core/controls.js
  - evolve-orca@e287086:src/panel/core/mermaid.js
  - evolve-orca@d708320:src/panel/tabs/kb.js,evolve-orca@d708320:src/panel/core/navigation.js,evolve-orca@d708320:src/panel/core/state.js
  - evolve-orca@37e3df8:src/panel/core/navigation.js,evolve-orca@37e3df8:src/panel/styles/widgets.css
  - receipt:evolve-orca:conv-agy-07491277-a214-4a4d-9f0b-73d5d69830f0-3cfcc5e65d25#agy:07491277-a214-4a4d-9f0b-73d5d69830f0:133
  - receipt:evolve-orca:conv-agy-07491277-a214-4a4d-9f0b-73d5d69830f0-3cfcc5e65d25#agy:07491277-a214-4a4d-9f0b-73d5d69830f0:137
  - receipt:evolve-orca:conv-agy-07491277-a214-4a4d-9f0b-73d5d69830f0-3cfcc5e65d25#agy:07491277-a214-4a4d-9f0b-73d5d69830f0:161
type: other
promoted_from:
  - ac30a016549628b0392baf97b660592eedf6f7d0841a30bd8df3fb1e3c78ba87
  - eb60e89b663db58ec3655fa3640412b0541f8a8fd4170fad135a44130a0cc8df
---

2026-12-10 补记（证据：closeout fbb99ef44300 / session 03258b5d；层级护栏测试与 src/panel/core/controls.js 在 evolve-orca@e287086 在案）。

## 按钮五级层级（用户明确选定，护栏测试强制）
1. L1 白底（`.btn.primary`）严格限定为表单/弹框内终态提交按钮（保存、确认、启动 Agent、重新连接）；浏览页全页禁止白底。
2. L2 深灰底（`.btn`）为本机直接执行命令。
3. L2-AI（`.btn.ai` + `✦` 轻标识）为所有拉起 Agent 配置弹框的入口。
4. L3 透明无框（`.btn.ghost`）为辅助/导航/试跑/查看。
5. 语义色 `.ok`（绿边）/ `.danger`（红边）用于正向生效与破坏性操作。
多行列表逐项操作（如「应用变更」）禁白底，改用 `.ok` 绿边。
改造流程：先改共享 CSS 与共享组件（agent-launch），再逐 Tab 消除残留旧 class，最后全量审计 `.btn.primary` 仅在提交态出现。
护栏（worker 测试随每次 UI 变更自动运行）：断言浏览页不出 `.btn.primary`；`renderSkillActionButton`/`renderSkillActionMenu` 产物必含 `.btn.ai` 与 `✦`。

## 侧边栏头部身份（禁双 main）
- worktree name 与 branch 撞车时头部不允许出现双 main；展示优先级：项目名（project）替代 worktree name；name === branch 只显示一次；纯目录（folder）隐藏分支胶囊。
- Orca `workspace.list` 原生返回 `project`/`projectId`/`kind`，worker 优先用零额外请求的项目名；`resolveFocusedWorkspace` 缺 project 时依次回退 `project.list` → `projectId` → path 目录名。
- panel 渲染层按 name===branch / name≠project 智能去重；分支胶囊 `max-width:min(120px,44%)` + 省略号防挤压，悬停 floating-tooltip 展示完整项目/工作区/分支/路径/版本。

## Tooltip 与文案纪律
- 全部提示用自定义 `data-tip` + 全局浮动 tooltip；原生 `title=` 全插件零容忍——worker 回归测试扫描构建产物 HTML，交互元素出现 `title="..."` 即失败。
- 按钮文案超 4–5 个中文字即缩减至与同行按钮字数对齐，详细说明移入 `data-tip`；执行态文案同步精简（如「体检中…」）；改后检查测试无旧文案断言残留。

## 有状态命令双层保护
新增有状态动作（如 skill-update 冲突解决）：(1) 执行前查当前状态（`skillStatus` 的 `locally_modified`）探测潜在冲突，弹确认框给选项（安全更新 / Agent 合并 / 强制覆盖 / 取消）；(2) 执行后验证结果落盘。

## 响应式与控件统一
- 侧边栏渐变断点分级可见性：宽（>460px）全信息；中（≤460px）隐藏次级元素（普通状态徽标）；窄（≤380px）隐藏最不重要徽标但保留可操作状态指示。
- 操作按钮与折叠开关分离到不同 DOM 区域，标题永不挤成竖排文字。
- 多按钮卡片：≥3 个可见控件才触发较宽换行断点（max-width:600px），2 按钮卡留给 460px；用 `data-many-controls` 属性而非追加 class 后缀保持向后兼容。统计可见按钮数须排除 `role="menuitem"` 隐藏下拉项，否则单触发按钮卡被误判为多按钮卡、提前换行。
- 窄宽弹框头部两行布局：第一行标题/meta 左置（文本截断）+ `Esc` 关闭固定右上（position:sticky 或 flex-shrink:0）；第二行放工具/操作按钮。
- 表单控件统一：先盘点全部原生实例（实测 28 select、9 checkbox、13 title=），选定最精致的现有自定义组件（如 `.model-picker` 浮动下拉）为基准，写单一自动增强脚本（src/panel/core/controls.js）批量转换，禁止逐个手改。

## 平台限制（用户已接受现状）
Orca Host API 1.10 不支持插件贡献的状态栏项打开 popover：`contributes.statusBarItems` click 只能触发 command；`statusBar.update` 仅支持 text/icon/tone/tooltip/visible（上游跟踪 orca#48088、orca#42749）。不再寻求原生 popover 变通。

## 知识库筛选栏与主题选择器纪律

- 「层级 + 主题」合并为单行次级子筛选栏 `.kb-subbar`（行距 12px→7px）；层级用 `.tier-pills` 轻量分段、无边框，仅 hover/active 显底色，不与顶部「全部/约束/参考/记忆」描边胶囊撞衫。
- 主题墙收口为单个 Combobox Popover（`#kb-topic-trigger`）：本地即时搜索全部主题（不硬截前 12 条）、键盘上下选择、Esc/点击外部关闭、按条目数降序、只显示非零层级分布；选中截断展示 + 一键清除 ×，hover 显示完整 topic；窄屏自动左对齐防裁切。
- **下拉态保护**：弹层打开期间后台 SSE/prefetch 刷新不得将其关闭（state.js/api.js/main.js 三处协同护住 open 态）。
- 展示层用 `formatTopicLabel()` 自动清洗 slug 中嵌入的 36 位 UUID；查询与 API 传参仍严格使用原始 topic。

## 可折叠与可排序模块引擎（用户偏好，2026-12-11）

- 多模块页（待处理 / 健康度 / 代码图）统一用共享模块引擎：拖拽把手 + 上/下移按钮 + 折叠箭头；拖拽只从标题栏触发，避免选中文本或表单输入时误拖。
- 折叠状态与模块顺序按 session/workspace 持久化到 `orca.storage`，旧 key 平滑迁移；首次加载用启发式默认（进行中展开、已完成且条目多则折叠）。
- 折叠就地切换 DOM 可见性，禁止整页 `renderBody()` / `innerHTML` 重建；长列表详情用原生 `<details>` 默认折叠 + 计数摘要，按 ID 去重后显示 `xN`。
- 可滚动容器加 `scrollbar-gutter: stable`，flex 列子项加 `flex-shrink: 0`，避免滚动条出现/消失导致横向跳动。
- 长列表同时提供顶部和底部分页控件，避免用户滚回顶部翻页。

## 相关条目
- [[entry-20b81f3571]] — 手册 §四 UI 模式与移动端适配
- [[markdown-reader]] — Markdown 阅读弹层与编辑器
