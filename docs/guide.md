# Evolve Studio 完整使用与开发指南

<p align="center">
  <a href="../README.md">← 返回 README</a> · <strong>简体中文</strong> · <a href="guide.en.md">English</a>
</p>

本文档包含 **Evolve Studio for Orca** 的完整功能说明、远程工作区连接机制、全部插件设置项、架构设计以及本地开发与发布指南。

- [核心功能详解](#核心功能详解)
- [远程工作区连接与插件配置](#远程工作区连接与插件配置)
- [架构设计与本地开发](#架构设计与本地开发)
- [版本管理与发布](#版本管理与发布)

---

## 核心功能详解

> *以下所有功能截图均由真实插件界面（`panel.html`）结合模拟项目数据（`acme-cloud`）直接渲染截取。*

### 1. 待处理治理工作台与内置 Orca Agent 启动器

- **统一待审队列与状态栏角标**：聚合待应用 Wiki 草案、未提炼会话、收尾任务队列、开放/争议冲突、提醒与 Hook 作业，并在 Orca 状态栏实时展示待审徽标。
- **内联 Diff 审查与候选分流**：应用 Wiki 变更前直接查看红绿内联 Diff；提炼候选支持一键发布至 Wiki 或按 `kb candidates route` / `publish` 统一分流。
- **冲突对照与一键拉起 Agent 裁决**：支持冲突条目并排比对，内置 **Orca Agent 启动器**，自动发现本机或远程环境已安装的 **Claude Code**、**Codex CLI** 等 Agent，懒加载模型与思考强度并记住偏好，直接以结构化治理指令在 Orca Chat 或终端中启动处理。

![待处理治理与内置 Orca Agent 启动器](images/zh-CN/01-triage-agent.png)

### 2. 分层记忆与模糊聚簇知识库

- **Wiki 与工作记忆一体化管理**：统一浏览、新建、编辑与提议 `constraint`（约束）、`reference`（参考）与 `episodic`（记忆）条目，支持 **合并排序** 与 **上下文门禁（Context Gate）** 双检索模式。
- **四层记忆与动态主题筛选**：支持 `hot`（热记忆）/ `warm`（温记忆）/ `fuzzy`（模糊摘要）/ `deep`（深层折叠）层级芯片与动态主题筛选，连接旧版 CLI 时自动按能力矩阵优雅降级。
- **模糊记忆聚簇下钻与血缘追踪**：支持查看 `[模糊记忆 · N]` 聚簇详情、展开折叠/升温的成员记忆（`簇内下钻`）、提交采纳/冲突反馈，并可视化追踪 `consolidates`、`promotes_to`、`supersedes`、`tier_promotions` 等知识血缘。

![分层记忆与模糊聚簇知识库](images/zh-CN/02-knowledge-base.png)

### 3. 知识健康度遥测、体检与模糊聚簇整理

- **健康度可视化仪表盘**：一目了然展示 Wiki 与记忆新鲜度、检索命中率、高频/零命中查询热点以及 **记忆四层分布条**。
- **真实信号驱动告警**：基于 `promotion_candidates` 等真实后端信号自动提示高频记忆晋升、知识结构失衡与检索后端全零命中排查。
- **模糊聚簇整理与体检修复**：内置冷记忆聚簇整理面板（支持 `预演整理` / `执行聚簇整理`、模式选择与 `强制折叠`），配合 P0/P1/P2 体检发现、活跃/已裁决冲突过滤以及多格式知识导出（`markdown`、`json`、`notion`）。

![知识健康度遥测与聚簇整理](images/zh-CN/03-telemetry-health.png)

### 4. 多层级会话追踪、终端聚焦与产物阅读翻译

- **全链路会话视图**：在同一界面追踪 **工作流会话**（步骤时间线、波次执行进度、跨 Worktree 识别、Run 证据、知识读取回执与封存产物）、当前工作区活跃 **Orca 终端**（支持一键聚焦终端）、**后台代理** 以及 **宿主历史会话**（Claude / Codex / AGY）。
- **会话 → 终端** 显示状态、活动时间和新回复。点开会话可用整个面板阅读，再点标题回到列表。通用模式从 Orca 最近 20 条记录中显示最多 5 条 AI 回复。部分 CLI 只提供状态或最近一条摘要，可用「跳终端」查看原始会话。
- **项目工具**。在「会话 → 终端」悬停查看工具说明和连接状态。打开开关安装到当前项目，关闭卸载，出现升级图标时点击即可更新。更改后请从项目根目录重启对应 CLI。子代理默认收起，点击主会话下方的数量可展开该组。
- **连接状态**。绿点表示已连接，黄点表示等待连接、检查中或有更新，红点表示出错，灰点表示关闭。AGY 根据近期 Hook 事件显示状态。阅读区顶部可切换主会话和子代理。
- **Pi 终端**。开启 Pi 后，在信任的项目根目录启动 Pi 或执行 `/reload`，再用 `/evolve-bridge` 检查连接。面板显示当前分支最近 8 条消息摘要，可向主会话追加消息。「已提交」表示已交给 Pi 扩展接口。兼容的 `pi-subagents` 任务显示状态和返回的文字，支持定向发送的单个后台任务可直接回复，其余子代理只读。卸载仅移除 `.pi/extensions/evolve-studio-bridge.js`，缓存位于 `~/.evolve/orca-pi-bridge/`。
- **OMP 本地子代理**。打开 OMP 开关，重启时去掉 `--no-extensions`。用 `/extensions` 启用 `evolve-studio-bridge`，再用 `/evolve-bridge` 检查连接。选择主会话或子代理即可查看最近 8 条文字消息的摘要并发送。已暂停的会话请先在 Agent Hub 恢复。摘要和发送回执存放在 `~/.evolve/orca-omp-bridge/`。卸载仅移除项目扩展 `.omp/extensions/evolve-studio-bridge.js`。
- **AGY 只读监控**。安装 Node.js 后打开 AGY 开关，重启后用 `/hooks` 检查加载状态。仅支持本机单工作区，CLI 1.5.22 起可在阅读区切换主会话与子代理。每个会话最近 8 条文字摘要缓存在 `~/.evolve/orca-agy/`，不含思考和工具输出。未连接时面板仅临时保留已收到的回复。请在终端回复。卸载后可手动删除已有缓存。
- **显示思考**。在「会话 → 终端」更新项目扩展并重启 OMP。连续的公开思考合并在一个灰色折叠框内，点击可按顺序阅读 Markdown。展开会话后，「显示思考」和「原文／译文」在会话信息行的时间右侧。插件只显示 OMP 明确提供的可见思考。
- **原文／译文**。主会话和各子代理默认显示原文。选择「译文」后，译文在原位置显示，目标语言跟随插件界面，设为「自动」时跟随 Orca。未配置模型、无法取得全文或翻译失败的部分保留原文。收起会话或切回原文即可停止翻译。
- **翻译范围**。当前会话中的 AI 正文和可见思考会分批发送到「配置 → 外部模型配置」中的模型，**包括折叠的思考**。如需排除思考，请先关闭「显示思考」。不发送用户消息、草稿、图片、工具输出和代码块。相同句子和独立词的译文仅在内存中缓存，按工作区、会话、语言和模型配置隔离，最多 512 条，10 分钟过期。
- **宽屏阅读器与只读 LLM 翻译**：支持在 Orca 主编辑区自定义阅读器标签（`.evolve-md`）或侧边栏弹框中渲染 Markdown，支持源码切换、一键复制与 **只读多语 LLM 翻译**（纯展示不改写任何源文件，支持中/英/日/韩互译并保留原文切换）。

![多层级会话追踪与产物翻译预览](images/zh-CN/04-sessions-artifacts.png)

### 5. 交互式代码图谱与跨源统一检索（`Cmd/Ctrl+K`）

- **三列内联 SVG 调用链图谱**：展示代码索引规模、热点 Hub 符号与文件依赖，点击任意符号展开 `调用方 | 当前符号 | 被调方` 三列交互式 SVG 调用图（支持 1–3 跳与面包屑回退），并一键 **在编辑器打开**（`editor.open`）。
- **跨源统一命令栏（`Cmd/Ctrl+K`）**：任意视图下按 `Cmd/Ctrl+K` 即可并行检索知识库条目、代码图谱符号（含 `file:line`）以及快捷 Skill 治理动作。

![交互式代码图谱与跨源统一检索](images/zh-CN/05-codegraph-cmdk.png)

### 6. 环境诊断、CLI 能力矩阵与 Skill 安全更新

- **可折叠模块化配置与密钥保护**：存储状态、Hooks 与外部模型配置按可折叠模块持久化布局；API Key 以 `0o600` 权限直写配置文件，绝不回显、不入日志、不进 CLI 参数。
- **动态 CLI 能力支持矩阵**：根据 `/api/v1/health` 能力声明与 CLI 版本号动态展示功能支持矩阵，自动启用或隐藏高阶功能入口。
- **Skill 资产治理与安全更新**：一站式检查已安装 Skill 状态（`最新` / `待更新` / `本地修改`）、多宿主链接健康、契约校验（`skill-validate`）与行内经验沉淀，并提供带冲突预检的 **安全更新 / 强制覆盖 / Agent 合并** 流程。

![环境诊断、CLI 能力矩阵与 Skill 安全更新](images/zh-CN/06-doctor-skills.png)

### 更多工作台特性

- **后台任务抽屉（`任务`）**：长耗时动作（`harvest-pending`、`harvest-session`、`kb-consolidate` 等）走独立异步子进程，支持实时日志流、一键中止、外部持锁进程合并展示及进度空闲超时重置。
- **工作区自动跟随**：自动同步当前聚焦的 Orca 工作区，顶部去重展示 `项目 / Worktree / 分支` 信息及远程主机传输徽标。
- **原生主题与多端适配**：完全基于 Orca `--orca-*` CSS 主题变量与纯内联 SVG 构建，兼容 Orca 桌面端、`orca serve` 网页端与窄屏侧边栏布局。

---

## 远程工作区连接与插件配置

### 远程工作区连接机制

在 Orca 中切换到 **Paired Server（远程 Orca 服务器）**、**SSH** 或 **WSL** 工作区时，只需保持右侧 Evolve Studio 面板打开即可自动识别并连接（需远程主机已安装 Node.js 与 `evolve` CLI）。

默认 `auto` 模式按三级传输自动协商，并持久化记住各主机的最优连接方式与工作区索引：

1. **SSH 隧道（`SSH`）**：若本机 `~/.ssh/config` 或插件设置 `remoteSshTargets` 已配置免密 SSH，静默拉起远程 `evolve kb ui` 并建立回环端口转发，不创建额外终端标签。
2. **局域网/虚拟内网直连（`LAN`）**：无免密 SSH 时自动通过加密 Orca 终端桥接握手，内网（私有 IP / Tailscale）可达时自动升级为带 256 位令牌鉴权的 HTTP + SSE 直连。
3. **终端帧转发（`Terminal`）**：防火墙隔离无法直连端口时，自动降级为基于 Orca E2EE 终端通道的分片 RPC 转发。

- **跨主机保活连接池**：本机与各远程主机的后端独立保活（最多 4 台主机，空闲 12 分钟自动回收并关闭临时桥接终端），在本机与远程工作区间来回切换无需重新建连。
- **状态持久化**：已验证的 `workspaceId -> 远程路径` 索引与各主机成功传输方式会持久化到 `orca.storage`；点击面板中的 **重新连接** 会清除缓存并重新探测。

### 插件设置（`Settings -> Plugins -> Evolve Studio`）

| 设置项 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `evolveBin` | `string` | `""` | 可选覆盖本机 Evolve CLI 启动命令（默认使用 `PATH` 中的 `evolve`；例如 `node /path/to/self-evolving-workflow/dist/workflow-cli.js`）。 |
| `autoFollowWorkspace` | `boolean` | `true` | 切换 Orca 焦点工作区时自动跟随切换 Evolve 工作区。 |
| `language` | `enum` | `"auto"` | 界面显示语言：`auto`（跟随 `window.orca.locale`）、`zh-CN` 或 `en`。 |
| `readerMode` | `enum` | `"editor"` | Markdown 阅读模式：`editor`（Orca 主区宽屏标签页）或 `modal`（侧边栏内嵌弹窗）。 |
| `remoteTransport` | `enum` | `"auto"` | 远程连接方式：`auto`（SSH → LAN 直连 → 终端帧转发）、`ssh`（仅 SSH 隧道）或 `terminal`（零 SSH 终端桥接）。 |
| `remoteSshTargets` | `string` | `""` | 可选主机到 SSH 目标映射，每行一条（如 `my-server=user@10.0.0.2`）或 JSON；留空时自动匹配 `~/.ssh/config` 与 Paired Server 端点。 |
| `remoteEvolveBin` | `string` | `""` | 可选远程主机 Evolve CLI 路径或命令（默认使用远程 `PATH` 中的 `evolve`）。 |

### 注册扩展点

- **侧边栏面板**：`Evolve Studio`
- **自定义编辑器**：`Evolve Reader`（`.evolve-md` 宽屏 Markdown 阅读器）
- **状态栏徽标**：`triage-badge`（实时显示待审计数与状态色，点击刷新并聚焦待处理页）
- **快捷命令**：
  - `evolve.refreshStatus` — *Evolve: Refresh Status & Focus Triage*
  - `evolve.quickSearch` — *Evolve: Quick Search (Cmd/Ctrl+K)*
- **MCP Server**：默认不自动注入；如需在支持 MCP Apps 的对话客户端呼出视图，可在 `Settings -> MCP servers` 手动添加 `evolve kb mcp`。

---

## 架构设计与本地开发

### 架构设计

- **零源码 Vendor 与零外部依赖**：本仓仅保留轻量 Orca 插件外壳（`orca-plugin.json`、`src/protocol.ts`、`src/worker.ts`、`src/remote-transport.ts`、`src/panel/**`、`panel.html`、`reader.html`），不拷贝 `self-evolving-workflow` 源码，不打包原生二进制（`@colbymchenry/codegraph`、`@node-rs/jieba`），安装无需 `npm install`。
- **可信 Worker 代理（`src/worker.ts` & `src/remote-transport.ts`）**：
  - 拉起本机或远程已安装的 `evolve` CLI，并通过环境变量或 stdin 注入 48 位随机 hex `EVOLVE_PANEL_TOKEN`（不写盘、不进命令行参数）。
  - 经由 Orca `plugin.request` / `panels.post` 桥接转发白名单 `/api/v1/*` 请求与 SSE 事件（`agent`、`mutation`），内置文件指纹 GET 缓存、并发去重与按域失效机制。
  - 提供白名单同步/异步 CLI 动作通道（`panel.runAction` / `panel.startAction`）、Orca Agent 与终端控制 RPC 及只读文本翻译 RPC。
- **隔离帧单文件面板（`src/panel/` → `panel.html` & `reader.html`）**：源码按职责模块化组织，通过零依赖 `node scripts/build-panel.mjs` 编译为单文件全内联 HTML，完全满足 Orca 断网隔离帧约束（零外链脚本/样式、零直接 `fetch()`/`EventSource`、纯内联 SVG）。

### 目录结构

```text
├── orca-plugin.json                # Orca Manifest v2 清单
├── panel.html                      # 编译产出的单文件内联面板（由 src/panel/ 构建）
├── reader.html                     # 编译产出的宽屏 Markdown 自定义阅读器
├── src/
│   ├── protocol.ts                 # Panel <-> Worker RPC 与事件契约
│   ├── worker.ts                   # Worker 代理、连接池、CLI 执行器与缓存层
│   ├── remote-transport.ts         # SSH 隧道、WSL 与零 SSH Orca 终端桥接传输层
│   ├── worker.test.ts              # Worker 与 VM 面板回归测试集
│   ├── remote-transport.test.ts    # 远程传输与终端桥接测试集
│   └── panel/
│       ├── template.html           # 面板 HTML 骨架与弹窗容器
│       ├── main.js                 # 启动与生命周期入口
│       ├── core/                   # i18n、状态、统一控件、能力矩阵、API、导航、图表、命令栏、任务、Agent 启动器
│       ├── tabs/                   # triage、kb、telemetry、sessions、codegraph、doctor 六大视图
│       └── styles/                 # base.css、components.css、widgets.css（--orca-* 主题变量）
├── scripts/
│   ├── build-panel.mjs             # 零依赖构建器 + vm.Script 语法校验
│   ├── check-upstream-sync.mjs     # 上游 CLI/API 契约漂移检测脚本
│   ├── release.mjs                 # SemVer 升版、发版预检与 Changelog 提取工具
│   └── sync-dev-runtime.ps1        # Windows 本地 Orca 运行时同步与热重载脚本
└── docs/
    ├── guide.md / guide.en.md      # 完整中英文使用与开发指南
    └── images/                     # 双语功能展示截图（en/ 与 zh-CN/）
```

### 常用开发命令

```sh
git config core.hooksPath .githooks     # 提交前自动重建并暂存 panel.html / reader.html
node scripts/build-panel.mjs            # 从 src/panel/ 源码编译 panel.html 与 reader.html
node scripts/build-panel.mjs --check    # 校验产物与源码同步
node scripts/release.mjs --check        # 校验清单、面板同步、Changelog 与 Git 符号链接
orca plugin validate .
orca plugin check .
orca plugin test .
```

Windows 下同步并热重载至本机 Orca 独立开发运行目录（注意不要直接把含 `.evolve/` 的源码仓加入 `devPluginPaths`，以免 SQLite WAL 写入触发循环热重载）：

```powershell
.\scripts\sync-dev-runtime.ps1 -Reload
```

如需指向本地源码版 `self-evolving-workflow`，可在 **Settings -> Plugins -> Evolve Studio -> Evolve CLI command** 中填入：

```text
node /path/to/self-evolving-workflow/dist/workflow-cli.js
```

---

## 版本管理与发布

Orca 插件在 `orca-plugin.json` 中遵循 SemVer，并与 **不可变** 的 `vX.Y.Z` Git 标签绑定（切勿强推或覆盖已发布标签）：

```sh
node scripts/release.mjs --bump minor               # 或 patch | major | X.Y.Z
# 在 CHANGELOG.md 对应版本章节下补充变更说明
node scripts/release.mjs --check --tag v0.6.0
orca plugin validate .
orca plugin release-entry .
orca plugin test .
git commit -am "chore(release): v0.6.0"
git tag v0.6.0
git push origin main v0.6.0
```

推送 `v*.*.*` 标签后会自动触发 [`.github/workflows/release.yml`](../.github/workflows/release.yml)，校验标签与 `orca-plugin.json`、`panel.html`、`CHANGELOG.md` 一致性并发布 GitHub Release。
