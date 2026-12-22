# Agent Note: Personal agentic development environment

Status: proposed

[English](2026-12-09-personal-agentic-development-environment.md) | 中文

## Problem

[模块化编程环境路线图](2026-11-10-modular-coding-environment-roadmap.zh.md)将 DSH 选为共同执行基础。Superagent 减轻所有者的协调负担，但派发和收集任务本身并不等于成功的产品开发。智力、工程、开发运营及学习能力需要统一的目标所有者体验，而非仓库清单。

## Proposal

发展以软件开发为专长的个人 agentic 开发环境。所有者负责产品目的、优先级和具有重大后果的决策；agent（智能体）在明确授权内逐步承担智力、工程和开发运营职责。Activity 工作区仍可供直接检查与操作，同时 Superagent 减轻所有者的日常协调负担。本提案不选择超出软件开发范围的通用个人 agentic 环境。

[发展伙伴关系重构](2026-12-16-developmental-partnership-reconception.zh.md)依据 Generation 5 证据修订本提案。主导产品是个人发展伙伴；持续监督是其当前实现；协调是组成能力。本说明保留产品方向与所有者体验纲要；重构拥有八个问题的回顾、A/B/C 架构方案、持久理解恢复与比较经济发现。

### sync/rc4 上的当前实现基础

在 `sync/rc4` 上，[路线图状态](2026-11-10-modular-coding-environment-roadmap.zh.md)记录了当前实验性与原生能力。选定的 Hermes Agent 记忆、回忆、Skill 编写与提案整理能力以实验形式存在于可选且默认关闭的 Superagent Home bundle 中；自主无预算后台循环和消息网关尚未提取。原生 `dsh-v0.3.0-rc.4` 提供可选的 Change requests & worktrees、Connectors、Auto review、Timeline 和 Session auto-resume，按需安装的 Codex 与 Claude Code subagent bundle，以及默认开启的 Computer use。这些是执行基础；它们并未确立无需手动转交报告的协调多仓库目标过程，也未确立 Superagent 对 worktree、重启与授权的监督。

### 所有者体验

所有者要求协调修改两个仓库。Superagent 恢复目标和相关约束，识别依赖，选择适当专家和方法，形成有界职责，通过现有协调机制委派，收集可追溯来源的结果，并区分自报结果与已验证效果。它安排有依据的评审和修正，并提出或执行下一项获授权的行动。所有者无需转述报告即可检查职责、分支、证据及待决事项。这是目标使用过程，而非已发布行为的声明。

若执行者受阻、外部会话无法访问或来源修订变化，应保留未解决职责，区分不确定性、失败与完成。独立且获授权的工作可继续；依赖性修改必须等待真实前提。重启不得重复结果不确定的派发。恢复的结论属于历史记录，直至检查其来源身份与适用性。

### 监督层级

| 层级 | 所有者活动 | 所需成果 |
| --- | --- | --- |
| 辅助开发 | 指挥单项编程任务。 | 可检查的有界结果。 |
| 委派开发 | 分配职责。 | 获授权的执行及可追溯来源的结果。 |
| 目标监督 | 指挥一个开发目标。 | Superagent 组织组成职责并返回有用结论，无需手动协调。 |
| 任务监督 | 指挥持续开发。 | 在明确的持续或可续期授权下调整后续目标。 |
| 产品组合监督 | 指挥多个软件产品。 | 管理竞争性优先级及依赖，不混淆各自权限与状态。 |

