---
title: Evolve Orca 工作区临时文件约束（workspaceScratchGuardrail）
mode: constraint
status: active
scope:
  - project
categories:
  - arch
  - coding
confidence: high
promoted_from:
  - memory:0995d16926b40f5d8971fa99f677fe4fb8c61e4c4fb9cc77a027b4f712363ac3
sources:
  - memory:0995d16926b40f5d8971fa99f677fe4fb8c61e4c4fb9cc77a027b4f712363ac3
type: other
---

## 约束
- 严禁在项目仓库根目录创建 `.tmp-*`、`.gov/` 等临时目录或中间文件。
- 导出 JSON、跑统计脚本、写 `evolve kb propose` 临时草案时，一律放到系统临时目录（`$env:TEMP` / `/tmp`）或已被 `.gitignore` 忽略的 `.evolve/tmp/`，结束后清理。

## 已接入位置
- `triage.js` 的单条/批量冲突裁决、提炼候选分流、待处理提醒、综合治理提示词。
- `telemetry.js` 的单 Lint 修复与多范围健康整理提示词。

## 验证
- 40 条单测全部通过。

## 相关条目

- [[entry-22936d9616]] — 插件架构与平台硬约束
