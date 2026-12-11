---
title: Markdown 阅读器 customEditor 与路径安全
mode: reference
status: active
scope:
  - project
categories:
  - coding
  - arch
keywords:
  - markdown
  - customEditor
  - evolve-md
  - iframe
  - preview
  - 路径安全
  - 相对链接
sources:
  - evolve-orca@e287086:src/panel/core/markdown.js
type: other
promoted_from:
  - cf2b5fe0b0f9fc1e0347480998565b141ac71afac82999c1cc407a4707967c48
  - a76d38967fc7a2538b53c0da3bafa41225013c3a747a17a03409d9db4dd41928
---

2026-12-10 补记（证据：closeout a024b09a1903 / session b68584bc；normalizeOpenFilePath、resolveSafePreviewFilePath、markdown.js 在 evolve-orca@e287086 在案）。

## 平台边界
- ui:"html" 面板运行在 sandboxed iframe（隔离帧），DOM 无法突破边界；Host API 1.10 无全屏 overlay/浮动窗口 API → 侧边栏太窄的宽屏阅读体验必须走 customEditors 在 Orca 主工作区打开。
- `editor.open` 只接受 `{workspaceId, path}`，不能指定编辑器 ID；customEditors 按扩展名绑定 → 绑定 `.md` 会劫持全部 markdown 文件，必须用专用扩展名（`.evolve-md`）。
- 多处需要同一 Markdown 渲染（sessions、知识库详情、独立阅读器）时，把解析器抽为共享模块 `src/panel/core/markdown.js` 供全部消费方 import；项目特性（Wiki 双向链接）加在共享模块上。

## 路径安全（worker 侧 normalizeOpenFilePath）
接受用户供给路径（绝对、file://、相对）的文件打开/跳转功能：(1) 解码 `file:///` URI；(2) 剥 `#L...` 行号锚点；(3) 相对路径对当前工作区根与 `.evolve/runs/<sessionId>/<runId>/` 目录解析；(4) 校验解析结果存在于工作区内；(5) 拒绝越界路径。单测覆盖工作区边界、项目文件与 `.evolve/runs/` 工件有效解析、不存在或越界路径的优雅报错。
预览文件约束：`resolveSafePreviewFilePath` 强制预览文件限于 `.evolve/.preview/*.evolve-md`（单层目录），任何解析出界的路径拒绝；路径遍历攻击单测验证。

## 相对链接解析顺序（用户决定，禁跨 run 扫描）
锚定原 MD 文件真实路径的严格确定性顺序：(1) 会话工件库按逻辑目录规范化匹配密封工件；(2) 相对 dirname(原 MD basePath) 解析；(3) 回退工作区根。禁止跨 run 目录扫描（glob `run-*/` 猜属主）与以 `.evolve/.preview/` 临时壳作解析基——run 身份必须由原 MD 文件路径决定（`.evolve/runs/<sessionId>/...`）。原始 MD 真路径作为 basePath 贯穿全部调用点（侧栏弹框、主阅读器、KB 内联）。

## 协议白名单
Markdown 链接渲染白名单 http/https/mailto/file + 安全相对路径，显式拒绝 `javascript:` 等危险协议；单测断言拒绝 javascript: URI、接受安全协议与工作区相对路径。

## 预览临时文件三层清理
(1) `pagehide`/`beforeunload` 立即向 worker 发清理消息；(2) 心跳 15s 续租（标签页存活期间），35s 不活跃清扫兜底异常销毁；(3) `deactivate()` 对全部注册预览文件做完整清扫。Orca `deactivate()` 生命周期总等待限 2 秒 → 清理必须异步并行 + 短超时（250ms），避免慢盘、WSL 跨文件系统挂载或 Defender 锁文件时阻塞卸载/重载。单测覆盖正常删除、越界拒绝、心跳租约过期、deactivate 清扫；手动验证关全部阅读器标签后 `.evolve/.preview/` 为空。

## 渲染与工件一致性细则
- `.md-view code` 断词用 `word-break:normal` + `overflow-wrap:anywhere`；`break-all` 会在空间充足时也词中断路。
- 长关联列表（冲突链接、来源、修订历史）用原生 `<details>` 默认折叠，summary 行显示聚合计数；渲染前按 ID 去重、重复显示 xN。
- 新增工件（HTML/CSS/JS）必须登记 sync-dev-runtime.ps1 manifest 清单再 `-Reload` 同步热载；应有构建期/CI 检查比对 orca-plugin.json 声明工件清单与同步脚本文件清单，缺失即失败。
- 面板内 Markdown 弹层（报告/日志）：零依赖渲染器按 .md 扩展名或 frontmatter+语法启发式识别，输出 HTML 全量消毒；可选经用户配置的 LLM 端点多语翻译。

## 相关条目
- [[entry-20b81f3571]] — 手册 §四 UI 模式
- [[entry-22936d9616]] — 插件架构与平台硬约束（隔离帧、customEditor 注册）
- [[studio-ui-design-system]] — 面板 UI 设计系统与护栏
