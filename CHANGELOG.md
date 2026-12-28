# Changelog

All notable changes to **Evolve Studio for Orca** are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html) paired with immutable `vX.Y.Z` Git tags for Orca plugin installs and updates.

## [Unreleased]

## [0.8.0] - 2026-12-28

### 简体中文

#### 新增
- **Orca 拆分窗口独立跟随（真并行多面板）**：支持主窗口与拆分窗口各自独立跟随所属工作区，不影响其他全局插件且无需新增插件权限。Worker 侧为每个本地工作区维护独立活跃后端（同远端主机保持单桥接互斥串行），并通过严格路径匹配区分同仓库多 Worktree。
- **窗口智能认领与顶栏一键改绑**：拆分窗口打开 Evolve Studio 时自动认领对应窗口（含双窗排除法推导与可见性上报、窗口关闭自动回落主窗口）；顶栏显式展示 `主窗口 ▾` / `窗口 ▾` / `固定 ▾` 绑定状态，点击即可切换跟随窗口或手动固定工作区。
- **Orca 聊天会话集成与外部变更实时刷新**：在「会话 → 终端」面板展示 Orca 聊天会话，支持读取对话记录与发送消息；为后端 SSE 事件流增加断线自动重连，检测到外部 CLI 写入时自动绕过缓存刷新面板。

#### 优化
- **同工作区复用与零重载切换**：多窗口打开同一工作区时直接共用同一个后端进程、SSE 连接与 Worker `httpGetCache` 热缓存首屏直出；同工作区下自动认领或切换绑定模式仅更新顶栏徽标，不触发整页重载与闪烁。
- **多面板资源隔离**：按面板/工作区隔离宿主 `workspace.changed` 门控、Markdown 预览文件租约与清理、后台任务列表、快捷命令路由（`Cmd/Ctrl+K` / 刷新）以及富媒体资产读取权限校验。
- **限流治理与真按需加载**：新增 `panel.kbItemsBatch` 批量接口将「待处理」冲突条目 N+1 请求合并为单次面板 RPC，冲突区块折叠时不预加载；多窗口模式关闭后台全 Tab 预取改为点击按需加载，并对 `too many panel requests` 限流增加自动短退避重试。

---

### English

#### Added
- **Independent Split-Window Tracking (Parallel Multi-Panel)**: Main and detached Orca split windows now independently track their own workspaces without affecting other global plugins or requiring new plugin permissions. The worker runs isolated local backends per workspace root (with serialized single-bridge locking per remote host) and uses strict path-aware matching across sibling Git worktrees.
- **Smart Auto-Claim & Topbar Binding Switcher**: Panels opened in detached split windows automatically claim their window (with two-window deduction, visibility reporting, and graceful fallback when a split window closes). The topbar displays `Main ▾` / `Win ▾` / `Pin ▾` badges to inspect or switch window tracking and pinned workspaces in one click.
- **Orca Chat Sessions & Live External Refresh**: Displays Orca chat sessions in the Sessions → Terminals view with conversation reading and message sending; adds automatic SSE reconnection and cache-bypassing refreshes when external CLI writes occur.

#### Changed
- **Same-Workspace Reuse & Zero-Reload Rebinding**: Multiple windows viewing the same workspace share a single backend process, SSE stream, and warm worker `httpGetCache` bootstrap snapshot. Auto-claiming or changing binding mode onto the same workspace updates only the topbar badge without reloading or flashing the panel body.
- **Per-Panel Isolation**: Scoped host `workspace.changed` gating, Markdown preview leases/cleanup, background task lists, command routing (`Cmd/Ctrl+K` / Refresh), and rich-asset security validation per panel and workspace.
- **Rate-Limit Hardening & On-Demand Loading**: Added `panel.kbItemsBatch` to collapse conflict detail N+1 queries into a single panel RPC and skip preloading collapsed conflict sections; disabled eager background tab prefetching in multi-window mode and added automatic short-backoff retries for `too many panel requests`.

## [0.7.2] - 2026-12-15

### 简体中文

#### 优化
- 为尚未初始化 `.evolve/`、`wiki/`、`.workflow/` 或 `.git/` 的工作区及 Orca Bot 目录增加未初始化引导卡片与一键复制命令（`evolve kb init`、`evolve skill install --scope project --yes`）和「重新检测」入口，帮助快速启用插件能力。
- 中文 README 新增内置演示视频播放器与视频截图预览，并忽略本地临时演示视频与代理扩展产物。

#### 修复
- 修复在 Orca Bot 或未初始化目录中浏览 Evolve Studio 时误沿用上一个本地项目后端、导致跨项目数据串台与状态栏错乱的问题；未初始化或未绑定代码项目的工作区现会保持断开并清理残留状态栏显示。
- 切换工作区时在 Worker 与前端快照缓存两侧严格校验后端根目录（`backendRoot` / `overview.root`），拒绝并自动淘汰根目录不匹配的持久化或内存快照，禁止缓存串台结果。
- 传播本机与远程（SSH / WSL / LAN / 终端桥接）`POST /api/v1/workspaces/select` 失败错误而不覆盖当前后端根目录，避免静默吞错后继续读取旧项目数据；无分支的 `folder:` 上下文不再仅凭显示名错误匹配远程 Worktree。

