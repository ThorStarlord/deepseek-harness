# Agent Note: Adaptive developmental intelligence and recursive self-improvement

Status: proposed

[English](2026-12-12-adaptive-developmental-intelligence.md) | 中文

## Problem

Superagent 协调与首个 ECC 工程集成包使有界开发工作的组织与验证成为可能，但本身不会将经验转化为更好的战略判断、持久理解、更强的 Skill 或更优的 harness 配置。把各种适应都视为记忆，或导入多个完整 agent 框架，会掩盖不同成果并重复权属。

## Proposal

将 DSH 发展为具有三项互补目标的个人软件开发环境：有效的开发能动性、累积开发学习，以及开发手段的递归改进。扩展[个人 agentic 开发环境](2026-12-09-personal-agentic-development-environment.zh.md)、[ECC 与 ECC2 集成计划](2026-12-09-ecc-ecc2-capability-integration.zh.md)及[模块化编码环境路线图](2026-11-10-modular-coding-environment-roadmap.zh.md)。所有者认可这一方向；具体实现、权限、集成及提升决策仍各自独立。这不是新的 Superagent v1 完成条件。

[发展伙伴关系重构](2026-12-16-developmental-partnership-reconception.zh.md)依据 Generation 5 接收证据协调本计划。其修正后的已知协调者支出为跨四个 Session 的 1,587,395 tokens，其比较发现是负面的：整合监督尚未在可比工作上确立比普通直接编码 agent 更低成本或更好成果。因此项目 F 与持久理解项目仍由实际接收证据治理，而不是由机制可用性治理。

### 当前起点

