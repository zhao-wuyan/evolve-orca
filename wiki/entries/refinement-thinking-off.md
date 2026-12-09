---
title: 知识提炼模型推理强度设置建议
mode: reference
status: active
scope:
  - project
categories:
  - coding
  - debug
confidence: high
promoted_from:
  - memory:f6a5844b8a0bbad2f765b56559df90c5149a0712f3c98a28dcee20f83c365d1f
sources:
  - memory:f6a5844b8a0bbad2f765b56559df90c5149a0712f3c98a28dcee20f83c365d1f
type: other
---

## 结论
知识提炼（结构化 JSON 抽取）时，提炼模型强烈建议关闭思考（推理强度设为 `none` 或 `默认不覆盖`）。

## 原因
- 前一次 `ew-full-workbench`（24 条证据）从 23:20:01 跑到 23:24:01，卡满 240 秒撞上 Evolve 模型超时（`The operation was aborted due to timeout`）。
- 知识提炼是结构化 JSON 抽取任务，开 `推理强度: medium` 会生成超长思考链、耗时翻 3–5 倍；部分本地 OpenAI 兼容代理（`127.0.0.1:3425`）对 `reasoning_effort` 参数支持不佳，容易一直挂起直到超时。

## 操作
- 「配置 → 外部模型配置 → 高级参数」→ 推理强度改 `none` 或 `默认不覆盖` → 保存 → 「测试连通」确认几秒内返回 → 「全部提炼」。

## 补充
- Orca 对单次 `plugin.request` 有硬上限 `timeoutMs <= 120000`（2 分钟），同步等待的 CLI 动作目前设 110s；批量提炼如需跑 3–5 分钟，应改成 worker 异步后台拉起 + 推流到「任务」抽屉，绕过 120s 限制。

## 相关条目

- [[entry-20b81f3571]] — 插件开发联调与协议手册
