---
title: mise/hook 稳定路径解析与 Windows 子进程树终止
mode: reference
status: active
scope:
  - project
categories:
  - debug
  - arch
keywords:
  - mise
  - hook
  - symlink
  - latest
  - global
  - taskkill
  - worker
  - windows
  - stable-path
sources:
  - evolve-orca@e287086:src/worker.ts
---

2026-12-10 补记（证据：closeout fe9446d3c0ab / session e11a08e2；evolve-orca 侧符号在 evolve-orca@e287086 核实；解析器规则属上游 self-evolving-workflow memory-config.js 语境）。

## 问题链
- Node CLI 用 `fileURLToPath(new URL('./entry.js', import.meta.url))` 生成持久配置路径（hooks/shims/cron）时，结果会穿透所有 symlink/junction 落到真实哈希版本目录；mise 升级后 `latest` junction 指向新版本，但 hooks.json 仍留旧哈希路径 → 以旧版本运行。这是工具路径生成逻辑的代码级缺陷，不是用户配置错误。
- mise 对 URL tarball 包（GitHub release .tgz）以包 SHA-256 命名版本目录并选字典序最大者；哈希不单调 → 旧目录（如 `93bec760…`）可能字典序压过新目录（`1b50c5ff…`），`latest` 升级后不更新。`global` symlink 跟随 config.toml 活动版本、可靠更新 → 以 `global` 为权威路径参照，勿信 `latest`。
- 实证诊断法：并存两个哈希目录时比对 symlink 时间戳、经 shim 与直连路径分别跑 `evolve --version`、核对进程 cmdline 与包哈希，找出运行进程实际解析到哪条路径。

## 稳定路径解析器（三层）
1. 虚拟存储折叠：pnpm `.pnpm/<pkg>@<ver>/`、mise `installs/<tool>/<ver>/` 折回外层 `node_modules` / `latest`。
2. 声明式规则表：mise→`latest`、Scoop→`current`、Homebrew→`/opt/<pkg>`、fnm→`aliases/default`、nvm→`current`、nvm-windows→`NVM_SYMLINK`。
3. 回退精确 `realEntry`。
采纳条件：`existsSync(candidate)` 且 `realpathSync(candidate) === realpathSync(realEntry)`；检测过程禁止调用外部 CLI（which、mise where）。mise 托管包优先 `global` 于 `latest`：`latest` 的 realpath 与当前活动版本不符时落到 `global`。对 mise 管理的 stable 路径 `.../installs/<tool>/latest/node_modules/<pkg>/dist/<entry>` 可自动跟随升级。

## 升级与运维检查
- mise 升级 URL tarball 包必须 `mise upgrade --prune` 立即删旧哈希目录，否则旧目录留存最长 24 小时并阻塞 `latest` 更新；此规则应固化进 lint/test。
- 每次 evolve/mise 升级后跑 `evolve kb doctor` 验证 `configuration_current: true`；false 则重新生成 hook 配置。lint/test 规则：hooks.json 全部路径要么含 `latest`（稳定），要么 realpath 匹配当前安装版本。
- Hook 入口用 `node <entry.js>`（latest 路径）而非 mise shims（evolve.exe/evolve.cmd）：Windows 钩子对 stdin/stdout 管道稳定性敏感，shim 链（evolve.exe → mise → cmd.exe → evolve.cmd → node.exe）额外进程层可能缓冲/吞掉 stdin JSON 事件。

## Windows 子进程树终止
- 停止后端时 `child.kill()` 只杀外层 cmd.exe 包装进程，内层 node.exe 存活 → 每次重启/重载累积孤儿进程（实测 15 个 `kb ui` 进程中 14 个孤儿化）。
- 复用现有 `terminateChildTree`（`taskkill /PID <pid> /T /F`，evolve-orca@e287086 src/worker.ts 在案），勿新写逻辑；适用一切 Windows 停止/重启后端子进程路径。
- retry job 全部卡 pending 时的全链路排查：前端 API 调用 → 后端服务方法（是否只重置状态而不触发 worker）→ worker 启动逻辑；对比 retry API 路径与 CLI retry 路径找缺失的 worker-launch 调用。

## 相关条目
- [[entry-20b81f3571]] — 手册 §五「Windows CLI 解析与 401」含 mise prune 速查