Superagent v1 保留以对话为主的有界目标监督。[实际使用构想](https://github.com/ThorStarlord/deepseek-harness/pull/81)和[对话式候选实现](https://github.com/ThorStarlord/deepseek-harness/pull/82)区分每个目标一次提示所获的一次审批与后续轮次的持续授权。具有修改范围的工作保留经认证的 Responsibility Manager 路径和目标权限。任务与产品组合监督属于后续发展方向，而非 v1 要求。

### 职责架构

| 职责 | 拟议归属或来源 | 界限 |
| --- | --- | --- |
| 产品方向 | 所有者 | 受保护决策与已委派裁量权保持区分。 |
| 战略理解 | Superagent 与可选 Sensemaking Skills | 指导不授予权限，也不替代判断。 |
| 工程实践 | 配备选定 ECC 与 Superpowers 能力的 DSH agent | Skill 和专家定义不拥有运行时权限。 |
| 开发监督 | Superagent | 形成、组织、评估并调整职责。 |
| 运营问责 | Responsibility Manager 及 DSH 原生职责归属 | 保留分配、范围、授权、进度、来源和恢复。 |
| 执行 | DSH 与包括 Codex 和 Claude Code 在内的独立原生运行时 | 保留各 host 的认证、工具和权限控制。 |
| 扩展开发运营 | 选定 ECC2 能力 | 适配原生缺口或连接外部会话，不重复生命周期权属。 |
| 持久任务治理 | 可选 Dark Factory 关系 | 在另行选择之前保持独立；不暗含 Campaign 权限。 |

集成通过拥有相应职责的机制组合能力；无需合并仓库、引入所有功能或为全部工作选择单一运行时。保留规范 Sensemaking 来源，并区分运行时、智力、协调、修改及发布权限。

### 后续开发里程碑

保留[PR #74](https://github.com/ThorStarlord/deepseek-harness/pull/74)提出的六个基于成果的里程碑与[PR #81](https://github.com/ThorStarlord/deepseek-harness/pull/81)的产品职责区分。下列成果细化并扩展这些方向；战略连续性、经评审的开发、远程监督及自适应开发自主性仍然相关。顺序可以调整，独立有价值的增量可并行推进。

| 后续成果 | 有意义的完成 |
| --- | --- |
| 集成工程智力 | 真实开发目标使用适当 ECC、Superpowers 或 Sensemaking 能力，产生实际修改并证明有用评审或验证。 |
| 集成开发运营 | Superagent 监督并行工作、依赖、冲突、停滞执行者及获授权的 worktree 隔离。 |
| 开发知识与连续性 | 跨开发过程恢复带来源的知识，观察纠正仅影响获授权的后续工作。 |
| 自适应开发智力 | 通过实际使用将有依据的 agent、方法或配置变更与完整基线比较，包含负面或无差异结果。 |
| 异构 agent 监督 | 观察原生 Session 和真实独立外部会话，保留各自身份、新鲜度、权限与不可用信息。 |
| 持续任务与产品组合开发 | 在另行设计并实际验证的授权范围内跨开发过程调整目标及职责。 |

当前目标路径不建立更广泛的任务权限。Dark Factory 依据[fork 基础](../../../../docs/fork-foundation.zh.md)保持独立。

[异构执行环境编排提案](2026-12-12-heterogeneous-execution-environment-orchestration.zh.md)通过环境感知的执行放置扩展异构 agent 监督。所有者最终可将工作指向获授权的云任务、持久远程 Host 或本地专门环境，再以远程与本地证据协调精确源码及产物标识。云任务内运行 Superagent 与持久 Superagent 向云任务委派是不同的尚未验证能力。保留原生执行世界、Session 与权限权属。

### 实际使用与开发学习

区分程序性学习（更好的工作流）、工程学习（技术原因及实践）、战略学习（更好的方向）、方法学习（更好的智力活动）、协调学习（更好的职责分配）、产品学习（理解受益者）和 harness 学习（更好的执行安排）。每类学习均需要相关观察、解释性判断、明确适用范围及接收方的实际使用。记录所有者干预、实际成果、遗漏缺陷、不必要投入及负面或无差异证据。重复与置信度本身不证明正确性，也不授权行为变更。

[自适应开发智力计划](2026-12-12-adaptive-developmental-intelligence.zh.md)扩展该产品构想，加入累积开发学习以及 Skill、智力方法和 harness 配置的递归改进。原生 DSH 保留执行、Session 与权限权属；可选学习和优化能力提供证据及待接纳候选，而非竞争性控制器。所有者可以检查、纠正、接纳或拒绝拟议变更。有效开发、回忆、经验提炼、方法发展和优化仍是不同成果。

### 并行开发路径

继续以 Superagent v1 的实际使用与修正作为主线。独立发展[ECC 与 ECC2 能力集成计划](2026-12-09-ecc-ecc2-capability-integration.zh.md)，并在不依赖当前 Superagent 候选或破坏其稳定性时构建小型有用增量。集成属于后续发展机会，而非额外的 v1 完成条件。保留[PR #63](https://github.com/ThorStarlord/deepseek-harness/pull/63)和[PR #64](https://github.com/ThorStarlord/deepseek-harness/pull/64)中的现行评审与受保护状态转移策略。

## Alternatives considered

**将 Superagent 作为整个产品。** 改为保留其中央监督能力；专长、执行、知识与问责具有不同职责。

**实际使用前采用全部外部框架。** 拒绝这一前提；原生机制与可逆增量现在即可产生有价值的证据。

**通用个人 agentic 环境。** 暂缓更广泛范围；软件开发是主导活动，可扩展性不意味着选择新领域。

## Acceptance criteria

路线图与 fork 基础文档使本提案可被发现，但不将其转化为常驻指令。构想区分日常及变化情况下的使用过程、监督层级、权属、界限和可观察后续成果。各实现增量在自身范围内建立证据，并区分提案、实现、观察到的使用、验证、接纳和受保护发布。本文档不证明运行时集成。

## Risks

扩展愿景可能拖延 v1、诱发重复控制平面或将历史报告视为权威。保留 v1 范围、现有权属、信任界限与明确授权。额外层次带来维护、延迟及权限复杂性；现有机制能实现相同成果时优先直接使用。
