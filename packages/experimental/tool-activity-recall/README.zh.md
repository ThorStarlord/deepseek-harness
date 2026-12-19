---
description: "在唯一已保存 Activity 明确关联的精确 Workspace 根目录中搜索历史 Session。"
kind: "package-reference"
---

# @deepseek-ai/dsh-tool-activity-recall

[English](README.md) | 中文

## 概述

为模型提供一个显式的 Activity 范围历史会话召回工具。工具接受已保存的 Activity 标识，并要求调用 Session 与该 Activity 关联；每个关联 Workspace 都必须解析为精确的 `cwd` 根目录。默认情况下，查询中每个以空白分隔的词都必须出现在同一个匹配事件中；`exact_phrase` 要求这些词作为一个相邻短语出现。它绝不回退到调用者自己的工作区，也不会静默扩大普通会话搜索的范围。结果限定为这些根目录中、排除当前调用者后的历史 Session。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

在 `cordis.yml` 或预设组合中挂载此插件。它不是可安装的 bundle；Superagent Home 可选 bundle 会把它与通用会话查询工具一起挂载。

### 何时选择

当 Activity 记录是召回范围的权威来源，且调用者是它的关联 Session 之一时选择它。若需要普通同工作区搜索，或缺少 Activity 关联，则不要使用它；这些工作应使用单独的会话查询工具。工具会拒绝而不是猜测根目录。

### 最小配置

```yaml
- id: activity-recall
  name: '@deepseek-ai/dsh-tool-activity-recall'
  config:
    maxResults: 20
```

| 字段 | 默认值 | 含义 |
|---|---|---|
| `maxResults` | `20` | 单次调用返回的匹配 Session 上限，允许 `1` 到 `100`。 |

生成的[配置目录](../../../docs/config-catalog.zh.md)是已接受字段的完整来源。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内部细节 — 点击展开</summary>

调用者身份来自工具执行所用 Agent 的 Session。插件通过 `ctx.get` 可选读取 `homeActivityAssociations` 与 `workspaceRegistry`；服务缺失、Activity 未知、调用者未关联、Workspace 列表为空或 Workspace 无法解析，都会在任何搜索前拒绝整个调用。解析出的根目录会去重，并作为精确 `cwd` 过滤器传给会话查询服务。即使调用者自己的 Session 匹配查询，也会从返回命中中移除。

注册使用 `defineTool`，因此运行时会校验必需的字符串参数。空值由工具主体拒绝。工具默认传递会话查询的 `terms` 模式，并仅在 `exact_phrase` 为 true 时传递 `phrase` 模式。结果是一份文本报告，列出根目录以及最多 `maxResults` 条 Session 摘要。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [生成的工具目录](../../../docs/tool-catalog.zh.md#deepseek-aidsh-tool-activity-recall) — 精确的模型可见 schema。
- [Superagent Home 可选 bundle](../superagent-home/README.zh.md) — 将此工具与本地全文索引一起挂载的组合。
- [dsh-session-query](../../session-query/session-query/README.zh.md) — 搜索服务与游标模型。
- [dsh-session-query-sqlite](../../session-query/session-query-sqlite/README.zh.md) — 预设使用的全文后端。

-----

<a id="model-experience"></a>
## 模型体验

### 工具 schema

#### 模型看到什么

模型看到生成的 [`activity_session_search` schema](../../../docs/tool-catalog.zh.md#deepseek-aidsh-tool-activity-recall)。它包含必需的 `activity_id` 与 `query` 字符串，以及可选的 `exact_phrase` 布尔值；没有目标根目录、额外 Session 或回退参数。工具说明指出调用者关联要求、默认的每个词都须匹配模式，以及普通同工作区召回的直达路径。

#### 令牌影响

工具可见时，每次请求发送一份固定 schema。

#### KV Cache 影响

在工具可见性与 schema 不变时保持前缀稳定。

### 工具结果

#### 模型看到什么

每次成功调用输出一个纯文本块，以 `Activity-scoped session recall`、Activity 标识和所有已授权 Workspace 根目录开头。随后列出匹配 Session 的标识、精确 `cwd` 以及空白折叠后的最佳匹配片段，片段上限为 500 个字符。当服务返回继续游标时会出现结果上限句；不会暴露游标。调用者自己的 Session 会被省略。

#### 令牌影响

结果依赖数据，并在压缩前保留在已记录的工具历史中；`maxResults` 限制命中列表，但每个片段在 500 个字符之外还有限制。

#### KV Cache 影响

追加式结果文本位于可复用请求前缀之后，不会使更早的缓存条目失效。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **仅显式范围** — 未关联的调用者、未知 Activity、缺失服务或无法解析的关联 Workspace 都会拒绝调用；没有调用者工作区回退。
- **精确路径身份** — Workspace 权限使用精确 `cwd` 字符串；符号链接等价根目录不共享范围。
- **仅限有界搜索** — 工具返回匹配 Session，不提供事件读取或谱系追踪，也不暴露游标；细化查询以继续。默认词项必须出现在同一个匹配事件中；相邻匹配使用 `exact_phrase`。
- **实验性组合** — 工具随可选实验性 bundle 发布，不属于默认 Web 预设名册。

-----

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者上下文 — 点击展开</summary>

插件自身没有提示词节。权限来自不可变的调用 Agent Session 与已保存的 Activity 关联；工具从不从模型参数接受调用者身份或根目录列表。

</details>
