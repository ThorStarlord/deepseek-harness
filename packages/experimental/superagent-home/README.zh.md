---
description: "提供可选的 Superagent Home 预设，包含发展型记忆、所有者批准的 memory 与技能提案，以及 Activity 范围历史会话召回。"
kind: "package-bundle"
---

# @deepseek-ai/dsh-superagent-home

[English](README.md) | 中文

## 概述

提供可选的 Superagent Home 预设，用于显式的发展型协作。预设从已发布的标准名册开始，加入冻结的记忆简报、所有者批准的记忆提案工具、所有者批准的技能编写与策展工具，并在通用会话查询工具旁加入隔离的 Activity 范围召回组。该 bundle 还安装可选的、只暂存提案的策展器，可在硬性 token 上限下暂存更多记忆或技能提案。该 bundle 默认关闭；所有者先添加它，再选择预设。其记忆、技能、召回范围与所有者批准边界在打包的预设中保持可见。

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

在 **插件 → 添加插件** 中输入 `@deepseek-ai/dsh-superagent-home`，选择 **安装**，然后选择 **立即启用**。DSH 使用随附副本，不再下载另一份。或者把名称添加到目标 [profile](../../boot/app-boot/README.zh.md#profiles) 的 `package.json` 中的 `dsh.profile.bundles`。启用后，bundle 会把 `Superagent Home` 预设加入预设名册；为应使用它的 Session 选择该预设。

预设包含标准工具与提示词，并加入记忆节、所有者批准的记忆提案工具、所有者批准的技能编写工具和 Activity 范围召回。记忆文件位于 `$DSH_HOME/memories`；应在启动应使用这些内容的 Session 前写入种子文件或使用提案工具。智能体编写的技能位于 `$DSH_HOME/agent-skills`；每次创建、修补、移除或弃用都需要所有者批准。召回索引在首次搜索时打开 `$DSH_HOME/storages/session-query-superagent.sqlite`。

bundle 的顶层 `superagent-curator` 行默认通过 `enabled: false` 关闭。启用该行后，完成的顶层 `superagent-home` 回合会在稳定后调度复审（`settleMs` 默认 `120000`）；也可在此类 Session 中运行 `/curator review` 立即显式复审一次。策展器在宿主的硬性 token 支出守卫下启动隔离的复审者（`perRunHardTokenEnvelope` 默认 `80000`；`maxOutputTokens` 默认 `1024`），只允许调用 `curator_memory_propose` 与 `curator_skill_manage` 两个暂存工具，且每次最多暂存 `maxProposalsPerRun` 个提案（默认 `6`）。它最多复审 `maxTranscriptChars` 个会话记录字符（默认 `24000`），并使用来源 Session 的模型，除非同时配置了 `provider` 与 `model`。暂存的提案保持待决，直到所有者逐个批准；复审绝不接受记忆，也不改变受管理的技能文件。启用该行后，所有者可用 `/curator pending` 列出待决的记忆与技能提案，并用 `/curator accept <id>` 或 `/curator reject <id>` 按 id 决定一个提案。接受会复用存储的摘要、文件哈希与冲突检查；拒绝不改变已接受文件。不会注册面向模型的接受或拒绝工具。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节 — 点击展开</summary>

[`presets/superagent-home.patch.yml`](presets/superagent-home.patch.yml) 由 [`scripts/render-preset.mjs`](scripts/render-preset.mjs) 从已发布的 `standard` 预设生成。它插入一个 agent-preset 行，包含完整标准名册、配置了 `proposals: true` 的记忆插件、所有者批准的技能编写插件，以及隔离的 `superagent-recall` 组；该组包含本地会话查询提供者、通用会话查询工具包和 Activity 范围召回工具。生成器还在预设之外追加一个顶层 `superagent-curator` 行，配置 `enabled: false`。后续 profile 补丁可按 id 覆盖其行。

顶层策展器复用默认支出治理守卫与 token 计量器，在硬性上限下授权每个复审 Session。自动复审忽略子代理与非 Superagent 的 Session；新回合计入后会取消待执行的复审，且一个来源 Session 同时最多运行一次复审。复审者只收到有界来源记录、已接受记忆快照、技能账本和两个暂存工具定义；工具守卫拒绝其他所有工具。复审 Session 的来源元数据链接至来源 Session，暂存的提案仍等待所有者批准。所有者命令按提案 id 直接操作存储：`pending` 列出未解决的记忆与技能提案，`accept` 与 `reject` 先定位准确的已存记录，再调用既有的存储决定路径。策展器命令由用户发起；模型只注册两个暂存工具。

预设把 `superagentMemoryProposals` 与 `superagentSkillProposals` 隔离在各自插件域中，策展器通过预设注册表读取来源 Agent 的实例。

召回组隔离自己的 `sessionQuery` 服务，并让本地全文索引与宿主元数据服务分离。预设不会被加入任何已发布 profile 模板，因此 bundle 在所有者启用前保持关闭。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [dsh-superagent-memory](../superagent-memory/README.zh.md) — 冻结、非权威的记忆简报与所有者批准的提案工具。
- [dsh-tool-skill-authoring](../tool-skill-authoring/README.zh.md) — 需所有者批准、隔离的智能体管理技能编写与策展工具。
- [dsh-tool-activity-recall](../tool-activity-recall/README.zh.md) — 显式 Activity 范围召回工具。
- [dsh-tool-session-query](../tool-session-query/README.zh.md) — 预设中的通用同工作区会话查询工具。
- [dsh-session-query-sqlite](../../session-query/session-query-sqlite/README.zh.md) — 惰性全文后端。
- [Home Activity 子系统](../../../docs/subsystems/home-activity.zh.md) — Activity 与关联词汇。

-----

<a id="model-experience"></a>
## 模型体验

通过 [memory](../superagent-memory/README.zh.md)、[skill authoring](../tool-skill-authoring/README.zh.md) 与 [recall](../tool-activity-recall/README.zh.md) 能力间接提供；memory 拥有记忆提示词节，skill authoring 拥有提案工具 schema 与结果，recall 拥有召回工具 schema 与结果。启用并触发后，策展器还会单独发送一次复审请求，其中包含有界记录、已接受记忆快照、技能账本和两个暂存工具 schema。

#### KV Cache 影响

该层不直接添加请求内容；能力实现拥有提示词节、工具 schema 与结果的缓存影响，策展器的独立复审请求只在复审运行时存在。启用或禁用 bundle 会改变在线 Session 的预设名册与工具列表，从而使其缓存请求前缀失效一次。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **实验性且需主动启用** — bundle 默认关闭，不改变已发布 profile 模板；所有者必须启用它并选择预设。
- **生成名册漂移** — 预设是已发布标准名册的生成副本；该名册变化时重新运行 `scripts/render-preset.mjs`。
- **冻结记忆与精确范围** — 已接受的记忆只在新 Session 时刷新，提案必须通过审批 seam 或 `/curator` 命令获得明确的所有者决定，召回只接受关联 Activity Workspace 的精确 `cwd` 根目录。
- **所有者批准的技能编写** — 智能体编写的技能只位于 `$DSH_HOME/agent-skills`；每次创建、修补、文件变更、移除或弃用都需要所有者批准，provider 不会遮蔽所有者、项目或内置技能。
- **可选且只暂存提案的策展** — `superagent-curator` 行在所有者启用前保持关闭；启用后的复审需要模型路由，以及宿主的 token 计量、Session、存储、记忆与技能服务。上限耗尽或用量未知时，守卫会拒绝后续复审请求；已经暂存的提案保持待决，直到所有者按 id 接受或拒绝，绝不会自动变为已接受。
- **仅本地索引** — 召回使用预设的本地 SQLite 索引，而非宿主元数据会话查询服务。

-----

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者上下文 — 点击展开</summary>

该包是实验性的；记忆、技能与召回行为位于三个能力包中，策展器编排及其复审提示词与暂存工具位于 `src/curator.ts`。预设文件是生成的；应编辑生成器或标准来源，而不是生成的名册。

</details>
