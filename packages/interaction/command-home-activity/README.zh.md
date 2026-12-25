---
description: "在 Web composer 或 SDK session.run() 中创建、列出、重新打开、关联并显式委派或继续已保存的 Home Activity。"
kind: "package-reference"
---

# @deepseek-ai/dsh-command-home-activity

[English](README.md) | 中文

## 概述

通过 Web 或 SDK `session.run()` 中的 `/activity` 管理已保存的 Activity，并显式请求基于来源的战略简报、重议历史证据或有界委派。评估会加载现有 Sensemaking Skills，并且只有经过单独批准后才会读取所选仓库。重议只使用指定的已保存简报，不会检查仓库或启动工作。委派会将提供方报告与验证和用户接受分开记录；Codex 与 Claude Code 保留原生身份验证和一次性执行行为。

## 目录

- [使用此包](#use-this-package)
- [了解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与后续工作](#known-limitations-and-deferred-work)
- [开发说明](#dev-note)

-----

<a id="use-this-package"></a>
## 使用此包

Web 和 SDK profile 会通过命令注册表、工具注册表、持久化 Activity、关联、备注、战略记录和战略重议服务、Workspace 注册表及 Session 持久化服务加载此命令。战略评估还要求活动 Agent 的 DSH Skill registry 提供 `using-sensemaking` 和 `multi-repository-strategic-analysis`，并挂载现有只读多仓库工具。历史重议需要 `using-sensemaking` 和 `strategic-repository-analysis`，但不会读取仓库。启用委派还需要 Activity 委派与 subagent 服务，以及受支持的 DSH 原生提供方。

### 何时选择

当用户需要为后续对话保存意图时，使用 `/activity`。当前 Session 的完成目标使用 `/goal`；Activity 不会启动或激活 Goal。

### 协调配置与目标结果收集

`configure_activity_coordination` 准备只读、与摘要绑定的提案。所有者可在协调面板中评审并应用提案，或使用确切的 `/activity config apply` 命令。应用时重新解析已保存的目标、此前评审的标识、Workspace 路径与 Session 成员关系；名称或路径存在歧义以及已评审的实质事实发生变化时均会拒绝。对于提案原本要创建的资源，幂等重试仍可采用已创建的资源。结果区分新记录的关联和已有的关联。配置不会派发工作或改变原生权限。

常规有界责任流程采用确切且经过身份验证的提案确认、带来源归属的报告历史以及明确评审。既有 `pursue_activity_objective` 路径是在同一账本之上的目标级便捷入口。`list_coordination_workspaces` 回答新对话无法自行得知的冷启动问题：本机注册了哪些 Workspace、其绝对根路径，以及各自已有多少个根 Session。它只读，不输出任何 Session 标识，不读取 Session 内容，选择仍由所有者作出。

`pursue_activity_objective` 为每个项目接收一项明确责任：绝对根路径（或可选的精确根 `sessionId`）、该目标自己的任务、预期结果与范围。它把确切责任、Activity、协调者及配置增量作为一个批准请求呈现。获准后，它会复用名称完全一致的 Activity 或创建一个，复用每个目标 Workspace 中一个符合条件的现有根 Session，或在没有时创建一个，关联缺失的关联记录，为每个目标记录一条持久的提议、所有者授权、派发尝试与派发结算事实，并向每个目标投递一条提示。投递的提示会列出确切的 Activity 与责任标识，并指向 `report_activity_responsibility_status`，因此目标无需猜测标识即可追加进展；该状态只是目标自述，从不构成验证或接受。不同目标可承担不同工作。目标繁忙时会被拒绝；未确认接纳的提示会被结算，而不会留下歧义。`collect_activity_objective_results` 只接受本协调者产生的原生接纳回执所指名的目标，重新验证当前关联及确切根 Session 标识，把观察到的目标状态与任何可归属报告记录为持久责任事实，并返回可归属于匹配请求和单个已完成回合的有界输出。每个回合携带的运行时与时间上下文快照不会使该回合失去归属，而同一回合中的第二次人类来源输入会。无关输入、不完整的有界事件窗口、缺失回执及未完成回合都不能证明结果。

冷启动创建是同一项经评审动作的一部分，而不是单独的手工配置步骤。评审会列出将要创建的 Activity、每个将获得新根 Session 的 Workspace、将要复用的确切现有 Session 标识，以及将要添加的每条关联。一个 Workspace 存在多个符合条件的根 Session 时，此路径会复用最新的空闲根 Session，并在评审中列出其确切标识；目标也可以显式指定确切的 Session 标识。评审还可能根据 Session 清单显示有界的 Session 标题、活动目标、最后活动时间以及运行/空白/繁忙状态；不读取任何消息内容。新 Session 在可用时使用所选目标 Session 的代理预设，否则使用部署默认值；只读新 Session 在派发前被约束为只读预设。此路径不会改变现有 Session 权限，也不会授予仓库写入权限。

`pursue_activity_objective` 区分三种授权。`read-only` 调研不得创建、修改或删除仓库文件；`analysis` 只允许在列出的路径下创建分析与回执产物；`implementation` 只允许在每个目标明确列出的 `allowedPaths` 内修改仓库文件，可运行列出的验证，但不得提交、推送、合并、部署、发布或更改权限。单次批准评审会说明授权、每条允许路径与每条验证项。目标必须保留已有的未提交更改。实现报告是目标自述，不是独立验证；在宣布目标完成前，应检查确切工作树与验证结果。省略 `changeKind` 时默认为只读。除非目标 Session 的有效沙箱模式为 `read-only`，否则拒绝只读派发；冷 Session 会依据其存储的 `sandbox/mode` 覆盖或部署默认值检查。此路径不会把未受限目标静默表示为已强制只读。

持久提议会同时记录被授权的实现或分析路径、显式的 `Authority:` 声明、仅靠指令的约束边界，以及不提交/不改权限的边界；因此声明的、授权的与约束范围可从责任事实中恢复，而检测到的更改在协调者检查工作树之前仍只是目标报告。此路径不增加路径级文件系统强制；目标 Session 自身权限仍是技术边界。

存在多个根 Session 时，路径优先选择空白 Session，其次空闲 Session，最后是最新 Session，并在评审中列出确切选择与候选数量。最多还会列出两个已评审的空闲后备根 Session；若所选目标在派发时繁忙，路径会使用已评审后备并记录确切替换标识。若 Session 的执行批准策略为 `never`，则通过用户问题界面请所有者确认一次；若该界面不可用或所有者拒绝，协调会在不写入的情况下拒绝。检查报告后，`record_activity_verification` 会针对该确切报告记录独立的来源、结果、摘要与可选引用证据；当一个 Session 承载多条已报告责任时，由回执中的 `responsibilityId` 选择确切责任。对于实现与分析，宿主自行捕获并比较：范围越界、受保护路径更改或 HEAD 更改会记录为失败事实，基线缺失或不完整会记录为不可用证据，而检测不到任何更改的实现声明会记录为不确定。`changedPaths` 只是只读验证的协调者观察证据。面向模型的回执只列出每个目标既有脏路径的数量；路径本身仅保留在宿主侧基线中。该证据由协调者编写，与目标自述分离，且不记录所有者接受。同一宿主比较会在收集时、记录任何验证之前给出摘要：一行有界文本说明派发时已存在的脏路径数量、此后新增的脏路径、派发时脏而现在已干净的路径，以及新增路径中是否有越出授权路径或落入受保护路径者。该摘要从不包含存储的哈希。路径集合比较无法发现两侧均为脏的路径的内容变化，也无法确定是谁更改了某条路径：既有脏路径同样可能已被该责任修改，只有 `record_activity_verification` 中的指纹比较会评估这一点及其范围。

收集默认非阻塞：立即返回当前目标状态与报告，而不是让协调者等待数分钟。有界 `waitMs` 上限为 10 秒。已接纳目标到达回合结束时，路由通知会唤醒协调者并给出要收集的确切 Session 标识。宿主侧看门狗还会发现运行中且五分钟没有新 Session 事件的目标；它会用停滞通知唤醒协调者，但不会推断完成。应准备带新批准的有界替换责任，或请所有者取消。协调者可使用 `waitMs` 做短暂明确等待，但不应忙轮询。目标还可携带单独授权的 `hardTokenEnvelope`：宿主在每次提供方调用前为该目标 Session 预留估算请求压力，无法容纳时拒绝调用；耗尽或在没有提供方用量时结算后，后续调用被拒绝。这是估算式限制，不是精确上限：一个在途请求可能超出其预留，该超支随后阻止继续支出。当已结算用量达到 80% 时，协调者会收到一次软审查通知；这是决策支持而非自动取消，若回合先结束则可能收不到。带信封的目标禁止委派，包括子代理、工作流、多仓库协调以及恢复子会话的消息，因为子 Session 不会继承该信封。信封授权与已结算状态保存在按记录拆分的存储表中，并在每次操作时重新读取，因此后续进程的结算可见；持久的在途预留标记会在提供方请求中断或结算持久化失败后阻止准入，会话携带授权的来源也会在重启后保留，避免组合默认值将其替换；无法读取该表时无法建立信封。原有 `tokenBudget` 仍是独立的早期通知。

实现与分析责任还可声明 `protectedPaths`。在任何提示获准接纳之前，宿主会把完整的 Git 可见脏路径集合与 HEAD 标识保存为不可变基线证据，存放在以确切责任为键的独立版本 1 `home_activity_objective_baselines` 域中，因此可在宿主重启后继续使用，且从不进入面向模型的回执。比较覆盖已暂存、未暂存与未跟踪路径、每路径的内容与可执行模式指纹、索引条目、被恢复的文件与被删除的文件。每条 Git 命令都使用与多仓库检查相同的加固环境：系统与全局配置、继承的 `GIT_CONFIG*` 覆盖、hooks、fsmonitor 以及已配置的 clean/process 过滤器都无法执行；过滤器驱动会从仓库的有效配置（包括被包含的文件）中枚举，并在捕获期间停用。要求 Git 2.31 或更高版本。超过 50,000 条路径或 16 MiB 的捕获、无法安全表示的路径、不完整的配置列表，以及并非确切 Git 根的 Workspace 都会被拒绝。基线缺失属于不可用证据，绝不表示工作树干净。这样既消除目标开始前仓库已有无关工作导致的常见误报，也能发现静默恢复或删除所有者既有更改的行为。

一个目标可能需要不止一次贡献。收集报告并检查仓库后，应将检测结果与治理目标比较，而不只是与单条责任比较。若目标尚未完成，且在同一 Activity 与目标内确有有界跟进的必要，应以相同 Activity 名称再次调用 `pursue_activity_objective`，列出确切剩余责任并保留实现授权；所有者会收到一次新的授权。不要要求所有者自行拟定下一项任务、创建无关 Activity，或在证据不支持时继续工作。若证据表明目标已完成，或剩余项属于历史、仅 schema 或治理范围之外，应停止并说明完成处置与限制。

允许路径只是文件资格，不是语义许可。即使文件位于 `allowedPaths` 内，若改动涉及技能契约、运行时行为、输出 schema、无关文件或 `outOfScope` 排除的其他类别，也属于检测到的越界。应将 diff 与两份清单同时比较；不得宣布目标完成。应说明冲突，并在同一 Activity 内派发有界修复；若接受或回退需要所有者权限，则返回所有者决策。

直接目标路径写入与经过身份验证的面板路径相同的追加式责任事实，因此责任管理器会显示它派发的目标。但它仍不等同于该路径：所有者授权来自一次性批准或所有者选定的可信部署模式，而非由客户端读取的主体；事实格式不区分这两种授权机制；接纳回执在接纳之后才写入。在已记录的派发尝试与其结算之间发生进程停止时，会留下持久的“不确定”记录；不得重复该派发、从报告推断接受，也不得把任一路径视为对已运行工作的重启资格认定。当 Session 的批准策略拒绝提示时（默认的 `danger-full-access` 预设即会选择该策略），目标路径无法获得其一次性批准；Full Access 是文件系统与执行设置，不是协调权限。拒绝信息会说明该原因以及受支持的替代方式。

**监督范围。** 一次批准只在单个目标（objective）内为每个目标授权一条提示，最多四个目标。它不是对后续责任的持续授权：再增加一项责任，或提出后续目标，都需要各自的授权，本路径不会续展此前的批准。所投递的提示在意图上是只读的，因此需要改变仓库状态的责任属于经过身份验证的责任路径——由所有者确认那份确切提案，目标在自身的权限预设下工作。任一路径都不会把另一路径的授权转化为更宽泛的授权范围。

**常设授权（候选）。** 人类必须从被命名的监督 Session 本身使用 `/activity mandate issue <JSON>`，为一个 Activity 和该 Session 记录一项有界授权。授权选择 1–4 个已关联的 Workspace 和目标 Session，仅允许 `read-only` 与 `analysis` 责任，声明累计提供方 token 配额与到期时间，并把本地所有者记录为主体；其他 Session 不能签发。签发只记录权限：它不派发工作，也不创建责任。系统不会自动签发授权。提供 `mandateId` 时，`pursue_activity_objective` 要求每个目标显式选择授权中已列出的 Session、目标 Workspace 已被选中，并要求显式 `hardTokenEnvelope`；路由在接纳前从累计配额中预留该信封。它拒绝自动回退、创建新 Session、implementation、目标现有信封、已耗尽或未知用量的授权，以及所选 Workspace 和 Session 之外的目标。路由在责任范围中记录授权标识，并且只跳过所有者授权所替代的逐次派发批准；省略 `mandateId` 仍保留一次性路径。撤销与到期阻止新预留；已有预留仍可结算。该账目属于估算性约束：在途提供方请求的结算可高于其预留并减少可用量；已结算用量未知时，在所有者撤销授权并签发新的有界授权前，不得再进行预留。当 app-boot 的 home-path 服务存在时，插件会在 DSH home 中获取一个独占所有者的 Host 锁，第二个 Host 将无法加载该插件；受支持的生产安排是每个 DSH home 只有一个独占所有权的 Host。没有该服务的测试嵌入不获取该锁。这些表会持久化预留与结算，但孤立的预留没有对账命令。带路径范围的 implementation 权限与执行不属于本候选。

**协调者资格。** 当某个 Session 自身事件历史中存在某条未报告责任的确切派发提示，或其活动 Agent 收件箱中待处理该提示时，它不能启动新的目标（objective）；拒绝信息会列出确切的 Activity 与责任标识。持久的派发结算本身并不等于委派状态：若结算为 `accepted`，但对应的用户消息从未持久化或执行，则属于已确认的“无委派”，不会阻止后续协调；若尝试没有结算，但确切提示确实到达，则属于已确认的“活动委派”，会阻止协调。若确切的请求标识已在队列中等待，即使其用户消息尚未进入事件历史，也按待处理委派处理。若该 Session 无法确定事件历史或活动队列，则委派状态为未决，必须在 Coordinate Activity 中对账后才能协调。记录报告后资格恢复；后续责任仍需各自的授权。派发提示会列出确切标识并指向 `report_activity_responsibility_status`；对账、收集与验证仍由所有者或协调者执行，资格规则本身不增加任何授权。

**恢复。** `list_activity_responsibilities` 向协调 Session 显示该 Session 自己记录的责任，并给出仅由已记录事实推导的状态——已提议、已授权但未发送、接纳被拒、派发不确定、已接纳待报告、已报告——以及该状态所要求的动作。同一 Activity 中由其他协调者记录的责任只会被计数而不会被引用，所有报告正文都不出现，因此经面板确认的责任应在面板中对账，而不是通过该视图。没有任何已结算接纳的派发尝试属于不确定，不得重复；已接纳的责任应被收集，而不是重新派发。`collect_activity_objective_results` 接受本协调者某个原生目标回执所指名的 Session 标识，只检索最近八条回执，且每次调用最多四个标识：重复目标解析为其责任尚未记录报告的最新回执，因此对同一目标收集两次可分别恢复先前和后续的目标（objective）。最近回执都未指名的 Session 会被拒绝，超出该窗口的更早已接纳工作无法在此收集。

### 最小配置

此包有两个可选配置字段。`defaultHardTokenEnvelope` 为任何没有显式信封的 Session 应用组合范围的估算硬性信封，适用于 ACP 等不在 Activity 中承载 Session 的 profile。它在首次使用时持久化，并在提供方准入时像显式信封一样执行。`coordinatorReserveRatio` 默认为 0.2，从受治理协调者的信封限额中保留该比例供其自身收集与收尾使用；目标信封必须容纳于扣除该保留量后的协调者剩余容量。在已提供命令注册、Activity、上下文关联和委派所需服务的组合中，添加此插件：

```yaml
- name: '@deepseek-ai/dsh-command-home-activity'
  config:
    defaultHardTokenEnvelope: 200000
```

[命令注册表](../commands/README.zh.md)负责直接调用人工命令，[`dsh-home-activity`](../../home/activity/README.zh.md)负责持久记录。挂载 `@deepseek-ai/dsh-home-activity/handoffs` 可记录用户提供的外部交接。

启用委派的组合还需挂载 `@deepseek-ai/dsh-home-activity/delegations`、`@deepseek-ai/dsh-subagent` 和受支持的提供方。命令支持 `spawn`；启用可选的原生 Codex 或 Claude Code 提供方后，也支持 `codex` 或 `claude-code`。

### 命令参考

| 命令 | 行为 |
|---|---|
| `/activity create <JSON>` | 保存名称、目标，以及包含 `inScope` 和 `outOfScope` 字符串数组的 `boundaries` 对象。至少需要一项 `inScope` 内容。 |
| `/activity list` | 按创建时间从新到旧列出已保存 Activity 的名称和稳定 id。 |
| `/activity open <activity-id>` | 显示已保存的目标、描述性范围（范围内语句从 1 开始编号，供继续命令选择）、当前用户备注和最近修订、最新战略简报与重议、上下文引用、委派记录、已捕获的 profile 和 preset 选择，以及依据已保存生命周期事实和当前已注册提供方路由提供的只读后续操作。较早的简报修订仍会保存，可用 `/activity brief <activity-id> <revision>` 查看。路由注册不代表凭据就绪、用户同意、原生权限或提供方已准入。 |
| `/activity brief <activity-id> <revision>` | 查看指定的已保存战略简报修订及其证据和不确定性引用。视图会显示后续保存的观察，不会重新读取仓库。 |
| `/activity consider <activity-id> <brief-revision> <decision-question>` | 请活动 Agent 使用现有 Sensemaking Skills 重议一份确切的历史简报。DSH 会将选定的历史意图、来源元数据、证据和问题记录到接收 Session；仅限该请求的守卫只允许建议记录工具，并阻止仓库读取、提供方和委派。下一项责任决定必须引用或明确拒绝至少一项历史证据。结果会独立追加，可保留、调整、拒绝、延后、升级或不选择。它不会确认当前事实、所有者批准、接受、验证或执行授权。 |
| `/activity consider cancel` | 取消未完成的重议设置或请求。在模型轮次认领排队指令之前，取消会移除该指令并释放守卫。若轮次已经认领，取消会阻止记录器和执行工具，但不会停止生成；该轮次可能结束而不保存决定。已保存的重议为终态，不可取消。不会开始仓库读取或执行。 |
| `/activity decisions <activity-id>` | 列出已保存的建议性重议及其确切来源简报身份和决策修订。 |
| `/activity decision <activity-id> <decision-revision>` | 重新打开一条重议记录，显示关联的历史证据引用和新鲜度限制；不会检查当前仓库。 |
| `/activity assess <activity-id> <workspace-id> <workspace-id>` | 明确请求对恰好两个已注册 Workspace 进行建议性战略评估。如果当前 profile 未挂载只读协调器，或 Agent 的工具限制排除了它，DSH 会在加载 Skills 或启用请求守卫前报告该问题。否则，DSH 会把两个 Sensemaking Skills 加载到活动 Agent 的记录任务中。读取前，现有协调器会针对确切任务和所选 Workspace 另行请求一次性批准；获得批准后，它会为每个 Workspace 启动一个只读 DSH 子级 Session，且不提供实现或仓库修改工具。仅适用于该请求的工具会保存结构化简报，并将仓库 id、修订和观察时间绑定到来源 Session 中匹配的成功协调器工具结果元数据；内容、引用和发现仍由 Agent 撰写。 |
| `/activity assess cancel` | 丢弃当前 Session 尚未完成的简报请求。在模型轮次认领排队评估指令之前，取消会移除该指令并释放请求守卫。认领之后，仅在保存尚未开始时取消才会阻止保存；已获准并正在运行的仓库读取会继续，已开始的保存必须落定，已保存的简报不可取消。其他模型工具调用会继续被阻止，直到认领该指令的轮次结束、已获准的协调器调用返回且已开始的保存落定。 |
| `/activity annotate <activity-id> <JSON>` | 追加一条用户撰写的协调备注或更正，不修改提供方报告或专家断言。JSON 必须包含 `text`；`/activity open` 会单独显示当前备注和保留的修订历史。 |
| `/activity workspaces` | 列出注册 Workspace 的名称、id 和目录。可以使用两个 id 请求评估，也可以将 Workspace 关联到 Activity。 |
| `/activity sessions` | 列出已存储的 DSH Session 及可用摘要元数据。 |
| `/activity link <activity-id> workspace <workspace-id>` | 添加 Workspace 引用，不修改 Workspace 记录。 |
| `/activity link <activity-id> session <session-id>` | 添加 DSH Session 引用，不修改 Session 日志。 |
| `/activity unlink <activity-id> workspace <workspace-id>` | 删除 Workspace 引用，保留源记录。 |
| `/activity unlink <activity-id> session <session-id>` | 删除 DSH Session 引用，保留 Session 日志。 |
| `/activity artifact add <activity-id> <delegation-id> <workspace-id> <JSON>` | 为该 Activity 的委派记录输出指针，并要求所选 Workspace 已关联到同一 Activity。JSON 字段为 `label`、`location` 和可选的 `revision`；缺少修订版时显示为未知。 |
| `/activity handoff add <activity-id> <JSON>` | 为现有 Activity 记录用户提供的外部交接。JSON 字段为 `source`、可选的 `summary`、可选的 `sourceReference`，以及可选的 `artifacts`（含 `label`、`location` 和可选的 `revision`）。至少需要摘要、来源引用或一个产物引用。 |
| `/activity mandate issue <JSON>` | 为现有 Activity 和监督 Session 记录一项有界常设授权。JSON 字段为 `activityId`、`supervisorSessionId`、`workspaceIds`、`targetSessionIds`、`allowedChangeKinds`（`read-only`、`analysis`）、`allocationTokens`、`expiresAt` 和可选的 `label`。发出命令的 Session 必须是该监督 Session，且所有所选上下文必须已关联。签发只记录权限，不派发工作。 |
| `/activity mandate list` | 列出已保存授权的活动状态，以及累计预留、已结算与配额数量。 |
| `/activity mandate status <mandate-id>` | 显示授权的所选上下文、允许的责任类型、累计账目与最新预留。 |
| `/activity mandate revoke <mandate-id>` | 阻止该授权下的新预留；已有预留仍可归属并结算。 |
| `/activity delegate <activity-id> spawn <task>` | 保存请求，显式启动一次 DSH 原生子级执行，并分别报告提供方结果。任务最多 4,096 UTF-8 字节。 |
| `/activity delegate <activity-id> codex <task>` | 保存请求，显式启动一次原生 Codex 执行，并分别报告其结果。此操作为一次性执行，不创建 DSH Session。任务最多 4,096 UTF-8 字节。 |
| `/activity delegate <activity-id> claude-code <task>` | 保存请求，显式启动一次原生 Claude Code 执行，并分别报告其结果。此操作为一次性执行，不创建 DSH Session。任务最多 4,096 UTF-8 字节。 |
| `/activity continue <activity-id> spawn|codex|claude-code in-scope:<n> <bounded next step>` | 显式启动一次新的委派，包含已保存目标、按 1 起始编号选定的 in-scope 条目，以及用户填写的下一步；不会恢复先前提供方执行。Activity 范围仅为描述；原生提供方权限保持不变。 |
| `/activity review set <activity-id> <delegation-id> <JSON>` | 为已保存的提供方报告记录明确的用户处置和可选的用户提供证据，且不修改该报告；报告保存前命令会拒绝审核。JSON 必须包含 `disposition`（`pending`、`accepted`、`declined` 或 `requires-investigation`）；可选 `evidence` 包含 `source`、`result`（`passed`、`failed`、`inconclusive` 或 `unavailable`）和 `summary`，以及可选的 `reference` 和 `observedAt`。响应会区分新证据、保留的证据和未记录证据。 |

备注 JSON 最多为 16,384 个 UTF-8 字节，备注文本最多 4,000 个字符。备注必须为单行，且不接受控制、格式、行分隔或段落分隔字符。每个 Activity 最多保留 256 条用户命令修订；`/activity open` 显示当前备注和最近 8 条，较早修订仍会保存。写入被拒绝并不能确认修订是否已持久化或回滚。JSON 存储可能在替换文件后才报告错误，因此请重启 DSH，再打开 Activity 检查已保存历史，然后决定是否重试。

创建、产物和审核 JSON 均限制为 16,384 个 UTF-8 字节。每个 Activity 最多关联 256 个 Workspace、256 个 DSH Session 和 512 个产物指针。审核证据会在当前审核记录中追加保存，每个委派最多 128 条。证据记录用户填写的来源和报告结果；DSH 不会检查这些信息。提供方成功仍只是提供方报告，不代表已经验证或被用户接受。必须先保存提供方报告才能审核。委派请求会在提供方启动前保存；拟用 `spawn` 子级 Session id 不代表已准入，外部提供方也不会虚构 DSH Session 身份。DSH 接受 activation 后命令即返回，后续结果记录独立继续。启动在调用提供方前被拒绝时会记录为未准入。如果 Codex 或 Claude Code 的启动调用在已开始调用提供方后拒绝，结果会保持未确认，因为外部运行可能已经启动；除非独立确认其未启动，否则不要重复任务。打开 Activity 不会重试。如果 `spawn` 准入状态不确定，`/activity sessions` 会显示拟用 id 是否对应已存储 Session 及其可用摘要元数据，但不会检查转录。找不到 Session 不代表启动失败。外部准入记录提供方适配器的 `SubagentRun.id`，不代表 DSH Session 或原生提供方对话 id。产物指针与报告分开保存，并明确指出它们与输出之间的关系未经验证。

-----

<a id="understand-the-implementation"></a>

目标可以设置 `freshSession: true` 并附带可选的有限 `handoff`。此时路由会创建新的根 Session，而不是复用空闲 Session；它保留所选目标的代理预设，在派发前把只读目标约束为只读权限，并把 handoff 写入投递的提示。新 Session 仍受相同的批准、Activity 关联、持久责任与硬性信封检查。若保留的上下文负担使当前 Session 的经济性不足，可使用这一显式选择，而不是自动回退。

如果协调 Session 本身有持久的支出信封，每个目标都必须明确给出 `hardTokenEnvelope`，且已有未结束目标与新增目标的信封总和不得超过协调者的剩余授权容量减去已配置的协调者保留量。已耗尽或用量未知的协调者会拒绝新的付费派发。这样可防止受治理的协调者通过省略字段来委派无界责任。

当目标在回合出错后处于空闲状态时，收集会显示该精确派发中 `ready` 的目标自述状态，作为仅状态证据，并明确标注回合未完成且该状态不是可归属的完成结果。其他非 ready 状态报告仍作为仅状态证据显示。

硬性信封观察在提供方结算与预留被拒时事件驱动：协调者会在每个目标达到 80% 阈值时收到一次复核通知，拥有自身信封的 Session 也会在自身信封达到 80% 时收到一次自身软审查；目标还会产生一次准入被拒通知和一次用量缺失通知。准入被拒通知要求协调者在所有者未要求时不接手目标的剩余工作，先说明进展，再派发范围更窄的后继职责或询问所有者；这是对模型的指引，并非强制限制。基于计时器的看门狗观察仍是补充回退，不会重复事件驱动的复核通知。派发评审还会显示受治理的协调者信封、保留量以及可供目标委派的容量。

硬性信封准入被拒时，还会记录一条持久的有限 `blocked` 目标状态，包含估算量、最大输出、已消耗量与限额。该终止记录无需另一次模型调用即可创建，且不代表完成。

## 了解实现

<details>
<summary>实现细节 — 点击展开</summary>

此命令仅供用户明确调用，不是模型工具。创建、列出和打开使用 `ctx.homeActivities`；上下文引用使用 `ctx.homeActivityAssociations`；战略重议读取一个已保存 episode，并追加一条独立记录；委派沿用 `ctx.subagents.startActivation` 生命周期，分别保存生命周期事实。DSH `spawn` 会在启动前捕获启动器的 profile bundle 选择和当前 Agent preset 的确切模块。重议不会读取仓库、启动工作、创建 Goal 或记录所有者决策。外部交接使用 `ctx.homeActivityHandoffs`。



| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | 命令注册、输入校验与用户可见结果 |
| [`src/responsibility-status.ts`](src/responsibility-status.ts) | 仅供目标 Session 使用并绑定实时 Session 与日志调用事件的状态工具 |
| [`src/coordination-targets.ts`](src/coordination-targets.ts) | 供协调已保存 Activity 的 Session 使用的只读目标清单 |
| [`src/coordination-workspaces.ts`](src/coordination-workspaces.ts) | 供任意实时根 Session 使用的只读 Workspace 清单 |
| [`src/coordination-responsibilities.ts`](src/coordination-responsibilities.ts) | 供协调 Session 使用的只读责任记录状态恢复视图 |
| [`src/objective-dispatch.ts`](src/objective-dispatch.ts) | 目标级责任、所有者授权、持久派发事实与带归属的结果收集 |
| [`src/delegation-command.ts`](src/delegation-command.ts) | 委派解析、生命周期与用户可见结果 |
| [`src/next-actions.ts`](src/next-actions.ts) | 根据已保存结果和已注册提供方路由生成只读恢复提示 |
| [`src/continuation-command.ts`](src/continuation-command.ts) | 解析明确的继续请求并复用现有提供方路径 |
| [`src/execution-selection.ts`](src/execution-selection.ts) | 捕获 DSH profile 和 preset，并进行保守的产品分类 |
| [`src/association-command.ts`](src/association-command.ts) | Workspace 和 Session 目录、引用命令与解析 |
| [`src/artifact-command.ts`](src/artifact-command.ts) | 用户关联的产物指针命令与显示 |
| [`src/review-command.ts`](src/review-command.ts) | 审核输入、持久化命令与结果显示 |
| [`src/handoff-command.ts`](src/handoff-command.ts) | 用户提供的外部交接命令与显示 |
| [`src/strategic-reentry-command.ts`](src/strategic-reentry-command.ts) | 历史简报重议生命周期、记录器守卫与决策显示 |
| [`tests/command.spec.ts`](tests/command.spec.ts) | 命令行为、安全失败与不执行断言 |
| [`apps/web/tests/home-activity-review.e2e.ts`](../../../apps/web/tests/home-activity-review.e2e.ts) | 通过组装后的 Web 应用和命令 RPC 验证处置与证据 |
| [`tests/delegation.e2e.spec.ts`](tests/delegation.e2e.spec.ts) | 通过宿主调用路径验证提供方委派成功与失败 |

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [Home Activity 服务](../../home/activity/README.zh.md) — 持久身份与已保存意图。
- [人工命令注册表](../commands/README.zh.md) — 命令注册与调用。
- [Home Activity 子系统](../../../docs/subsystems/home-activity.zh.md) — 领域与持久化语义。

-----

<a id="model-experience"></a>
## 模型体验

模型输入会间接通过显式的 `/activity assess`、`/activity delegate` 和 `/activity continue` 命令，以及符合条件目标 Session 的状态工具产生。

#### KV 缓存影响

显式评估会把 Activity 目标、所选 Workspace 根目录和已加载的 Sensemaking Skill 正文加入当前 Session。现有协调器只有在针对确切任务和所选仓库另行获得一次性批准后，才会为每个仓库启动一个只读 DSH 子级 Session；这些 Session 可以检查仓库来源，但不能实现或修改任一仓库。评估本身不会启动实现、授予写入权限或更改活动 Agent 现有的工具和权限。实现委派仍是单独的 Activity 操作，并使用其自身的提供方授权。只有存在已准入或结果未确定的 Activity 责任分配时，实时根 DSH Session 才会看到目标状态工具。该工具会追加进展、等待、可供审查、受阻或失败等自我报告状态；它不能分派工作，也不能更改完成、验证或接受状态。协调某个已保存 Activity 的实时根 DSH Session 还会看到目标清单工具，但前提是该 Activity 同时关联了这个 Session 和它自己的某个 Workspace——仅关联 Session 不授予任何内容，这与协调写入路径一致。该工具只列出有界的 Activity 元数据和每个关联根 Session 的 Workspace 标题，仅当两个关联 Workspace 标题相同时才打印确切 Workspace 路径，省略所有 Activity、Workspace 和 Session 标识，不读取任何 Session 内容，且不能启动、恢复或向任何 Session 发送消息。 重新审议会加入 Activity 意图、确切的历史简报记录、新问题和已加载的 Skill；它不会加载当前仓库数据。其请求守卫只允许结构化记录工具，并在认领该请求的轮次结束前拒绝所有仓库、提供方和委派工具。委派会启动一次提供方执行，并分别记录请求、DSH 准入和提供方报告，不会暗示结果已验证或被用户接受。继续请求会根据已保存目标、选定的描述性范围语句和用户下一步创建新请求，不会恢复先前的提供方执行。


## 已知限制与后续工作
<a id="known-limitations-and-deferred-work"></a>

Activity 范围说明描述请求的工作；它们不会更改提供方权限。`spawn` 由 DSH 运行时策略控制；`codex` 由 Codex 原生配置和指定权限模式控制；`claude-code` 遵循 Claude Code 原生配置和权限处理。

- Web composer 与 SDK session.run() 是受支持的交互界面；没有独立 Activity 浏览器或原生 Desktop 命令。SDK profile 必须加载 Home Activity 插件。
- 常设授权是仅用于只读与分析责任的候选机制。在 app-boot 下，每个 DSH home 会获取一个独占所有者的 Host 锁；多 Host、孤立预留与未知已结算用量的对账，以及带路径范围的 implementation 权限均不受支持。命令必须从被命名的监督 Session 发出；主体从该人类 `/activity` 命令通道记录，命令面不会独立验证所有者身份。
- 创建输入为 JSON 文本，且此命令不支持编辑或删除 Activity。`/activity continue` 会记录一项新的明确请求；选择描述性范围语句无法在语义上证明下一步符合该语句，也不会限制提供方权限。Codex 和 Claude Code 执行仍为一次性操作，Activity 无法恢复、检查或回滚它们。Session 目录只显示摘要元数据，不检查子级对话或证明提供方已准入。
- 评估要求两个已注册 Workspace 和接收 Agent 的 DSH Skill registry 中可用的两个 Sensemaking Skills。记录器会将仓库 id、`HEAD` 修订、工作树状态和观察时间绑定到来源 Session 中匹配的成功协调器工具结果，但不会独立检查来源内容、引用或发现。来源不可用、存在未提交变更、观察期间变化或稳定性未知时，简报必须标为不完整。已保存简报由 Agent 撰写，不是独立验证或用户接受；重新打开 Activity 不会重新检查仓库修订，因此当前适用性可能不确定。评估会安装与排队指令及其认领轮次绑定的请求级工具守卫。直到简报保存或取消、该认领轮次结束、已获准的协调器调用返回且已开始的保存落定之前，它会阻止无关的模型工具调用。未认领指令会在取消、过期、命令卸载、Agent 释放或重启/孤立清理时移除，因此不会在没有守卫的情况下执行。守卫不会更改已配置的权限；经批准的仓库分析会为每个选定 Workspace 启动一个只读 DSH 子级 Session。
- 战略重议要求两个 Sensemaking Skills 均可加载，但只使用已保存简报证据。其决定是 agent 撰写的建议记录，不是所有者决策、独立验证或用户接受；来源新鲜度仍未知。工具守卫会在重议期间阻止当前仓库读取和执行。持久化或已渲染交互测试不能证明实时战略有效性。
- 审核证据及其报告结果由用户提供，DSH 不会检查。用户更改处置前，当前状态保持待处理；报告执行成功不会自动接受结果。
- `/activity open` 会把已知的提供方停止原因显示为提供方报告的完成、失败、部分输出或拒绝；无法识别的原因仍显示为未知。可用时会显示报告来源和时间，以及不确定状态的来源类别和观察时间。DSH 不会检查已保存报告的新鲜度，因此报告可能已过时；打开 Activity 不会查询提供方后续状态，也不会重试工作。
- 对于待处理或状态不确定的启动，恢复提示只提供检查操作。只有已保存结果支持新工作且提供方路由已注册时，才会提示用户单独、明确地发起新请求；路由注册不代表凭据可用、用户同意、原生权限或已获准入。Activity 不提供停止操作，外部一次性运行没有 Activity 状态查询、转录检查或恢复操作。未知结果会继续保持未解决状态。
- 产品分类仅使用捕获的 bundle 列表或活动 preset 模块，以及产品提供的元数据。profile patch 和运行时 overlay 不参与分类；稳定标签仅适用于与已发布 profile 模板的 bundle 列表完全相同的情况，未分类的 preset 会显示为不可用。这些标签不代表沙箱隔离、权限强制执行或 Skill 资格。
- 产物位置、修订版和 Workspace 选择由用户提供。命令不会检查被引用的文件，也不会从 Workspace 目录推断 Git 根目录；缺少的修订版保持未知，指针不验证执行上下文或提供方输出。

- 外部交接的来源标签、摘要和产物引用均由用户提供；命令不会导入外部 transcript、同步外部 Session，也不会验证所报告工作的执行者。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文 — 点击展开</summary>

无。

</details>
