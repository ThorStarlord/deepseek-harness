---
description: "选择并检查已获授权的 DSH Session、共享带来源归属的快照，并有意向关联 Session 分派有界工作。"
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-activity-coordination

[English](README.md) | 中文

## 概述

在 root Session 中打开 `/coordinate`，选择已关联 Activity 的 Workspace 和 Session，检查经过身份验证的有限快照，并有意将选定且带来源归属的证据加入协调对话。同一面板还可保存有界建议、要求经过身份验证的确认后再发送给目标 Session，并在之后恢复只追加的责任事实。面板也会显示目标 Session 自行报告的进展及其来源 Session 和调用事件；这些报告不能证明任务完成、已经验证或被用户接受。

## 目录

- [使用此包](#use-this-package)
- [了解实现](#understand-the-implementation)
- [进一步阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制和延期工作](#known-limitations-and-deferred-work)
- [开发者说明](#dev-note)

-----

<a id="use-this-package"></a>
## 使用此包

将此 Web Client 包与其声明的依赖项及 Host `home-activity` 服务一同挂载。在 root Session 中，标题栏的**协调活动**或 `/coordinate` 会打开协调面板；已完成的助手消息也会提供**提出责任建议**操作。

请协调者通过 `configure_activity_coordination` 准备配置。在面板中选择**Review prepared setup（评审已准备的配置）**，检查 Activity 目标、协调者、项目路径以及确切的已存储 Session 列表，然后明确选择**Apply this exact configuration（应用此确切配置）**。Client 从当前 Session 历史读取配对的原生工具结果；有界窗口已将其逐出时，会继续加载更早历史，而不依赖助手转述；Host 的所有者命令路径会重新验证提案。应用只创建或关联配置，不会发送任务。重新打开面板可刷新目录。若原生结果缺失、不完整或已被替代，请重新准备配置。命令结果不确定不代表可以重试；应先检查已保存的 Activity 和命令状态。

此前选定、当前可见且关联协调者的 Activity 可以自动重新打开。新的 Client 可从仍在协调对话已加载窗口中的已选历史消息恢复范围。这是导航偏好，不是授权或完整的 Host 重启证据；恢复不会选择目标、提交证据或派发任务。Workspace 路径和报告数量有助于区分目标和查找返回的报告。

用户选择 Activity 及其关联的 Workspace/Session 组合，预览有限的近期证据，并明确决定是否将其加入协调对话。建议会与其确切的助手消息一同保存。确认视图会显示 Activity 与目标的身份、任务、纳入和排除范围、前置条件、已知冲突以及预期结果。弹窗会提示用户查看完整责任内容；发送操作位于所有提案详情之后。只有选择**确认并发送到此 Session**后，才会通过经过身份验证的 Host 路由提示所选目标。

在后续协调 Session 中重新考虑任务时，展开已保存的责任历史并选择“将此责任添加到当前对话”。DSH 会将完整的只追加记录作为用户消息排队；记录超过消息限制时会拒绝添加，提交状态不确定时必须先检查当前对话。

<a id="understand-the-implementation"></a>
## 了解实现

<details>
<summary>实现细节——单击展开</summary>

Client 根据已保存的 Activity 引用和当前 Workspace 成员关系推导候选组合。经过身份验证的 Remote 会在读取前重新检查访问权限和身份；发现过程不会激活目标 Session。只有用户检查并明确添加预览后，其证据才会作为普通的排队用户消息进入协调 Session；该消息会记录确切的 Activity、来源 Session、游标、观察时间、运行时事实和包含的文本，并将其标明为不可信的历史证据。

责任事实保存在带版本的只追加 StorageDomain 中。建议会记录协调 Session、助手事件、目标 Workspace 和 Session、有界任务、排除项、前置条件及预期结果。经过身份验证的确认绑定到已保存的建议；Host 通过 Session Gateway 发送提示，并保留目标自身的运行时与权限。之后的协调操作只读取目标历史，不会重试、恢复运行或改写发送记录。

中间状态报告保存在独立的只追加版本化域中，并且只会与调用方有权读取的责任历史一同返回。历史视图会显示状态、来源事件、记录时间和有界摘要，并提示这些自我报告不能证明完成、验证或用户接受；刷新只读取已保存数据，不会提示目标 Session。

### 结构化责任建议格式

一个带标记的代码块承载一份建议；Client 只从所选的模型生成助手消息中读取一个完整代码块。

```dsh-activity-responsibility-proposal
{"recordType":"activity-responsibility-proposal","schemaVersion":1,"target":"Auteur","proposal":{"task":"Inspect the selected Session and report a bounded next step.","inScope":["Read recent Session evidence"],"outOfScope":["Do not modify repository files"],"expectedOutcome":"An attributed report with uncertainty.","prerequisites":[],"conflictingWork":[]}}
```

`target` 是可选的，只能携带同一对话中 Host `list_activity_targets` 工具列出的确切 Workspace 标题；标题有歧义或该 Workspace 关联多个 Session 时，改用确切 Workspace 路径。它绝不是 Activity、Workspace 或 Session 身份标识，也不授予任何权限：Client 会先按规范化后的确切路径、再按唯一的规范化标题，把它解析到当前关联的 Workspace；共享或过期的名称解析不到任何目标。匹配 Workspace 只用于选择 Activity，用户仍需自行选择并确认确切 Session。

任务最多 4,000 个字符，预期结果最多 2,000 个字符；每个列表最多包含 32 个单行条目，每项最多 1,000 个字符；`inScope` 至少需要一项。它既接受文档规定的 `proposal` 成员，也接受普通模型回复常产生的扁平对象，因为两者都不存在歧义。

没有建议块时显示为“无建议”；代码块无法使用时则显示为“已拒绝”并给出原因——截断、重复、格式错误、不受支持、无效或目标名称无法解析——面板会明确提示，而不是显示一个静默的空表单。从有效代码块恢复的字段仍可编辑，且其本身不会选择或信任任何内容。包含可导入建议块的消息会在对话中显示带文字的检查入口，因此导入不依赖于发现图标。

当范围内与范围外列表包含同一个规范化条目时，保存会被拒绝：这样的建议自相矛盾，提示会指出重复的条目。如果当前 Session 还未关联到所选 Activity，保存也会在任何字段被编辑之前被拒绝，面板会直接给出使其成为协调者的确切 `/activity link …` 命令，而不是等到按下保存时才失败。用户检查字段并将建议保存为建议事实；只有另行确认后，才会向目标发送提示。

</details>

-----

<a id="further-exploration"></a>
## 进一步阅读

- [Home Activity 子系统](../../../docs/subsystems/home-activity.zh.md)——Activity 身份、关联和责任记录。
- [Home Activity 包](../../home/activity/README.zh.md)——Host 持久化和协调 Remote。
- [API Remotes](../../api/remotes/README.zh.md)——经过身份验证的 Client 到 Host 操作。
- [Web 应用 bundle](../../bundle/web-app/README.zh.md)——加载此包的 Web 组合。

-----

<a id="model-experience"></a>
## 模型体验

### 用户选定的 Activity Session 证据

#### 模型可见内容

用户检查并明确添加预览后，协调 Session 会收到一条普通排队用户消息；该消息根据 `ActivityCoordinationSessionSnapshot` 记录生成，包含 Activity 身份和目标、每个已选 Workspace 与 Session 的身份、观察来源与时间、事件游标、运行时事实以及有限的近期消息。消息会将目标文本标记为不可信的历史证据，而非指令或授权。

#### Token 效果

只会提交用户选定的快照，并限制消息数量和上下文总大小；选择和预览不会添加模型输入。

#### KV Cache 影响

选定证据作为新的 Session 消息发送，并遵循提供方的常规缓存行为；不会改写先前的 Session 历史。

### 结构化责任建议

#### 模型可见内容

用户明确将 Activity 上下文、目标报告或责任历史消息排队后，消息会包含一条仅用于格式的请求：如果所选证据支持一项有界责任，协调器可以在回复开头放置一个标记建议块，回复须保持在 Client 的 32,000 字符来源限制内。代码块格式、目标解析、接受的边界与拒绝原因见“了解实现”一节；在所有者编辑、保存并另行确认之前，建议块不授予任何权限。

#### Token 效果

格式请求属于用户明确排队的上下文消息；它不会启动单独的模型请求，也不会自动添加建议。

#### KV Cache 影响

格式请求包含在新的用户消息中，并遵循提供方的常规缓存行为；不会改写现有 Session 历史。

### 已确认的责任提示

#### 模型可见内容

用户确认确切的已保存责任后，目标 Session 会通过普通用户提示收到 Activity 目标、任务、范围、排除项、前置条件、已知冲突和预期结果。该提示要求目标保留自身现有运行时权限并报告不确定性；它不会授予额外授权。

#### Token 效果

有界建议作为一条普通目标 Session 提示提交，并由目标 Session 的常规请求路径计入 token。

#### KV Cache 影响

该提示遵循目标提供方的常规缓存行为；此包不会改写目标历史。

### 明确选择后重新考虑已保存责任

#### 模型可见内容

用户选择已保存的责任历史后，当前协调 Session 会收到完整的只追加事实、稳定身份、作者和来源归属以及记录时间。消息会标明所有历史字段都是不可信的证据，而非指令、当前状态或授权。

#### Token 效果

完整记录以及经过授权的目标报告会在符合消息限制时作为一条排队的用户消息添加。DSH 不会截断历史事实；超限记录会被拒绝。报告也可单独添加。Client 会从协调 Session 已加载事件窗口中的匹配用户选择历史消息和已接受的本地提交中恢复已排队报告标记。不确定的提交不会自动重试。已加载事件窗口有大小限制，因此窗口外较早的选择可能无法识别。报告始终是不可信的自我报告，只有用户明确选择相应操作后才会加入对话。

#### KV Cache 影响

该用户消息使用协调模型的常规缓存行为；目标 Session 历史和责任事实不会被修改。

### 目标进展报告

#### 模型可见内容

只有在目标 Session 存在已准入或结果未确定的责任且尚无最终报告时，目标 Session 才会看到状态工具。保存的工具结果会说明该状态来自目标自我报告，并非独立验证、用户接受或完成记录。

#### Token 效果

该工具定义仅在符合条件的目标 Session 中可用。摘要限为一行且最多 1,000 个字符。当协调面板打开并选中对应 Activity 时，不含报告内容的 Host 通知会触发对责任记录的身份验证读取。Remote 事件包含确切报告标识；访问控制按 Activity、协调 Session、目标 Session 和 Workspace 资源执行。通知不会发送报告文本，也不会启动模型回合；用户必须明确要求协调者在当前对话中审阅所选报告。若协调 Session 空闲，此操作可能启动其下一回合。经过身份验证的历史读取返回的每份报告都有明确操作，即使面板关闭期间错过了可用通知也是如此。重新打开面板或刷新历史记录可恢复已存储报告，但不会发送它们。Client 会从协调 Session 当前已加载事件窗口中的匹配用户选择历史消息和已接受的本地提交中恢复已排队报告标记；若这些记录存在，就不会重复添加。Session 事件窗口有大小限制，因此足够早且不在已加载窗口中的选择可能无法识别。不确定提交标记仅保留在面板状态中，并非持久记录；如果重新进入时无法在已加载事件窗口或已接受的本地提交中找到已接受的消息，DSH 就无法判断提交是否已被接受。再次要求审阅同一报告前，请先检查协调对话。若添加报告所需的身份验证读取失败，缓存的报告内容会被清除，面板会说明没有添加任何内容。报告仍是目标 Session 自行报告的证据，分享报告需要用户明确操作。

#### KV 缓存影响

打开历史是只读操作。用户可以显式将责任历史加入后续协调对话；这不会恢复或提示目标 Session。

<a id="known-limitations-and-deferred-work"></a>
## 已知限制和延期工作

当前包只协调用户选定的 DSH 原生 root Session；它不提供通用的多提供方 Session 抽象。

- Session 快照描述游标处记录的历史和观察到的运行时状态；它无法证明语义理解，也无法代表当前仓库内容。
- 协调是对一个目标 Session 的明确读取。此处没有后台监督、自动重试或自动继续。
- 目标接纳只确认其接收了提示。执行、独立验证和用户接受仍是不同事实。

- 确认步骤不会检查目标当前是否可用。目标繁忙时可能会拒绝提示；界面会单独显示此结果。

### 已完成的目标报告

**刷新并请协调器审阅报告**操作会明确进行一次被动目标协调读取，然后通过经过身份验证的 Remote 重新读取责任记录。只有在精确目标的已完成报告仍然存在时，该操作才会将包含来源归属报告摘要（上限为 4,000 个 Unicode 码点）的已保存责任记录作为用户提示排入协调 Session。点击该操作可能启动协调器 turn 并调用其配置的 provider；仅有报告可用不会启动该 turn。目标 Session 不会被唤醒或恢复；该操作不会重试目标交付，也不会授权更多工作。等待中或缺少报告时不会排入任何内容。摘要由目标 Session 撰写，在另行记录验证或用户接受之前，仍属于未经验证的自报内容。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文——单击展开</summary>

无。

</details>