---

### English

#### Changed
- Added a guided disconnected state with copyable setup commands (`evolve kb init` and optional `evolve skill install --scope project --yes`) and a Re-check action for Orca Bot folders and workspaces without `.evolve/`, `wiki/`, `.workflow/`, or `.git/`.
- Embedded the Chinese demo walkthrough and updated preview screenshots in the Chinese README while ignoring local demo video exports and agent bridge artifacts.

#### Fixed
- Prevented cross-project data bleed when switching to Orca Bot pages or uninitialized directories: the plugin now pre-checks workspace markers, stays cleanly disconnected without poisoning the host failure cache, and clears stale status bar state.
- Enforced backend root alignment across worker routing, bootstrap, and cached panel snapshots (`backendRoot` / `overview.root`), rejecting and evicting mismatched cached snapshots on workspace switches.
- Propagated `POST /api/v1/workspaces/select` failures across local and remote transports (SSH, WSL, LAN, and terminal bridge) instead of silently continuing against a prior backend root, and stopped unmatched branchless `folder:` contexts from matching remote worktrees by display name alone.

## [0.7.1] - 2026-12-15

### 简体中文

#### 新增
- Pi 的 ACP 委派任务会显示为只读子代理，可查看完成状态和结果摘要。更新项目扩展后请重启 Pi 或执行 `/reload`。
- [中文演示视频](https://github.com/zhao-wuyan/evolve-orca/releases/download/v0.7.1/evolve-studio-zh-v5.mp4)作为独立附件提供，无需随插件下载。

#### 修复
- 远程项目可以开关 OMP、Pi 和 AGY。安装时，本地和远程项目都会将生成的插件脚本加入 `.gitignore`，保留已有规则和共享 Hook 配置。
- 关闭 Orca 桥接终端后，可直接点击「重新连接」恢复，无需切换工作区。
- 修复远程 Windows 项目因路径分隔符不同导致 OMP、Pi 和 AGY 开关同时无法读取的问题。
- 修复远程桥接启动较快时，重新连接仍等待 25 秒并超时的问题。
- 使用 LAN 直连时，OMP、Pi 和 AGY 的状态查询、安装和会话操作改走加密的局域网连接，桥接终端不再因轮询持续刷屏。
- LAN 连接成功后自动关闭启动终端。同一远程环境下切换或重连不同项目共用一个后台服务，断开后五分钟未续连自动退出。无法直连时保留终端中转。
- 待处理等页面和阅读器可加载超过 1 MiB 的响应。切回工作区时优先显示已有会话列表，后台更新计数。终端列表超时会保留上次结果并自动重试，工作流页不再查询终端。
- 切换项目时，终端页会等待工作区确认，避免把本地项目误报为远程只读。
- 待处理页中，冲突详情加载失败后不再反复请求，可单独重试或刷新页面。

---

### English

#### Added
- Pi shows ACP delegates as read-only subagents with their final status and a result preview. After updating the project extension, restart Pi or run `/reload`.
- The [Chinese demo video](https://github.com/zhao-wuyan/evolve-orca/releases/download/v0.7.1/evolve-studio-zh-v5.mp4) is available separately from the plugin.

#### Fixed
- Remote projects now support the OMP, Pi and AGY switches. Both local and remote installs add generated scripts to `.gitignore` while preserving existing rules and shared hook settings.
- After closing an Orca bridge terminal, click Reconnect to resume without switching workspaces.
- Fixed OMP, Pi and AGY switches failing to load when Orca and a remote Windows host use different path separators.
- Fixed a 25-second reconnect timeout when a cached remote bridge was already ready.
- OMP, Pi and AGY now use encrypted LAN requests for status, installation and session operations, keeping the bridge terminal quiet during polling.
- LAN connections now close the launcher tab automatically. Workspaces in the same remote environment share one background service across switches and reconnects until it expires after five minutes without renewal. Terminal relay remains available when LAN is unreachable.
- Triage, other tabs and the reader can load responses larger than 1 MiB. Switching back restores cached sessions while counts refresh. Terminal timeouts keep previous results and retry automatically. The Workflow view no longer queries terminals.
- The Terminals view waits for workspace confirmation when switching projects so local projects no longer appear as remote and read-only.
- Failed conflict details in Triage no longer trigger repeated requests. Retry an entry or refresh the page.

## [0.7.0] - 2026-12-14

### 简体中文

#### 新增
- **会话 → 终端** 按主会话分组显示子代理，突出待回复、阻塞和未读进展。子代理默认收起。点开会话后可在阅读区顶部切换主会话与子代理，各自保留回复草稿。
- **项目工具** 将 OMP、AGY 和 Pi 开关排在一行。打开安装，关闭卸载，有更新时可单独升级。图标右下角的圆点表示连接状态，悬停可查看详情。
- **OMP** 支持查看最近消息、向选中的在线主会话或子代理发送消息并查看回执。安装或更新项目扩展后请重启 OMP。
- **AGY** 支持只读监控主会话与子代理，查看最近消息和译文。请在终端回复。安装或更新项目 Hook 后请重启 AGY。
- **Pi** 显示当前分支的最近消息，支持翻译和主会话回复。兼容的 `pi-subagents` 任务可查看状态和返回的文字。只有能确认归属且支持定向发送的单个后台任务可直接回复，其余子代理只读。启用后请重启 Pi 或执行 `/reload`，用 `/evolve-bridge` 检查连接。
- **会话阅读** 展开后占满面板，收起时恢复列表位置。可按会话切换原文和译文，合并查看连续的 OMP 公开思考。关闭「显示思考」即可将思考内容排除在翻译之外。
- **消息与阅读器** 支持 Markdown、Mermaid 和可缩放、拖动的 PNG、JPEG、WebP、静态 SVG 预览。仅加载支持的内嵌图片、本机工作区文件和本地附件，不请求网络图片。

#### 修复
- 修复 AGY CLI 1.5.30 持续显示「等待连接」的问题。首次读取失败时仍可配置和重试，等待连接时保留已收到的回复。改善 Orca 终端列表超时和无对话记录时的提示。
- 修复本轮报告误加载其他 Run 内容的问题。当前 Run 缺少报告时会明确提示。

---

### English

#### Added
- **Sessions → Terminals** groups subagents under their main session and highlights waiting, blocked and unread activity. Subagents start collapsed. Switch conversations at the top of the reader without losing individual reply drafts.
- **Project tools** puts the OMP, AGY and Pi switches in one row. Turn a switch on to install or off to uninstall. Update each integration separately. Hover over a tool for details about its connection indicator.
- **OMP** shows recent messages and lets you send a message to the selected online main session or subagent and check its receipt. Restart OMP after installing or updating the project extension.
- **AGY** provides read-only monitoring of main sessions and subagents, including recent messages and translations. Reply in the terminal. Restart AGY after installing or updating the project hook.
- **Pi** shows recent messages on the current branch and supports translation and main-session replies. Compatible `pi-subagents` tasks show status and returned text. Direct replies are limited to individual background tasks that support targeted delivery. Restart Pi or run `/reload` after enabling the extension, then check the connection with `/evolve-bridge`.
- **Conversation reading** fills the panel and restores the list position on collapse. Switch between Original and Translation per session. Adjacent visible OMP thoughts share one collapsible section. Turn off Show thinking to exclude thoughts from translation.
- **Messages and readers** support Markdown, Mermaid and zoomable, draggable PNG, JPEG, WebP and static SVG previews. Only supported inline images, local workspace files and local attachments are loaded. The plugin never requests remote images.

#### Fixed
- Fixed monitoring stuck on “Waiting for connection” with AGY CLI 1.5.30. Setup and retry remain available if the initial read fails. Recent replies stay visible while reconnecting. Clearer messages explain Orca terminal timeouts and missing transcripts.
- The current run now shows a missing report message instead of loading a report from another run.

## [0.6.7] - 2026-12-11

### 简体中文

#### 新增
- **提炼候选忽略与找回（`candidatesDismiss` / `candidates-dismiss`）**：待处理提炼候选支持单条「忽略」（`/api/v1/candidates/dismiss`）或通过路由表单以 `dismissed` 状态并附带原因忽略；新增「已忽略」筛选分组，展示忽略原因并支持随时「找回」（`/api/v1/candidates/restore`）回待处理队列。能力门控按后端 `candidates-dismiss` 能力启用，旧后端自动隐藏忽略/找回入口。

#### 修复
- **提炼候选状态统计**：已忽略候选不再计入「未处理」与「已路由」分组，徽标、收尾候选计数与空态提示按未处理、已路由、已忽略分别统计并引导切换对应筛选分组。

---

### English

#### Added
- **Harvest Candidates Dismiss & Restore (`candidatesDismiss` / `candidates-dismiss`)**: pending harvest candidates can be dismissed individually (`/api/v1/candidates/dismiss`) or via the route form with `dismissed` status and an optional reason; a new Dismissed filter shows the dismiss reason and supports restoring items back to pending (`/api/v1/candidates/restore`). The feature is gated on the backend `candidates-dismiss` capability, keeping dismiss/restore controls hidden on older backends.

#### Fixed
- **Harvest Candidate State Accounting**: dismissed candidates no longer count toward Pending or Handled; badges, section counters, and empty-state copy now track pending, handled, and dismissed separately and point to the matching filter.

## [0.6.6] - 2026-12-11

### 简体中文

#### 新增
- **Hook 后台作业忽略与找回（`hookJobsDismiss` / `hook-jobs-dismiss`）**：待处理或失败的 Hook 提取作业支持单条「忽略」与「一键忽略」，移出待办且不重新执行；新增「已忽略」筛选分组，可单条或「全部找回」并重新入队。能力门控按后端 `hook-jobs-dismiss` 能力启用，旧后端自动隐藏忽略/找回入口。
- **Doctor 已忽略计数**：环境指标在 `Hook 队列 / 失败` 后追加已忽略作业数量，便于判断积压来源。

#### 优化
- **待晋升记忆总数与血缘护栏**：Telemetry 优先使用 `promotion_candidates_total` 展示真实待晋升总数（超过默认 20 条返回上限时显示 `20+`），不再只按当前返回条数显示；健康整理提示词新增血缘约束，要求通过 `promoted_from` 登记来源记忆并保留既有血缘，确保应用后写入 `promotes_to` 以消减提示。

#### 修复
- **Hook 作业状态统计**：已忽略作业不再计入待办与「已完成」分组，徽标与空态文案按待处理、已完成、已忽略分别计数并提示可切换分组。

---

### English

#### Added
- **Hook Job Dismiss & Restore (`hookJobsDismiss` / `hook-jobs-dismiss`)**: pending or failed hook extraction jobs can be dismissed individually or all at once without re-running, and a new Dismissed filter lists them for per-item or Restore All re-queuing. The feature is gated on the backend `hook-jobs-dismiss` capability, so the dismiss/restore controls stay hidden on older backends.
- **Doctor Dismissed Count**: the env metrics row now appends the dismissed hook job count after Queue / Failed to show where the backlog comes from.

#### Changed
- **Promotion Total & Lineage Guardrail**: Telemetry now prefers `promotion_candidates_total` for the real promotion-candidate count (renders `20+` when the default 20-item page truncates it) instead of the fetched array length; the curation prompt adds a lineage guardrail requiring `promoted_from` on new and updated Wiki entries so `promotes_to` edges are recorded on apply and the hint clears.

#### Fixed
- **Hook Job State Accounting**: dismissed jobs no longer count as pending or completed; badges and empty-state copy now count pending, completed, and dismissed separately and point to the matching filter.

## [0.6.5] - 2026-12-09

### 简体中文

#### 修复
- **兼容 mise npm Windows shim（`parseWindowsCmdNodeShim`）**：除 `%~dp0` 外同时识别 mise 生成的 `%dp0%` 写法（`:find_dp0` 模式），正确解析脚本路径、同目录 `node.exe` 与 `NODE_PATH`，经 mise 安装的 `self-evolving-workflow` 可直接解包为 `node + workflow-cli.js` 启动。
- **清理后端完整进程树**：停止后端时在 Windows 上等待 `taskkill /T /F`（最长 3 秒）终止整棵进程树；启动超时与健康检查失败（HTTP 错误或请求异常）时同样终止进程树，不再残留子进程。

---

### English

#### Fixed
- **mise npm Windows Shim Compatibility (`parseWindowsCmdNodeShim`)**: recognizes the `%dp0%` form emitted by mise shims (`:find_dp0` pattern) in addition to `%~dp0`, so the script path, a colocated `node.exe`, and `NODE_PATH` resolve correctly and a mise-installed `self-evolving-workflow` unwraps directly to `node + workflow-cli.js`.
- **Full Process-Tree Cleanup for Backends**: stopping a backend now awaits `taskkill /T /F` (up to 3s) on Windows to terminate the whole tree; startup timeouts and failed health checks (HTTP errors or thrown request errors) also terminate the tree instead of leaving orphaned child processes.

## [0.6.4] - 2026-12-09

### 简体中文

#### 新增
- **内置 Mermaid 图表离线渲染（`src/panel/core/mermaid.js`）**：内置 `beautiful-mermaid`（MIT）零 DOM 纯 SVG 引擎，在隔离帧断网环境下直接渲染 Markdown 中的 `mermaid` 代码块，支持 flowchart/graph、stateDiagram、sequenceDiagram、classDiagram、erDiagram 与 `xychart-beta` 六类图表；提供缩放、图表/源码切换、复制与全屏灯箱（滚轮缩放、拖拽平移），渲染失败时回退为普通代码块。Markdown 阅读器、知识库文档预览与会话产物弹框同步生效。
- **可扩展图表注册表（`registerDiagramRenderer`）**：新的图表语言可注册到同一套工具栏、缩放、灯箱与源码切换交互，并复用代码块回退逻辑。

#### 优化
- **多计划工作流进度分组（`WorkflowPlanProgressGroup`）**：`panel.getWorkflowExecutionProgress` 新增 `planRunIds` / `executeRuns` 入参与 `groups` 返回字段，按计划及其执行 Run 分组计算波次、阶段与任务进度；会话页各执行步骤只读取所属分组的进度，多轮执行与 `--gaps` 补丁计划的任务进度不再互相串线。

#### 修复
- **运行级 `report.md` 按 Run 精确读取**：打开产物弹框时，`report.md` / `knowledge-reads.json` 等运行级文件仅在封存产物的 `runId` 与指定 Run 一致时才匹配，否则经 `panel.readRunFile` 按该 `runId` 读取，不再误读最新一轮 Run 的报告。

---

### English

#### Added
- **Built-in Offline Mermaid Rendering (`src/panel/core/mermaid.js`)**: vendors `beautiful-mermaid` (MIT), a zero-DOM pure-SVG engine, to render `mermaid` code blocks in Markdown inside the network-isolated panel frame; supports six diagram types (flowchart/graph, stateDiagram, sequenceDiagram, classDiagram, erDiagram, and `xychart-beta`) with zoom, diagram/source toggle, copy, and a full-screen lightbox (wheel zoom & drag pan), falling back to a plain code block when rendering fails. Applies to the Markdown reader, Knowledge Base document preview, and the session artifact modal.
- **Extensible Diagram Registry (`registerDiagramRenderer`)**: new diagram languages can plug into the same toolbar, zoom, lightbox, and source-toggle interactions and reuse the code-block fallback.

#### Changed
- **Per-Plan Workflow Progress Grouping (`WorkflowPlanProgressGroup`)**: `panel.getWorkflowExecutionProgress` accepts `planRunIds` / `executeRuns` and returns `groups`, computing waves, phases, and task progress per plan and its execute runs; each execute step on the Sessions tab reads only its own group, so multi-round executions and `--gaps` patch plans no longer cross-contaminate task progress.

#### Fixed
- **Run-Scoped `report.md` Resolves the Exact Run**: when opening the artifact modal, run-scoped files such as `report.md` / `knowledge-reads.json` only match a sealed artifact whose `runId` equals the requested run; otherwise the content is read via `panel.readRunFile` for that `runId` instead of falling back to the latest run's report.

## [0.6.3] - 2026-12-09

### 简体中文

#### 新增
- **分阶段与多轮执行进度汇总（`panel.getWorkflowExecutionProgress`）**：支持汇总多个 `executeRunIds` 的累计任务进度，区分已封存但「部分完成（`partial`）」的状态，展示阶段芯片（如 `R1`/`R2`）、任务完成来源 Run（`completedInRunId`）及每轮交付记录。
- **OMP 思考强度预设与显式覆盖**：`panel.listOrcaAgentModels` 自动读取 OMP 角色思考强度并在启动弹框显示角色预设提示，同时支持用户显式覆盖推理强度。
- **可读本地时间格式化（`formatDisplayTime` / `formatDisplayTimeRange`）**：将工作流 Run 起止时间、宿主历史消息、未提炼会话、Hook 后台作业与知识条目修订历史中的原始 ISO 时间（带 `T`/`Z`/毫秒）统一格式化为本机时区的 `YYYY-MM-DD HH:mm:ss`（同天区间自动简写为 `YYYY-MM-DD HH:mm:ss → HH:mm:ss`）。

#### 优化
- **精简知识治理提示词**：压缩待处理、健康度、知识库、配置与命令栏中的治理提示词模板，减少冗余上下文并强化工作区临时文件目录约束。

#### 修复
- **本地后端自愈与请求超时保护**：捕获本地 `GET` 瞬断避免 `unhandledRejection`，失败自动重试一次并在后端进程异常退出时自动重启；补充默认/长耗时 RPC 超时（`35s` / `115s`），统一 Windows/POSIX 路径比较（`isSameWorkspaceRef`），修复并发静默刷新取消进行中详情加载的竞态问题，并在加载失败时提供内联重试按钮。

---

### English

#### Added
- **Phased & Multi-Run Execution Progress (`panel.getWorkflowExecutionProgress`)**: aggregates cumulative task completions across multiple `executeRunIds`, distinguishes `partial` sealed runs from full completion, displays per-phase progress chips (`R1`/`R2`), and tracks each task's originating `completedInRunId` and per-run delivery summary.
- **OMP Thinking Effort Preset & Override Support**: reads OMP thinking effort levels in `panel.listOrcaAgentModels` and displays role preset labels (`Role preset: ...`) in the Agent launcher while allowing explicit overrides.
- **Readable Local Time Formatting (`formatDisplayTime` / `formatDisplayTimeRange`)**: converts raw ISO-8601 timestamps (with `T`/`Z`/milliseconds) into local `YYYY-MM-DD HH:mm:ss` format (with same-day range shortening `YYYY-MM-DD HH:mm:ss → HH:mm:ss`) across workflow run intervals, host transcript entries, unharvested sessions, hook jobs, and KB revision history.

#### Changed
- **Streamlined Knowledge Governance Prompts**: tightened prompt templates across Triage, Telemetry, Knowledge Base, Doctor, and Command Bar while reinforcing workspace scratch-file guardrails.

#### Fixed
- **Local Backend Resilience & Request Timeout Guards**: prevents unhandled rejections on transient local `GET` fetch failures, retries once with automatic restart of dead local backends, applies explicit default/long RPC timeouts (`35s` / `115s`), normalizes Windows/POSIX paths in `isSameWorkspaceRef`, prevents concurrent silent refreshes from cancelling in-flight workflow detail loads, and renders inline retry actions on load errors.

## [0.6.2] - 2026-12-09

### Added
- **Per-Device Persistent Remote Bridge Script (`~/.evolve/orca-bridges/<clientId>/`)**: stores the reusable `orca-bridge.cjs` and `client.json` host/version metadata per connecting machine on the remote host, verifying both script version and SHA-256 body integrity so matching reconnects skip all terminal chunk uploads while outdated or corrupted scripts auto-update cleanly without multi-client clobbering.
- **Per-Host Failure Cache Circuit Breaker (`hostFailuresV1`)**: caches environment-missing failures (`evolve_missing`, `node_missing`, `cli_outdated`) persistently in `orca.storage` (and transient connectivity failures for the current session) so switching workspaces or refreshing short-circuits in 0ms without re-probing until the user manually clicks **Re-check / Reconnect** or updates relevant plugin settings (`evolveBin`, `remoteEvolveBin`, `remoteTransport`, `remoteSshTargets`).
- **Guided Disconnected & Missing-CLI Panel Cards (`src/panel/main.js`)**: classifies errors into structured `BackendErrorCode` states with clear bilingual setup steps, one-click copyable diagnostic commands, cached-state notices, collapsible raw error details, and semantic **Re-check** vs **Reconnect** actions.

### Fixed
- **Cross-Platform Orca CLI Resolution inside Electron Workers (`resolveOrcaCliSpec`)**: resolved bundled `resources\bin\orca.exe` on Windows, `Contents/Resources/bin/orca` (including Helper apps and minimal Finder `PATH`) on macOS, and `resources/bin/orca` on Linux while skipping `process.execPath` and stripping `ELECTRON_RUN_AS_NODE` — fixing Windows `CreateProcess` hijacking bare `orca` onto `Orca.exe` (`Cannot find module '...\\environment'`).
- **Locale-Independent Missing CLI Detection**: added remote `PATH` existence fallback in `orca-bridge.cjs` and SSH short-circuiting on `evolve_missing` / `node_missing` / `cli_outdated` so localized Windows `cmd.exe` errors classify reliably without falling back to redundant terminal bridge probes.

## [0.6.1] - 2026-12-08

### Added
- **Automatic Remote Workspace Support (`src/remote-transport.ts`)**: connects automatically to Paired Orca Server, SSH, and WSL workspaces via 3-tier transport negotiation (**SSH Tunnel** → **LAN / Tailscale Direct Relay** → **E2EE Terminal Frame Relay**) using a PTY-safe chunked compressed Node.js bootstrapper, with remote host/transport badges in the panel header.
- **Per-Host Keep-Alive Pool & Persistent Transport Memory**: keeps local and remote backends warm independently across host switches (up to 4 hosts, 12-minute idle auto-reap with automatic tab cleanup) and persists winning per-host transports (`remoteTransportPrefsV1`) and resolved remote workspace mappings (`remoteWorkspaceIndexV1`) in `orca.storage`.
- **Remote Plugin Settings**: added `remoteTransport` (`auto` / `ssh` / `terminal`), `remoteSshTargets`, and `remoteEvolveBin` in `orca-plugin.json`.
- **Unit & Integration Tests (`src/remote-transport.test.ts` & `src/worker.test.ts`)**: added coverage for SSH/WSL parsing, chunked PTY bootstrapper, LAN/frame RPC, string cursor paging, remote workspace discovery hints, and backend pool reuse.

### Changed
- **Streamlined Bilingual README & Dedicated Guides**: moved quick start and a compact screenshot feature table to the top of `README.md` / `README.en.md`, and extracted full documentation into `docs/guide.md` / `docs/guide.en.md`.
- **Opt-In MCP Server**: removed automatic `contributes.mcpServers` injection from `orca-plugin.json` so new workspaces stay clean by default unless `evolve kb mcp` is manually configured in Orca Settings.

### Fixed
- Fixed remote workspace discovery blocking on offline environments, missing `runtimeId` / remote terminal ID hints, string `nextCursor` / `latestCursor` paging in `orca terminal read`, Linux 4096-byte PTY line truncation on bridge startup, and cross-host `desiredHostKey` switching in `ensureBackend`.

## [0.6.0] - 2026-12-08

### Added
- **Wave & Task Execution Progress (`panel.getWorkflowExecutionProgress`)** in **Sessions** workflow details: parses `waves.json` / `plan.json` / `tasks/TASK-*.json` (including `wave_id`, `workstream`, `target_worktree`, and `pi-markdown` plans), reconciles `evidence/summaries/*.md`, `outputs/task-summaries/*.md`, `task-results.json`, and `execution.json`, and renders a collapsible compact single-line-per-wave progress view with step-header summary pills (`completed/total · W#`).
- **Cross-Worktree Activity Tracking**: discovers sibling Git worktrees of the same repository (`-c core.quotepath=false` for UTF-8/Chinese paths) and Orca workspace siblings during active `ew-execute` runs, matching dirty edits and post-start commits against planned task files with `target_worktree` isolation, `depends_on` guards, and completed-task file deduplication.
- **Unsealed Run File Reader (`panel.readRunFile`)**: allows clicking task chips and unsealed mid-run files (such as `evidence/summaries/TASK-*.md` and `outputs/tasks/TASK-*.json`) to open directly in Evolve Reader / modal with strict path-traversal protection and sibling worktree fallback.
- **Dynamic Prefix/Suffix Label Ellipsis (`compactDynamicLabels`)**: shortens long artifact chips by omitting majority-shared or cluster-shared prefixes and suffixes while preserving distinguishing parts, with full untruncated names shown via floating `data-tip` tooltips.

### Changed
- **Sealed Artifacts Default Collapse**: workflow sealed artifacts now collapse by default when more than 6 items are present, show all artifacts without the previous 20-item cutoff inside a bounded scrollable fold, and persist per-session expand/collapse state.
- Compacted task and worktree hover tooltips (`formatTipFileNames`) to display per-line short filenames with automatic parent-directory disambiguation for duplicate basenames, and slightly widened `.floating-tooltip` to `340px`.

### Fixed
- **Workspace Switch State Preservation & Race Guard**: `saveWorkspaceToMemory` / `hydrateWorkspaceSnapshot` now preserve expanded workflow session details, selected step, wave progress, artifact/progress fold states, and detail caches across workspace switches, with `isSameWorkspaceRef` preventing dropped fetches when workspace paths populate asynchronously.
- **Eliminated Re-render Flicker**: removed unconditional fade-in animation on `.row-expand` and deduplicated silent background refreshes so expanded session details no longer flash during data updates.

## [0.5.0] - 2026-12-08

### Added
- **Evolve Reader (`evolve-reader` Custom Editor / `reader.html`)** and shared Markdown/JSON renderer (`src/panel/core/markdown.js`) for viewing Knowledge Base entries and Session artifacts in a wide Orca main editor tab or inline sidebar panel modal, controlled by the new `readerMode` (`editor` / `modal`) setting in manifest settings and **Doctor & Config**.
- New worker RPCs (`panel.openMarkdownPreview`, `panel.previewHeartbeat`, `panel.cleanupPreview`, `panel.focusKb`) and `open-kb` panel command for preview lifecycle cleanup, artifact navigation, and focusing KB records from the reader.
- **Knowledge Base Storage View** with Wiki/DB storage badges, storage filters, and collapsible lineage/conflict views, plus contextual storage readiness tooltips in **Doctor & Config**.
- Bilingual documentation (`README.md` in Simplified Chinese and `README.en.md` in English) with mock-data workbench screenshots under `docs/images/`.
- Extended panel build (`scripts/build-panel.mjs`), pre-commit hook (`.githooks/pre-commit`), release pre-flight verification (`scripts/release.mjs`), and unit/VM test suites in `src/worker.test.ts` to build, verify, and test `reader.html` alongside `panel.html`.

### Changed
- Extended `panel.openFile` with optional `basePath` support for resolving relative paths from Markdown previews and reader views.

### Fixed
- Show workspace switching state immediately and synchronize the backend workspace root before refreshing views to avoid stale cross-workspace data bleed.

## [0.4.0] - 2026-12-08

### Added
- **Artifact Preview Modal** in **Sessions** with Markdown rendering, read-only LLM translation, and one-click copy.
- New worker RPCs (`panel.listWorkspaceTerminals`, `panel.focusTerminal`, `panel.translateText`) for listing/focusing active workspace terminal sessions and translating text content.
- **Unified Control System** (`src/panel/core/controls.js`) standardizing selects, checkboxes, tooltips, and button hierarchy with native form semantics and improved keyboard and narrow-screen usability.
- **Skill Safe Update** workflow in **Doctor & Config** (allowlisted `skill-update` CLI action) with conflict pre-check, safe update, force overwrite, and Agent-assisted merge entry, alongside collapsible persisted Doctor modules.
- Expanded unit and VM-based panel regression tests in `src/worker.test.ts` covering workspace metadata resolution, unified controls, Skill safe updates, artifact preview/translation, terminal RPCs, and Triage/Telemetry signal handling.

### Changed
- Unified workspace project, worktree/folder, branch, and path resolution across the panel header and status bar, deduplicating identical labels and adding status/path tooltips with project-list, project-ID, and directory fallbacks.
- Driven **Telemetry & Health** alerts from real backend signals (such as `promotion_candidates`) and aligned Skill governance prompts with `kb candidates route` / `publish` flows.
- Filtered completed todo/triage items so Triage badges and pending candidate counts stay accurate.

### Fixed
- Fixed session list sorting, concurrent request race conditions, and narrow-viewport layout overflow across panel views.

## [0.3.0] - 2026-12-08

### Added
- Built-in **Orca Agent Launcher** (`src/panel/core/agent-launch.js` and worker RPCs `panel.listOrcaAgents`, `panel.listOrcaAgentModels`, `panel.launchOrcaAgent`, `panel.getAgentLaunchPref`, `panel.saveAgentLaunchPref`) supporting local agent discovery, lazy-loaded model and reasoning effort selection, persistent per-agent preferences, and direct workspace task launch.
- Unified Agent-backed knowledge governance shortcuts across workbench views and the command bar, covering conflict arbitration, candidate curation, lint remediation, knowledge export, Skill evolution (`/workflow-evolve`), inline learning consolidation, and Skill contract validation repair (`ew-skill-design`).
- Expanded unit and VM-based panel test coverage in `src/worker.test.ts` for Agent launch RPCs, preference persistence, governance prompt constraints, and resolved-conflict filtering.

### Changed
- Distinguish active (`open` / `contested`) from resolved (`resolved_*` / `dismissed`) conflicts across **Telemetry & Health** and **Triage**, hiding resolved history behind an opt-in toggle and removing arbitration buttons from resolved records.
- Improved manual refresh state feedback, search zero-hit and structural imbalance warnings, and Windows CLI command resolution.

### Fixed
- Constrain Agent governance and health-check task prompts to write temporary artifacts only to the OS temp directory or `.evolve/tmp/` instead of the repository root, and remove the `.tmp-*` `.gitignore` workaround.

## [0.2.1] - 2026-12-07

### Added
- Unified CLI capability & SemVer feature matrix (`src/panel/core/capabilities.js`) that dynamically enables or hides advanced panel features based on `/api/v1/health` `capabilities` and CLI version.
- **CLI Feature Support** card in the **Doctor & Config** view showing enabled vs. upgrade-required features for the connected `evolve` CLI.
- VM-based unit test coverage verifying dynamic feature gating and state sanitization across `v0.10.0`, plain `v0.12.0` (without `kb-tiers`), and `v0.12.0 + kb-tiers` backends.

### Changed
- Strictly gate Knowledge Base tier/topic filtering, fuzzy cluster drill-down, search `expandFuzzy`, and `/api/v1/kb/topics` calls on the `kb-tiers` backend capability so plain `v0.12.0` backends never show non-functional filter controls, while keeping CLI-backed memory consolidation active in Telemetry.
- Automatically sanitize unsupported KB filter state when connecting or switching to an older backend, and gate CodeGraph overview requests and Doctor `batchCompare` settings through the unified capability matrix.

## [0.2.0] - 2026-12-07

### Added
- Tiered & fuzzy memory workbench support for `self-evolving-workflow` v0.11/v0.12+:
  - 4-tier episodic distribution bar (`hot` / `warm` / `fuzzy` / `deep`) and Fuzzy Memory Consolidation controls (`Dry-Run` / `Consolidate`, mode selector, `force-fold` toggle, and inline quick buttons on `consolidation_candidate` lint findings) in **Telemetry & Health**.
  - Tier filter chips, dynamic topic chips, fuzzy cluster drill-down (`withinFuzzyId`), search `expandFuzzy` toggle, `[FUZZY · N]` cluster badges, `fuzzyMembers` / `parentFuzzyIds` views, optional `topic`/`tags` inputs on episodic create/edit forms, and extended lineage visualization (`consolidates` / `consolidated_into` / `tier_promotions`) in **Knowledge Base**.
- Allowlisted CLI actions `kb-consolidate` (background cancellable task with bilingual summary notices) and `kb-topics` (cached fallback when connected to panel servers without `/api/v1/kb/topics`).
- Persisted startup snapshots, SWR caching, and persisted module layout preferences to reduce initial load latency and redundant refreshes.
- VM-based panel DOM smoke tests covering tiered/fuzzy rendering in `src/worker.test.ts`.

### Changed
- Updated upstream contract drift checker (`scripts/check-upstream-sync.mjs`) and baseline (`scripts/upstream-baseline.json`) to `v0.12.0` (`a45ad51`), auditing `MemoryTier`, `LineageRelation`, all 13 `KnowledgeLintFinding.category` enums, optional panel routes, and `kb-consolidate` / `kb-topics` CLI probes.
- Improved readability of lineage and conflict items with normalized titles and full bilingual localization for memory tiers, relations, and lint finding categories.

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
