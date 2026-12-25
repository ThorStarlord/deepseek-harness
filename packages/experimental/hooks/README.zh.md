---
description: "从 .agents/hooks.yml 读取声明式工作区钩子，用于注入技能、捕获文档或按周期性计划运行。"
kind: "package-bundle"
---

# @deepseek-ai/dsh-hooks

[English](README.md) | 中文

## 概述

`dsh-hooks` 安装一个配置档层，从 `<workspace>/.agents/hooks.yml` 读取声明式规则。匹配生命周期事件或周期性计划时，它可以把已加载的技能注入智能体的模型输入，或请求已安装的持续文档服务起草建议。规则可匹配轮次文本或工具结果，并支持每轮、每会话和冷却限制。`/hooks list` 显示已加载规则，`/hooks reload` 重新读取文件。自动评估本身不新增模型请求；注入的技能内容会消耗模型 Token。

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

将 bundle 安装到配置档，例如通过插件页面或 `dsh plugin --profile <name> add @deepseek-ai/dsh-hooks`。bundle 会插入一个 `hooks` 行，挂载 `ctx.hooks`、其生命周期监听器与 `/hooks`。移除 bundle 会移除这些贡献。

### 编写钩子规则

在工作区根目录创建 `.agents/hooks.yml`。会话首次在该工作区评估钩子时会读取此文件。

```yaml
version: 1
hooks:
  - id: inject-doc-skill
    on: agent/pre-step
    match:
      userMessagePattern: "\\bdsh[- ]doc\\b"
    oncePerSession: true
    action:
      type: inject-skill
      skill: dsh-doc
```

每条规则都有唯一的 `id`、`on` 事件、可选的 `match` 字段、调度字段和 `action`。`userMessagePattern` 是不区分大小写的正则表达式。在 `tools/post-execute` 上，可用 `tool`、`pathPrefix`、`succeeded` 和 `minPriorFailuresInTurn` 选择工具调用。`oncePerTurn` 默认为 `true`，`oncePerSession` 默认为 `false`，`includeSubagents` 默认为 `false`，`enabled` 默认为 `true`；`cooldownMs` 设置可选的每会话最短间隔。`inject-skill` 需要技能名称。挂载了 `continuousDocs` 服务时可用 `capture-docs`，否则记录警告；它会转发受支持的 `trigger`（`manual`、`user-correction` 或 `tool-recovery`），缺省为 `manual`。

### 调度周期性钩子

设置 `on: schedule`，并按 Schedule 服务的词汇提供周期性时间对象。加载器支持 `every`、`daily`、`weekly` 和 `cron` 类型；`after`、`at` 和 `rrule` 会被拒绝。

```yaml
- id: periodic-doc-check
  on: schedule
  schedule:
    kind: every
    every_seconds: 300
  action:
    type: inject-skill
    skill: dsh-doc
```

schedule 规则必须省略 `match`。加载规则时，插件会为每条启用的规则创建标题为 `Hook: <id>` 的 Schedule 任务：当调用会话属于工作区时，以该工作区中的一个单次新建会话为目标；否则以工作区目录中一个未分组会话为目标。该任务投递带有工作区和规则标记的提示词；`agent/pre-step` 识别该投递并调用规则的动作。必须挂载 Schedule 服务，否则插件会记录警告并跳过 schedule 规则。加载变更后的规则文件或运行 `/hooks reload` 会替换钩子拥有的 Schedule 任务，插件卸载会删除这些任务。已禁用的 schedule 规则不会注册。

### 命令与配置

`/hooks list` 报告已加载规则的 ID、启用状态、事件和动作类型。`/hooks reload` 清除当前工作区的缓存规则并重新读取文件。插件接受 `hooksFile`（默认 `.agents/hooks.yml`）、`maxHooksPerTurn`（默认 `5`）和 `enabled`（默认 `true`）；生成的[配置目录](../../../docs/config-catalog.zh.md)列出权威字段与约束。

-----

<a id="understand-the-implementation"></a>
## 了解实现

<details>
<summary>实现内部细节 — 点击展开</summary>

