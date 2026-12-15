---
title: 远程工作区切换与桥接重连排查
mode: reference
status: active
scope:
  - project
categories:
  - debug
  - coding
keywords:
  - 远程工作区
  - LAN
  - SSH
  - 终端桥接
  - 重连
sources:
  - candidate:0f97ccb904c8ad4342d666c59db7da4bd5a1f42331a84b15fb22b988c0187536:03b6c9b113eb00b3351ae1ba021f7181b718b366e3ad4fdca9e267f969eefbd8
  - candidate:0f97ccb904c8ad4342d666c59db7da4bd5a1f42331a84b15fb22b988c0187536:0d275c1d1a0df4ea247c7adbc7d2125e444341a988d5df6b20c094112926348a
  - candidate:0f97ccb904c8ad4342d666c59db7da4bd5a1f42331a84b15fb22b988c0187536:2ba58a98008ded383a966c3163b07e3c0fe754bb6b1697e0a816eb09c8028f17
  - candidate:0f97ccb904c8ad4342d666c59db7da4bd5a1f42331a84b15fb22b988c0187536:63b13ca7fc4b37ab565b5fee872c4be2d7715f85b050ed1f19e70488a73959f2
  - candidate:0f97ccb904c8ad4342d666c59db7da4bd5a1f42331a84b15fb22b988c0187536:b0c3c463bf4cc05ec9026fa7928e6bf503843a47b0cbc2353820f535ec43a3e6
  - candidate:358b2115384fcbee8d11f44811fcb01b11ebe07c09609af32d496b948f96027f:d4b506514f02f37b1a128ac567fee80aafdc5987571b3e32644c59853f4b7088
  - candidate:84f1e91c6e13688f2dcb7a232ab018eeed4ef6459ba3a5998e93edf77d743cc8:1139a77791dcdea7b4a25fd5d8afa0162b4ee6bef64c1beb6061daff744adc3d
  - candidate:84f1e91c6e13688f2dcb7a232ab018eeed4ef6459ba3a5998e93edf77d743cc8:36a3f7d196c3d174c7df3c1d579165f3592f6f59917f134eac6ee59db1e2aa70
  - candidate:9e51470677a36fe6cfa997e2dec19c7a2d39ea0a4f4c621618819926c738af7a:633603ebf7f6e94458325a348ea96105449fa3b04442461a1df75a63402ce680
  - candidate:9e51470677a36fe6cfa997e2dec19c7a2d39ea0a4f4c621618819926c738af7a:64ae44be950ec78f167bcb155784e74ae3b8284ca2169a30f5f54d9a9c592f4a
  - candidate:abbb83fae13f0e4b8e5fc45728369b4e3857f5857520de6c2b48c8ae42230eeb:6818fee56d50c12fc2e6b3f112adf3a93f2d68436ba2a48410e5d2bbcfba727b
  - candidate:fa32f0cc64e37eb22e6e56583353a5f1a15394f4546089dd5d1690a73404be92:d9309053a7de7b1aafeb2601d74e743f455a64f48b2a9618eb39e8081c262dfb
  - evolve-orca@967e82b:docs/guide.md
  - evolve-orca@967e82b:src/remote-transport.test.ts
  - evolve-orca@967e82b:src/terminals.test.ts
  - evolve-orca@967e82b:src/worker.test.ts
  - receipt:evolve-orca:3bf383d25c7dcbc136a3e15462f0a176c8dbb8428da7f02cb608d390989e1757#memory:a8a81fa2-4a3f-471c-9d4a-17d78929a25b@1
  - receipt:evolve-orca:3bf383d25c7dcbc136a3e15462f0a176c8dbb8428da7f02cb608d390989e1757#run-001:outcome
---

2026-12-15 整理，代码基线 `evolve-orca@967e82b`。

## 确认当前工作区

切换本地与远程项目时，先等宿主确认工作区归属，再查询终端和工具。上下文缺失、路径不匹配和远程依赖缺失要分别处理。Windows 路径比较兼容两种分隔符，但不能把其他项目当成当前项目。旧工作区的迟到响应不应改变新工作区。

## 连接和重连

1. 默认自动模式依次考虑 SSH 隧道、局域网直连与终端转发。保留终端回退和原有敏感配置通道，区分连接失败与工具未安装。
2. 缓存命中时，同一批读取可能同时带回 `BOOT` 与 `READY` 或 `ERR`。收到启动消息后仍要处理本批剩余帧，避免等待已经到达的结果。
3. 按客户端隔离桥接状态。后台已接管的连接可以在同一远端复用，业务请求仍需按当前项目定位。用 A → B → A、关闭启动终端后重连、切换失败恢复和空闲回收分别验证。

连接模式见 `docs/guide.md` 的远程工作区连接机制，宿主约束见 [[entry-22936d9616]]。