在所检查的 2026-12-12 仓库状态中，[PR #85](https://github.com/ThorStarlord/deepseek-harness/pull/85)、[PR #84](https://github.com/ThorStarlord/deepseek-harness/pull/84) 和 [PR #87](https://github.com/ThorStarlord/deepseek-harness/pull/87) 均为开放的草稿候选。其报告描述了有界 Superagent 协调、六个可选 ECC 派生 Skill、受限评审及含连续性修正的组合使用。这些是候选层面的报告成果，不代表规范集成、稳定 Host 采用或比较收益的证明。整合并验证组合候选；保留需所有者协助的恢复及收集限制、来源标识问题和受保护评审义务。保留[递归实际使用提案](https://github.com/ThorStarlord/deepseek-harness/pull/81)及[基于成果的里程碑](https://github.com/ThorStarlord/deepseek-harness/pull/74)。

在 `sync/rc4` 上，可选且默认关闭的 [`@deepseek-ai/dsh-superagent-home`](../../../../packages/experimental/superagent-home/README.zh.md) bundle 以实验形式提供选定的 Hermes Agent 能力的 DSH 原生实现：`MEMORY.md`/`USER.md` 记忆与需所有者批准的 `memory_propose`、按 Activity 范围的 SQLite FTS5 `activity_session_search`、需所有者批准的 `skill_manage`/`skill_curation`，以及需显式启用的仅提案 curator。该 curator 使用仅可调用两个暂存工具的隔离 reviewer，限制提案数与 transcript 输入，并通过 token meter 执行估算性硬 token 包络（包括每个请求的输出额度）；额度耗尽或用量未知时拒绝后续请求。它绝不会接受提案；启用 curator 行后，所有者发起的 `/curator pending`、`/curator accept <id>` 与 `/curator reject <id>` 命令可按 id 决定其暂存记录，且不存在面向模型的接受工具。自主无预算后台循环和消息网关尚未提取。这实现了计划 B 与 C 的部分内容；需所有者批准的 Skill 编写不是 SkillOpt 的评估驱动 Skill 演进，Mnemosyne、SkillOpt 与 Harness² 仍仅属提案。这些是实现切片，不是各计划所需的实际使用证据。

原生 `dsh-v0.3.0-rc.4` 提供可选的 Change requests & worktrees、Connectors、Auto review、Timeline 和 Session auto-resume，按需安装的 Codex 与 Claude Code subagent bundle，以及默认开启的 Computer use。这些减少了计划 F 与 H 的特定执行基础缺口，但不提供责任选择、冲突感知监督、证据对账或任务权限。[比较协议](../testing/2026-12-22-superagent-home-supervision-comparison.zh.md)草拟了检验现有能力是否值得继续提取的有界测试；该协议尚未执行。

### 不同的开发职责

| 职责 | 改进对象 | 候选贡献 |
| --- | --- | --- |
| 情节记忆 | 相关既往经验与回忆 | Mnemosyne、Hermes、ECC |
| 语义理解 | 带来源的产品、领域与仓库知识 | Sensemaking |
| 程序性学习 | 完成重复工作的可复用实践 | Hermes、ECC |
| Skill 演进 | 特定 agent 能力与指令 | SkillOpt、Hermes |
| 方法论发展 | 智力活动及其情境化选择 | Sensemaking |
| 战略学习 | 有依据的未来方向与开发判断 | Sensemaking |
| 组织学习 | 职责分配、依赖及监督 | Superagent、ECC2 |
| Harness 优化 | 提示、工具、专家、记忆及运行时组合 | Harness² |
| 实验学习 | 通过受控干预获得因果理解 | Harness²、Autoresearch |
| 产品开发 | 实际受益者成果及新可能性 | 组合环境 |

被记住的事件不一定构成有依据的经验；更高分数不一定代表更好的方法或产品。区分观察、解释、候选经验、经评审知识、候选变更和已批准行为。学习可能产生拒绝或问题转变，而非修改。

### 候选来源组合

| 来源快照 | 有用贡献 | 初始集成与限制 |
| --- | --- | --- |
| [Sensemaking Skills](https://github.com/ThorStarlord/sensemaking-skills/blob/cd76840b46f03c775bd6ca66dc783921233c7002/README.md)（MIT） | 仓库理解、战略探索、智力评审、语义知识、SCL 与 AMS | 从规范来源和原生 Skill 发现开始；评估输出质量及所需参考资料。RC5 开发不属于已验证发布。 |
| [Hermes Agent](https://github.com/ThorStarlord/hermes-agent/blob/5654c0e67bb74b71efec76e48a95b251eda1eba9/README.md)（MIT） | 从经验获得 Skill、记忆整理、跨 Session 回忆与持续运行 | 评估选定学习模式及[记忆提供者生命周期](https://github.com/ThorStarlord/hermes-agent/blob/5654c0e67bb74b71efec76e48a95b251eda1eba9/agent/memory_provider.py)；默认不导入 gateway、运行时或凭据权属。 |
| [Mnemosyne](https://github.com/ThorStarlord/mnemosyne/blob/9e84a3aa945dcf90fe379c7090e3fca8cfc96988/docs/architecture.md)（MIT） | 基于 SQLite 的工作与情节记忆、混合检索及整合 | 比较项目范围内可选 MCP 后端、ECC Memory Vault 与 Hermes 记忆。可选同步、嵌入及摘要可能联系外部服务。 |
| [SkillOpt](https://github.com/ThorStarlord/SkillOpt/blob/db46cd9ae7ce12f1dbd73c945185816aa738751d/docs/sleep/README.md)（MIT） | 离线收集、重放、留出集评估及暂存 Skill/记忆变更 | 验证[现有 DSH 插件与 Skill](https://github.com/ThorStarlord/SkillOpt/tree/db46cd9ae7ce12f1dbd73c945185816aa738751d/plugins/dsh)。所列适配器不证明原生 DSH 会话记录摄取能力。真实重放可能发送片段并产生模型成本；初期保持自动接纳关闭。 |
| [Harness²](https://github.com/ThorStarlord/harness2/blob/6868817518876de8fd170c6a8354daca273b6191/README.md)（Apache-2.0） | 任务级 Propose–Probe–Compose 与跨任务 harnessing 级递归 | 将有界对比实验适配至隔离的 DSH 配置；不继承无限制联网、禁用 Codex sandbox 或基准执行器假设。 |
| [ECC 与 ECC2](2026-12-09-ecc-ecc2-capability-integration.zh.md) | 工程实践、instinct、Memory Vault、评估及开发运营 | 保留所选原生 Skill 的已验证范围；评估重叠机制而非安装所有能力。 |

来源快照是检查参考，不是依赖选择或已验证实现。复用前重新核对许可证、相关源码及 host 兼容性。Autoresearch 仍是实验方法参考，而非选定模型训练依赖。Archon 与 BMAD 可为可重复工作流和适度方法论提供参考。Dark Factory 保持独立，除非所有者另行选择其他关系。

### 有效关系与权限

Superagent 组织开发职责。Sensemaking 提供智力理解、探索和判断；ECC 提供工程专业能力。原生 DSH 的 Session、Workspace、Activity 职责、仓库证据及权限权属保留执行与问责。利用现有记录捕获具有后果的经验。候选记忆支持回忆，智力专家判断含义和适用性，SkillOpt 可提出暂存式 Skill 变更，Harness² 可比较候选配置。接纳有用变更前协调实际成果与不利影响。改进后的能力支持未来工作。

这些是可选的协作职责，而非强制阶段或第二套编排系统。区分规范 Sensemaking 来源、当前仓库指令、经评审知识及可变上下文记忆。历史记录、检索文本、专家建议和拟议改进均不授予权限。任何学习过程均不得隐式扩大文件系统访问、放宽评审或授权策略、访问凭据、安装 hook、修改受保护配置、发布、合并或提升在线 Host。提供检查、纠正、拒绝、来源标识与回滚；保留项目及主体界限。

### 后续计划

| 计划 | 首项有界职责与有意义成果 |
| --- | --- |
| A — 战略智力能力集成 | 通过原生发现使用固定规范来源的 Sensemaking 专家（初期为 Development Strategy Review）；在真实工作上展示基于来源的评审及有依据修正。发展以战略理解与探索指导 ECC 辅助构建，不增加竞争性控制器。 |
| B — 持久开发记忆 | 比较 Mnemosyne、Hermes 与 ECC Memory Vault 的项目范围回忆、纠正、隔离与来源新鲜度。受治理语义知识保留在 Sensemaking；依据有用证据选择接收权属。 |
| C — 经验学习 | 采用 Hermes 学习模式和 Sensemaking Continuous Learning，从实际 DSH 工作提炼一项有依据经验，记录条件与反证，验证其后续使用或有理由的拒绝。 |
| D — 评估驱动 Skill 演进 | 验证现有 SkillOpt DSH 集成，判断原生 Session 收集需求，以有界任务集和留出验证子集重放，暂存改进，记录有依据的接纳或拒绝，不自动修改在线指令。 |
| E — 递归 harness 优化 | 使用一次性 DSH 配置，将有界提示、Skill、专家或工具指导变更与完整基线比较。保留证据、成本、回归和无效果结果；仅在有依据时扩大组件范围。 |
| F — 自适应开发监督 | 从真实使用发展日常自主收集、依赖处理、worktree 冲突识别、停滞工作恢复及职责选择。参考 ECC2 运营和 Dark Factory 概念，不重复其状态或假定任务权限。 |
| G — 互惠开发智力 | 验证一次真实开发过程：智力与工程能力改进产品，具有后果的经验揭示缺陷或新机会，有依据的 Skill、方法或 harness 变更促成更丰富的后续成果。 |
| H — [异构执行环境编排](2026-12-12-heterogeneous-execution-environment-orchestration.zh.md) | 验证有界 Godot 与 Ren'Py 远程验证、隔离 Superagent 运行及有依据的混合开发过程。依据观察能力及权限选择执行放置，保留产物标识并协调远程连续性，再构建通用编排。 |

### 开发顺序与优先级

保留现有路线图分类及六个拟议的基于成果的里程碑。以下顺序细化其后续机会，不重新编号或取代这些里程碑。独立有价值的工作可并行推进；不将所有后续能力设为日常编码或 Superagent v1 采用的前提。

| 顺序 | 成果 | 处置 |
| --- | --- | --- |
| 1 | 多模型执行基础 | 既往试点已展示 |
| 2 | Superagent 有界协调 | 已报告候选实现 |
| 3 | 首个 ECC 工程集成 | 已报告候选实现 |
| 4 | 规范集成及日常运营采用 | P0；受保护评审和状态转移仍待完成 |
| 5 | 战略智力 | P1；计划 A |
| 6 | 持久开发知识 | P1；计划 B 与规范语义知识 |
| 7 | 经验学习与 Skill 演进 | P1 SkillOpt 验证；P2 学习过程 |
| 8 | 递归 harness 改进 | P2；计划 E |
| 9 | 自适应开发监督 | P2；计划 F，日常使用有依据时可提前 |
| 10 | 互惠开发智力 | 后续成果；计划 G |
| 11 | 持续任务及产品组合监督 | 明确权限下的长期目标 |

从精确集成候选、日常使用和小型 Sensemaking 评审试点开始。并行检查并验证现有 SkillOpt 插件，评估一次项目范围内的记忆检索与纠正过程。依据实际受益者价值与观察选择后续构建。在建立有用适应能力前不构建优化框架。

计划 H 是跨领域计划而非替代里程碑。在实际访问及前提允许时，开展独立低成本可行性试点（P1）：无头 Godot、Ren'Py CLI 与 Codex Cloud 内的 Superagent。依据有用试点证据发展混合验证及远程连续性（P2）；持久跨环境委派属于另行具备依据的集成决策。保留 P0 集成及日常采用。

### 评估与接纳

当比较能改变决策时，使用完整的日常 DSH 基线和固定来源的候选。记录任务、仓库及 Session 标识、模型、工具、权限、投入或成本、所有者干预、实际成果、漏检缺陷、不利及无效果结果。区分确定性接线检查、真实模型证据与比较判断。留出集验证应采用任务相关成果，而非仅指令格式检查。保留其他解释，不将分数转化为自动策略决策。实验规模应匹配主张；日常使用可提供充分证据时选择直接可逆构建。

对 SkillOpt 和 Harness²，在在线状态之外暂存候选变更。默认显式评审与获授权接纳，保留原始字节、范围、来源版本和恢复能力。未经数据及适用权限审查，不向外部模型发送敏感 Session 片段。真实调用前确认提供者兼容性，采用现有选定模型策略及有界预算。评估器或记忆写入不能代替受保护评审。

## Alternatives considered

**将所有框架作为平级系统安装。** 拒绝强制整体集成：重复注册表、运行时、记忆、调度及权限会增加成本和歧义，却无已证实收益。

**把学习视为共享记忆数据库。** 拒绝这一混淆。回忆、受治理理解、程序性 Skill 演进及方法论创造需要不同判断和生命周期。

**自动优化在线 harness。** 拒绝作为初始策略。局部改进或验证分数不能证明安全敏感修改或生产采用正当。隔离且可逆的候选保留证据与控制。

**使用前完成所有优化计划。** 拒绝作为前提。真实使用和有界保留改进是主要开发机制。

## Acceptance criteria

可从路线图、个人开发环境、ECC 计划和 fork 基础发现本提案；保留既有承诺、双语配对及受保护界限。所列候选来源与计划保持可区分。每个实现增量须展示自身来源标识、实际使用、相关失败控制、证据限制及权限处置。记忆试点展示回忆、纠正及项目隔离；Skill 演进试点展示暂存候选评估及有依据的接纳或拒绝；harness 实验展示比较行为及成本并披露回归。组合开发必须产生真实工程或产品成果，而非仅安装能力。文档接纳不等于运行时实现。

## Risks

重叠控制器与无界优化可能挤占有效工作。持久记忆可能保留陈旧主张、私人数据或注入指令；外部重放可能披露片段或产生费用。学得指令可能过拟合狭窄基准、降低能力或与当前权限冲突。隔离试验、精确来源标识、适度评估、有界数据访问、负面证据、显式接纳和回滚可缓解风险。现有机制足以达成成果时推迟额外基础设施；保留外部系统持续独立的可能性。
