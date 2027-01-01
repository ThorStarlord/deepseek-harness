---
description: "将 AGENTS.md 规则和技能建议暂存到 .agents/inbox/ 供审核。"
kind: "package-bundle"
---

# @deepseek-ai/dsh-continuous-docs

[English](README.md) | 中文

## 概述

`dsh-continuous-docs` 在已完成的轮次中寻找可能的用户纠正与失败，并让配置好的辅助模型路由把可长期保留的经验整理为 `AGENTS.md` 规则或技能建议。建议以 Markdown 文件形式存放在 `.agents/inbox/`；只有运行 `/inbox apply <id>` 或 `/inbox dismiss <id>` 才会处理它们。自动捕获会为可能的纠正或失败新增一次模型请求，且不会让轮次等待该请求。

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

当你希望获得可审核的文档和技能建议，但不允许模型自动修改指令文件时，挂载本插件。

### 命令

- `/inbox` 或 `/inbox list` 列出当前会话工作区中待处理的建议。
- `/inbox capture` 立即对当前会话运行提取，无需等待自动触发。
- `/inbox apply <id>` 将 `doc-rule` 追加到目标文件，或将 `skill` 写入目标路径，然后删除该建议。
- `/inbox dismiss <id>` 删除待处理的建议，不改动其目标文件。

### 自动捕获

`autoCapture` 默认启用。启用时，插件为普通（非子代理）会话监听 `agent/turn-stopping`，为该会话排队捕获工作，并检查近期用户与助手消息中的纠正线索以及工具或轮次失败。对于候选项，插件通过 `auxiliary-model` 路由发送候选摘录、受大小限制的 `AGENTS.md` 与 `AGENTS.local.md` 内容、技能名称与触发原因。显式设置 `provider` 和 `model` 会覆盖该路由。自动提取在后台运行，轮次完成不等待它。提取失败只记录日志，不会让轮次失败。禁用 `autoCapture` 会停止这些自动请求；显式运行 `/inbox capture` 仍会发送摘录。

### 配置

`inboxDir` 默认为 `.agents/inbox`，`maxExcerptMessages` 为 8，`maxMessageChars` 为 1500，`maxDocChars` 为 24000，`autoCapture` 为 `true`。不设置 `provider` 和 `model` 时，提取使用 `auxiliary-model` 路由；辅助模型不可用或未配置时回退到会话当前模型；显式设置会覆盖路由。生成的[配置目录](../../../docs/config-catalog.zh.md)列出可用字段与约束。

```yaml
- id: continuous-docs
  name: '@deepseek-ai/dsh-continuous-docs'
  config:
    autoCapture: true
```

本包还声明了用于配置档安装的 bundle patch；安装该 bundle 会插入同一个 `continuous-docs` 行。

-----

<a id="understand-the-implementation"></a>
## 了解实现

<details>
<summary>实现内部细节 — 点击展开</summary>

插件注册 `continuousDocs` 服务与 `/inbox` 命令。服务接受 `manual`、`user-correction`、`tool-recovery` 和 `session-failure` 触发原因，读取近期会话事件，预筛选可能的纠正，让 LLM 返回一条经过校验的 JSON 建议，再通过基于文件的收件箱辅助函数保存结果。应用建议始终是明确的用户操作。

### 源码地图

| 文件 | 作用 |
|---|---|
| [`src/index.ts`](src/index.ts) | 插件入口、配置模式、服务、轮次监听器与 `/inbox` 命令 |
| [`src/extractor.ts`](src/extractor.ts) | 纠正预筛选、LLM 请求与响应校验 |
| [`src/inbox.ts`](src/inbox.ts) | 限于工作区的建议文件、应用、列表与删除操作 |
| [`src/types.ts`](src/types.ts) | 建议、提取与配置类型 |

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

阅读以下页面可了解本包使用的 harness 接口。

- [架构概览](../../../docs/architecture.zh.md) — 插件组合模型。
- [Cordis 入门](../../../docs/cordis-primer.zh.md) — 服务、事件与命令。
- [实验性包](README.zh.md) — 本包组中的其他包。

-----

<a id="model-experience"></a>
## 模型体验

### 纠正提取请求

#### 模型看到的内容

提取器接收 `EXTRACTOR_SYSTEM_PROMPT` 中的固定指令，以及一条用户消息；该消息包含触发原因、现有技能名称、工作区根目录 `AGENTS.md` 及其存在时的 `AGENTS.local.md` 合并截断为 `maxDocChars` 的内容，以及最多 `maxExcerptMessages` 条直接的用户和助手消息，每条截断为 `maxMessageChars`。合成的用户消息和工具消息不会包含在内。

#### Token 影响

候选轮次后可能跟随一次辅助请求，`/inbox capture` 会明确启动一次请求。默认情况下，摘录最多为八条各 1500 字符的消息，现有 `AGENTS.md` 与 `AGENTS.local.md` 内容合计最多为 24000 字符，另加提示词和元数据文本。主对话请求不会增加 Token。

#### KV 缓存影响

这是一次独立请求，不会修改主对话前缀。摘录会随轮次变化，因此不保证跨请求的缓存复用。

## 已知限制与暂缓工作

<a id="known-limitations-and-deferred-work"></a>

以下约束定义了第一版捕获流程。

- **后台捕获** — 自动提取在等待的轮次停止监听器之外运行，可能在后续轮次开始后才完成。每个会话的捕获按顺序排队，插件释放时会取消未完成的提取。
- **启发式触发** — 自动捕获要求较早的助手消息之后出现纠正线索词，可能漏掉改写后的表达，也可能检查并非纠正的内容。
- **依赖模型的提取** — 无效 JSON、缺少路由信息，或不受支持的提供方/模型不会生成建议。
- **不会自动应用** — 在运行 `/inbox apply <id>` 前，建议不会修改指令文件或技能文件。
- **会话范围** — 自动捕获使用近期会话文本，不观察外部编辑或其他 hook 来源。
- **仅根指令文档** — 重复检查只读取受大小限制的工作区根目录 `AGENTS.md` 和 `AGENTS.local.md`，不包含包级指令或其他文档。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文 — 点击展开</summary>

无。

</details>