加载器将 YAML 校验并规范化为规则，再按工作区缓存。匹配器针对事件上下文测试单条规则；内存跟踪器负责轮次、会话、冷却和每轮上限。`agent/pre-step` 评估为拟议步骤认领的消息，`tools/post-execute` 在不改变下游决定的情况下评估规范化工具结果，`agent/turn-stopping` 评估会话日志中最新的用户消息。`inject-skill` 动作成功时，会以智能体作用域调用 `ctx.skills.get()`，并构造一条带有技能正文和 `hooks` 来源的用户消息；在 `agent/pre-step` 中匹配的规则会把该消息追加到下游的 enter 决定，其他事件则调用 `agent.inject()` 留给下一个获准步骤。schedule 规则会为每条规则的一个预留会话注册持久 Schedule 任务。Schedule 服务投递带标记的提示词时，`agent/pre-step` 评估匹配的 schedule 规则。

### 源码地图

| 文件 | 作用 |
|---|---|
| [`src/index.ts`](src/index.ts) | 服务、生命周期监听器、技能注入、计划投递与 `/hooks` 命令 |
| [`src/loader.ts`](src/loader.ts) | YAML 解析、schedule 时间校验与工作区路径限制 |
| [`src/matcher.ts`](src/matcher.ts) | 规则匹配与执行去重 |
| [`src/types.ts`](src/types.ts) | 规则、动作、schedule、事件上下文与配置类型 |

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

### 钩子技能注入

#### 模型看到的内容

`inject-skill` 规则在 `agent/pre-step` 中匹配时，其用户角色消息会追加到该步骤认领的消息中，因此模型会在同一请求中看到它。由 `tools/post-execute` 或 `agent/turn-stopping` 触发的规则改用 `agent.inject()`，消息会出现在下一个获准步骤。消息来源类型为 `hooks`；其文本说明被激活的规则和技能，在有可用路径时给出技能基础目录，随后包含 `ctx.skills.get()` 返回的技能正文。

#### Token 影响

此动作不会自行发起模型请求。pre-step 匹配时，注入的技能正文会添加到当前请求；其他情况下添加到下一次模型请求。`capture-docs` 动作委托给 `ctx.continuousDocs`，后者可能发起自己的提取请求。

#### KV 缓存影响

技能消息追加在既有对话前缀之后，因此更早的前缀 Token 仍可复用。追加内容改变了请求后缀，不会从先前的请求中缓存。

### 计划钩子投递

#### 模型看到的内容

每个到期的计划任务会在其单次新建会话中，以来源类型为 `schedule` 的用户角色消息投递一条标记提示词。标记说明工作区和规则；`agent/pre-step` 用它来分派规则动作。`inject-skill` 动作随后把通常的钩子技能消息追加到该 pre-step 请求中。

#### Token 影响

计划标记提示词是模型可见的用户轮次，会消耗输入 Token。插件不会为分派新增单独模型请求；`capture-docs` 可能从该计划会话发起自己的提取请求。

#### KV 缓存影响

向同一个单次新建会话重复投递时，可复用该会话较早的前缀。新的标记提示词和注入技能会扩展请求后缀。

## 已知限制与暂缓工作

<a id="known-limitations-and-deferred-work"></a>

这些约束适用于声明式钩子实现。

- **规则文件缓存** — 规则按工作区缓存，直到运行 `/hooks reload` 或重载插件；不会监视 `.agents/hooks.yml` 的编辑。
- **内存去重** — 轮次计数、会话去重、冷却和失败计数会在主机重启或插件重载后重置。
- **步骤后注入时机** — 由 `tools/post-execute` 或 `agent/turn-stopping` 注入的技能会等待下一个获准步骤；它不能修改已经运行过的步骤。
- **可选服务集成** — `capture-docs` 需要已挂载的 `continuousDocs` 服务，schedule 规则需要已挂载的 `schedule` 服务；缺失服务会记录警告并跳过受影响的规则。
- **启发式工具匹配** — `pathPrefix` 会检查路径形式的字符串参数，而不是工具的完整文件系统效果。
- **支持的 schedule 时间** — schedule 规则只接受 `every`、`daily`、`weekly` 和 `cron` 时间对象；单次与 `rrule` 时间会被拒绝。
- **计划会话与任务** — 每条启用的 schedule 规则会预留一个单次新建会话，并在 Schedule 管理中以 `Hook: <id>` 显示；移除规则会删除任务，但已创建的会话仍留在工作区历史中。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文 — 点击展开</summary>

无。

</details>
