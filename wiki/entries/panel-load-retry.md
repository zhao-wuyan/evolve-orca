---
title: 面板大响应、失败缓存与手动重试
mode: reference
status: active
scope:
  - project
categories:
  - debug
  - coding
keywords:
  - 分段读取
  - 冲突详情
  - 手动重试
  - 首屏缓存
sources:
  - candidate:0910188f02342ab39bc774498bb1d13d2b694c28eb6542c7b3c86418e94151cf:befeebdb5beb9497939f276ac5d00ce329b3a65a68ee9162d40b71c1229eb47c
  - candidate:5cc5338c2b8bf5521e92dab31f88b56099d1f61cbd9e83f4f9124e04758920e6:f9c6b66f22d19136ad17d2b330874ae283da8b1c2b1f0e25726664a315a1c152
  - candidate:5cc5338c2b8bf5521e92dab31f88b56099d1f61cbd9e83f4f9124e04758920e6:fbbfdfc08f175acefb1820f4fdefd921a24f049091270a2edfc96474690a08fe
  - candidate:fa32f0cc64e37eb22e6e56583353a5f1a15394f4546089dd5d1690a73404be92:a0254c5a0f474aee26242452dcc5e07e8e025456751800f2d9c3278efdc151f4
  - evolve-orca@967e82b:src/media-view.test.ts
  - evolve-orca@967e82b:src/worker.test.ts
  - receipt:evolve-orca:e98b18f82c60955cd3134cf743c66fe0f43610918021daff224078f7d717c061#memory:effad140-e56c-489e-8835-947757caa2b8@1
  - receipt:evolve-orca:e98b18f82c60955cd3134cf743c66fe0f43610918021daff224078f7d717c061#run-001:outcome
---

2026-12-15 整理，代码基线 `evolve-orca@967e82b`。

## 首屏与大响应

面板重建后，可复用的启动数据由 Worker 按工作区保存。同一范围内合并重复请求，无依赖的读取可并行。响应超过单次传输预算时分段读取，按顺序收齐再展示。检查完整记录与最后一段，不能只看首屏出现时间。历史回放的 334 项是测试样本，不能作为固定分页大小。

## 冲突详情失败后反复请求

详情读取失败也要在当前工作区缓存这一次结果，避免每次渲染重新请求。手动重试只绕过所选条目的缓存，其他并行读取继续。切换工作区或替换缓存后，丢弃旧请求的迟到结果。

回归时分别观察首次失败、再次渲染、手动重试和跨工作区返回。此策略只针对详情读取。宿主重载期间的临时错误不应固化为远端不可用。

相关条目见 [[entry-20b81f3571]]。
