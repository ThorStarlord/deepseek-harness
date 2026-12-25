---
description: "基于透明的 .agents/memory.md 存储、步骤前预取与模型工具的工作区级记忆。"
kind: "package-bundle"
---

# @deepseek-ai/dsh-memory

[English](README.md) | 中文

## 概述

`dsh-memory` 在 `.agents/memory.md` 中保存简洁、透明的 workspace 记忆。它会在 `agent/pre-step` 时为非平凡提示词自动预取相关条目，并注册 `memory_remember`、`memory_recall`、`memory_forget` 与 `/memory` 命令。记忆仅保存在当前工作区，不需要数据库或外部服务。

## 目录

- [使用本包](#use-this-package)
- [了解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与暂缓工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

### 安装到配置档

将此 bundle 安装到配置档，例如通过插件页面，或运行 `dsh plugin --profile <name> add @deepseek-ai/dsh-memory`。该 bundle 会插入一条 `memory` 行，挂载 `ctx.memory`、它的生命周期监听器、记忆工具与 `/memory`。移除该 bundle 会移除这些贡献。

挂载该行需要 `commands` 和 `tools` 服务。

### 功能

`memory_remember` 把简洁事实存储到 `.agents/memory.md`，可选记录 kebab-case id、标签、更新时间与调用会话 id。`memory_recall` 按 id、标签与内容词元搜索条目；`memory_forget` 按 id 删除一条目。`/memory` 命令提供 `list`、`search <query>` 和 `forget <id>`。

在 `agent/pre-step` 时，非平凡提示词会与已存记忆进行词法匹配。匹配到的条目会以一条来源类型为 `memory` 的用户消息追加到该步骤认领的消息中；简短致谢、空提示词与 `/commands` 会被跳过。

### 配置

`memoryFile` 默认为 `.agents/memory.md`，`prefetchEnabled` 为 `true`，`maxPrefetchItems` 为 5，`maxPrefetchChars` 为 2000，`maxEntries` 为 200。生成的[配置目录](../../../docs/config-catalog.zh.md)列出可用字段与约束。

```yaml
- insert:
    - id: memory
      name: '@deepseek-ai/dsh-memory'
      config: {}
```

-----

<a id="understand-the-implementation"></a>
## 了解实现

<details>
<summary>实现内部细节 — 点击展开</summary>

bundle patch 会插入 `memory` 行。函数插件注册 `MemoryService`、`memory_remember`、`memory_recall`、`memory_forget` 工具、`agent/pre-step` 预取监听器与 `/memory`。条目以可读的 Markdown 小节存储，包含 id、标签、更新时间、可选会话 id 与内容。

### 源码地图

| 文件 | 作用 |
|---|---|
| [`src/index.ts`](src/index.ts) | 插件入口、配置模式、服务、工具、步骤前监听器与 `/memory` 命令 |
| [`src/store.ts`](src/store.ts) | Markdown 文件存储、词法搜索、预取格式化与提示词过滤 |
| [`src/types.ts`](src/types.ts) | 条目、匹配、召回状态与配置类型 |

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

阅读这些页面了解本包使用的 harness 接口。

- [架构概览](../../../docs/architecture.zh.md) — 插件组合模型。
- [Cordis 入门](../../../docs/cordis-primer.zh.md) — 服务、事件与命令。
- [实验性包](../README.zh.md) — 本包组中的其他包。

-----

<a id="model-experience"></a>
## 模型体验

### 自动记忆预取

#### 模型看到的内容

当非平凡提示词出现词法匹配时，下一个模型请求会增加一条来源类型为 `memory`、带 `count`/`ids` 元数据的用户角色消息。消息以 `[Memory recall: N entry]`（单条）或 `entries` 开头，并列出匹配的 id、标签（如有）与内容。平凡提示词与斜杠命令不会收到此消息。

#### Token 影响

一次预取最多考虑 `maxPrefetchItems` 个条目（默认 5），格式化文本受 `maxPrefetchChars`（默认 2000）限制。该消息属于下一次请求；记忆召回不会发起单独的 LLM 请求。

#### KV 缓存影响

注入的消息会追加到该步骤认领的消息中，因此相对于未预取的对话会改变请求前缀。不同查询可能预取不同条目，因此不保证跨请求的缓存复用。

## 已知限制与暂缓工作

<a id="known-limitations-and-deferred-work"></a>

- **仅词法召回** — 匹配是确定性的词元、id 与标签评分；没有共享词元的改写不会匹配，也不提供语义搜索。
- **工作区本地存储** — 条目位于单个工作区的 `.agents/memory.md` 中，不会跨工作区共享。
- **预取过滤** — 自动预取会跳过空白或确认性提示词，以及任何以 `/` 开头的文本；它也只对具有工作区 cwd 的非子代理会话运行。
- **等待预取** — 文件读取与匹配在 `agent/pre-step` 内运行；文件系统失败会记录日志，步骤在没有记忆上下文的情况下继续。
- **最后写入生效的文件存储** — 并发的记住或忘记操作可能相互覆盖；没有锁或合并协议。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文 — 点击展开</summary>

无。

</details>
