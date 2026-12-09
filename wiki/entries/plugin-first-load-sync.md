---
title: Orca local.evolve 插件首次加载流程
mode: reference
status: active
scope:
  - project
categories:
  - coding
  - debug
confidence: high
promoted_from:
  - memory:f54aaaa5dc2dd21a238b8577d08038bf85f59a0e3f098fa0fe3d6b966e3873e7
sources:
  - memory:f54aaaa5dc2dd21a238b8577d08038bf85f59a0e3f098fa0fe3d6b966e3873e7
type: other
---

## 首次加载
1. 先运行 `.\scripts\sync-dev-runtime.ps1` 生成干净运行目录。
2. 再执行 `orca plugin dev load C:\Users\Zhaojinglin\orca\.plugin-runtime\evolve-orca`。
3. 该插件属于带 Node.js worker 的 `trusted-worker`，首次加载会返回 `approval_required`；复制命令并追加 `--approve <fingerprint>` 再次执行。
4. 持续开发使用 `orca plugin dev watch <目录>`，通过 `orca plugin logs local.evolve` 查看日志。

## 相关条目

- [[entry-20b81f3571]] — 插件开发联调与协议手册
