---
description: "允许 Session 在隔离的本地 DSH 根目录中提出需所有者批准的新技能，并记录使用情况和来源。"
kind: "package-reference"
---

# @deepseek-ai/dsh-tool-skill-authoring

[English](README.md) | 中文

## 概述

为 Superagent Home 预设提供需所有者批准的技能编写能力和只读的使用情况策展。该包注册隔离的 `agent-skills` provider、`skill_manage` 提案工具和 `skill_curation` 账本工具。已接受的技能只存放在 `$DSH_HOME/agent-skills`；每次创建、修补、文件变更、移除或弃用都需要通过 DSH 审批接缝获得所有者批准。该包不会发起后台模型调用。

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

在 `cordis.yml` 或预设组合中挂载此插件。它不是可安装的 bundle；Superagent Home 可选 bundle 是唯一包含它的已发布预设。

### 何时选择

当 Session 应在完成工作后提出可复用的流程技能、在策展前查看已记录的使用情况，并将智能体编写的技能与项目、所有者和内置技能树分开时，选择本包。当智能体必须原地修改所有者控制或已发布的技能、需要后台自主复审，或期望静态正则扫描成为完整安全边界时，不要选择本包。

### 最小配置

```yaml
- id: tool-skill-authoring
  name: '@deepseek-ai/dsh-tool-skill-authoring'
```

| 字段 | 默认值 | 含义 |
|---|---|---|
| `directory` | `$DSH_HOME/agent-skills` | 绝对的管理技能根目录。Provider 只扫描该根目录。 |
| `maxSkillChars` | `100000` | 单个 `SKILL.md` 的最大字符数，接受 `1` 到 `200000`。 |
| `maxSupportingFileChars` | `1048576` | 单个支持文件的最大字符数，接受 `1` 到 `2000000`。 |
| `maxPendingProposals` | `64` | 保留的未决提案上限，接受 `1` 到 `256`。 |
| `watch` | `true` | 监听管理根目录的直接文件系统变更。测试或不可变主机可设为 `false`。 |

生成的[配置目录](../../../docs/config-catalog.zh.md)是接受字段的完整来源。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节 — 点击展开</summary>

插件为 `$DSH_HOME/agent-skills` 注册自己的 `FileSystemSkillProvider`，provider 名称为 `agent-skills`。Provider 使用等级 `700`，因此智能体编写的技能不会遮蔽同名的项目、所有者或内置技能。发现过程扫描一层目录中的技能包和扁平 Markdown 技能；已弃用和已移除的名称会从胜出列表中过滤。根目录下隐藏的 `.superagent-state` 目录保存生命周期账本、待决和已决提案，以及归档的技能树。

`skill_manage` 支持 `create`、`patch`、`write_file`、`remove_file`、`remove` 和 `deprecate`。暂存时会先校验名称、frontmatter、相对路径、大小上限和模式威胁扫描，再写入提案记录。模型工具随后通过审批接缝请求 `allowed-once` 所有者批准；只有该结果会应用提案。接受时会重新校验提案摘要和目标文件或技能树指纹，在一个写锁下原子地执行文件系统变更，并在提交中途的状态写入失败时回滚。`remove` 将技能树移入归档而不是删除；`deprecate` 在不删除文件的情况下隐藏技能。每次接受的变更都会记录来源 Session 和关联 Activity id。

策展工具读取同一账本，报告生命周期状态、记录的加载次数、最后使用时间和来源 Session/Activity id。使用情况来自到达技能目录的 `skill` 工具调用和用户斜杠调用。该包不添加提示词节、自主复审或自身模型流量。

插件还提供用于编排与所有者命令的 `superagentSkillProposals`。`propose` 记录同样的待决提案而不打开所有者审批提示，`snapshot` 返回受管理技能与提案账本，`pending` 与 `proposal` 读取暂存记录及其决定。`accept` 与 `reject` 按 id 解析一个已存提案，并复用 `skill_manage` 的同一套摘要、指纹、冲突与回滚路径；它们不会新建提案。Superagent Home 的 `/curator` 所有者命令调用这些方法；它们不会注册为模型工具。

