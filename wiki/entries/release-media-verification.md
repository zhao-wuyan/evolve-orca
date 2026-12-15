---
title: 发布附件与插件安装包的独立核验
mode: reference
status: active
scope:
  - project
categories:
  - debug
  - coding
keywords:
  - 演示视频
  - 发布附件
  - SHA-256
  - 安装体积
sources:
  - candidate:17956e4860b814ed3c72242f31b13fc84fa54fa161cfdb3c9053deb48db44a85:77c6f521e3c82834c620635038204a28d7e8dff053e73fb1f97b542a6ce6b664
  - evolve-orca@967e82b:.github/workflows/release.yml
  - evolve-orca@967e82b:scripts/release.mjs
  - receipt:evolve-orca:05d480dfda3ca10aa0492b7312a3dae35a0ece40f66d8438e072d31d8374aad7#run-001:outcome
---

2026-12-15 整理，代码基线 `evolve-orca@967e82b`。

正式发布仍按 [[entry-22936d9616]] 和 [[entry-20b81f3571]] 检查最终提交、版本标签、发布任务和产物。分别记录各平台的结果，单个平台通过不能证明其他平台通过。

大型演示视频可作为独立附件分发。检查插件安装体积时，确认视频原片没有进入插件包。验证附件时，从公开 README 的实际播放路径核对媒体响应、字节数与本地发布文件的 SHA-256。附件裸地址返回 404 时，先区分播放器实际使用的地址和附件展示地址。网页能打开也不足以证明媒体文件完整。

附件核验不包含改写提交历史或移动发布标签的授权。
