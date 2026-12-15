# Evolve Studio for Orca

<p align="center">
  <strong>简体中文</strong> · <a href="README.en.md">English</a> · <a href="docs/guide.md">完整文档</a>
</p>

<p align="center">
  <img alt="Version" src="https://img.shields.io/badge/version-v0.7.1-38bdf8?style=flat-square" />
  <img alt="Orca Engine" src="https://img.shields.io/badge/Orca-%3E%3D1.4.276-6366f1?style=flat-square" />
  <img alt="Zero Dependencies" src="https://img.shields.io/badge/dependencies-zero-22c55e?style=flat-square" />
  <img alt="License" src="https://img.shields.io/badge/license-MIT-94a3b8?style=flat-square" />
</p>

面向 [`self-evolving-workflow`](https://github.com/catlog22/self-evolving-workflow) 的 Orca 原生侧边栏工作台，零外部依赖，开箱即用，支持本机及远程 Paired Server / SSH / WSL 工作区自动连接。

## 功能演示

https://github.com/user-attachments/assets/7b82e978-9d3c-4402-85d5-2c4efc63fc63

中文解说 · 4 分 04 秒 · [下载原片（31 MB）](https://github.com/zhao-wuyan/evolve-orca/releases/download/v0.7.1/evolve-studio-zh-v5.mp4)

<details>
<summary>查看工作台全景图</summary>

![Evolve Studio 全景总览](docs/images/zh-CN/00-overview.png)

</details>

---

## 快速开始

**环境要求**：Orca `>= 1.4.276`，以及本机（或远程主机）已安装 [`self-evolving-workflow`](https://github.com/catlog22/self-evolving-workflow)（`evolve` CLI 在 `PATH` 中，或在插件设置 `evolveBin` 中指定）。

```sh
# 安装插件
orca plugin install zhao-wuyan/evolve-orca

# 更新至最新版本
orca plugin update zhao-wuyan.evolve
```

安装完成后，在 Orca 左侧选中任意本机或远程工作区，打开右侧 **Evolve Studio** 侧边栏面板即可自动连接使用（支持跨主机保活切换与连接方式自动记忆）。

---

## 功能一览

> *以下截图均由真实插件界面（`panel.html`）结合模拟数据直接渲染截取。*

| 模块 | 核心功能 | 界面预览 |
| --- | --- | --- |
| **待处理治理 & Agent 启动器** | 统一待审队列、红绿内联 Diff、候选分流、冲突并排比对，内置 Orca Agent 启动器一键拉起 Claude / Codex 裁决 | <img src="docs/images/zh-CN/01-triage-agent.png" width="380" alt="待处理治理与内置 Orca Agent 启动器" /> |
| **分层与模糊记忆知识库** | Wiki 与记忆统一检索（合并排序 / Context Gate）、`hot`/`warm`/`fuzzy`/`deep` 四层筛选、模糊聚簇下钻与血缘追踪 | <img src="docs/images/zh-CN/02-knowledge-base.png" width="380" alt="分层记忆与模糊聚簇知识库" /> |
| **健康度遥测 & 聚簇整理** | 新鲜度与命中率仪表盘、真实信号告警、冷记忆聚簇整理（预演/执行/强制折叠）、体检修复与多格式导出 | <img src="docs/images/zh-CN/03-telemetry-health.png" width="380" alt="知识健康度遥测与聚簇整理" /> |
| **多层级会话 & 产物阅读** | 工作流波次进度与跨 Worktree 识别、活跃 Orca 终端一键聚焦、宽屏 Markdown 阅读器与只读多语 LLM 翻译 | <img src="docs/images/zh-CN/04-sessions-artifacts.png" width="380" alt="多层级会话追踪与产物翻译预览" /> |
| **代码图谱 & `Cmd/Ctrl+K`** | 三列内联 SVG 调用链图谱（1–3 跳）一键跳转编辑器，以及跨知识库、代码符号与 Skill 动作的全局命令栏 | <img src="docs/images/zh-CN/05-codegraph-cmdk.png" width="380" alt="交互式代码图谱与跨源统一检索" /> |
| **环境诊断 & Skill 治理** | 动态 CLI 能力矩阵、密钥 `0o600` 只写保护、多宿主 Skill 链接检查与带冲突预检的安全更新 | <img src="docs/images/zh-CN/06-doctor-skills.png" width="380" alt="环境诊断、CLI 能力矩阵与 Skill 安全更新" /> |

此外还内置 **零配置远程工作区连接**（SSH 隧道 → 内网 LAN 直连 → 终端帧转发）、**后台任务抽屉** 与 **原生中英双语主题适配**。

---

## 更多文档

- [核心功能详解](docs/guide.md#核心功能详解)
- [远程工作区连接与全部插件设置](docs/guide.md#远程工作区连接与插件配置)
- [架构设计与本地开发联调](docs/guide.md#架构设计与本地开发)
- [版本管理与发布流程](docs/guide.md#版本管理与发布) · [更新日志](CHANGELOG.md)

## 开源协议

[MIT](orca-plugin.json)