威胁扫描器识别提示词注入标记、控制字符、破坏性删除、磁盘格式化和 fork 炸弹命令、远程下载执行、凭据读取和常见持久化命令。它有意采用模式匹配，不能证明技能是安全的。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [生成的工具目录](../../../docs/tool-catalog.zh.md#deepseek-aidsh-tool-skill-authoring) — 精确的 `skill_manage` 和 `skill_curation` schema。
- [Superagent Home 可选 bundle](../superagent-home/README.zh.md) — 包含本包的组合。
- [dsh-skill](../../skill/skill/README.zh.md) — provider 优先级、调用策略和目录刷新。
- [dsh-skill-filesystem](../../skill/skill-filesystem/README.zh.md) — 本包包装的本地 provider。
- [dsh-tool-skill](../../skill/tool-skill/README.zh.md) — 面向模型的技能加载器和会话目录。

-----

<a id="model-experience"></a>
## 模型体验

### 技能管理工具

#### 模型看到什么

模型看到生成的 `skill_manage` schema。它要求 `action`、`name` 和 `rationale`；`evidence`、`file_path`、`content`、`file_content`、`old_text`、`new_text` 和 `replace_all` 为可选项，按操作具有条件要求。工具描述说明隔离根目录、审批要求以及不发起后台模型调用。

#### Token 影响

工具可见时，每次请求都会发送一个 schema。该 schema 由包和挂载它的预设固定。

#### KV Cache 影响

在工具可见性和 schema 不变时，前缀保持稳定。启用或禁用可选 bundle 会改变一次请求前缀。

### 策展工具

#### 模型看到什么

模型看到生成的 `skill_curation` schema，没有必填参数。调用返回纯文本，列出管理技能、生命周期状态、记录的加载次数、最后使用时间、来源 Session/Activity id、已接受变更次数和归档路径。

#### Token 影响

schema 很小且固定。结果依赖数据，并会在压缩前保留在已记录的工具历史中。

#### KV Cache 影响

仅追加的结果文本位于可复用请求前缀之后，不会使更早的缓存条目失效。

### 工具结果

#### 模型看到什么

接受的调用返回一句话，说明提案、操作、技能、状态和目标文件或归档路径，并说明技能目录已失效。所有者拒绝时返回审批结果，并说明没有更改托管技能文件。审批传输失败和提交失败返回结构化错误。

#### Token 影响

结果依赖数据，并会在压缩前保留在已记录的工具历史中。

#### KV Cache 影响

结果位于可复用请求前缀之后；仅当接受的技能变为活动时，下一次技能目录发布才会发生变化。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **实验性且需手动启用** — 该包只由 Superagent Home 可选 bundle 挂载；所有者必须先启用该 bundle 并选择其预设。
- **仅模式扫描** — 威胁扫描器是静态正则防护，不是沙箱。它无法确认技能或其支持脚本是安全的。
- **所有者审查生命周期** — 面向模型的工具流程仍仅通过审批；Superagent Home bundle 增加由所有者发起的 `/curator pending`、`accept <id>` 与 `reject <id>` 命令，操作同一批已存提案。没有单独的恢复或编辑命令；弃用会隐藏技能，移除会归档技能且没有恢复操作。
- **隔离扁平布局** — 技能直接位于管理根目录下，支持文件位于 `references/`、`templates/`、`scripts/` 或 `assets/` 下，不支持分类。
- **无后台策展** — 使用情况在本地记录，不会在 Session 正常 token 和支出控制之外运行复审模型。
- **单主机写入者** — 写锁只串行化一台主机上的写入者；它不是多主机共识存储。

-----

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者上下文 — 点击展开</summary>

该包是实验性的，由 `superagent-home` 可选 bundle 挂载。生命周期与提案状态位于 `src/store.ts`，隔离 provider 包装位于 `src/provider.ts`，威胁扫描器位于 `src/security.ts`，面向模型的工具位于 `src/tool.ts`。Provider 等级 `700`、审批要求、隔离根目录以及无后台模型流量是稳定的安全行为；可配置上限由部署决定。

</details>
