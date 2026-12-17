# Agent Note: ECC and ECC2 capability integration

Status: proposed

[English](2026-12-09-ecc-ecc2-capability-integration.md) | 中文

## Problem

[现有路线图](2026-11-10-modular-coding-environment-roadmap.zh.md)将 ECC 列为 Skill、专家、命令、hook、记忆及多 host 配置的候选来源，但未展开 ECC2 的控制平面机会或明确其对[拟议产品目标](2026-12-09-personal-agentic-development-environment.zh.md)的贡献。具体集成计划必须改善真实工作，而不重复 DSH 的 Session、Workspace、审批或 Activity 职责归属。

## Proposal

发展四个相关计划：工程能力集成、智能开发运营、开发智力与学习、异构 agent 互操作。优先直接复用与 DSH 原生组合；适配具体缺口，并针对真正独立的运行时评估可选联邦式集成。不整体引入 ECC，也不将这些计划作为 Superagent v1 条件。

[发展伙伴关系重构](2026-12-16-developmental-partnership-reconception.zh.md)保留 ECC 作为持续监督的可选工程贡献者。保留的证据是确定性 ECC Loader 组合与 ECC 引导的专家审查；它不是实时 ECC 模型审查，也不是目标责任上的运行时 Skill 贡献。[持续监督包](../../../../apps/cli/config/examples/persistent-supervision/SETUP.txt)现在校验紧凑的来源关联发展简报，但 ECC 工程实践仍只是建议而非权限。

### 来源与现有基础

采用 MIT 许可证的 ECC fork 快照[4adeee6732a12d1540f49a4d50a38ce8c97f9a53](https://github.com/ThorStarlord/ECC/blob/4adeee6732a12d1540f49a4d50a38ce8c97f9a53/README.md)在同一仓库中包含规范 Skill 库、专家定义、hook 与 Rust ECC2 alpha。其[DSH 集成指南](https://github.com/ThorStarlord/ECC/blob/4adeee6732a12d1540f49a4d50a38ce8c97f9a53/docs/DEEPSEEK-HARNESS-GUIDE.md)、[配置 Skill](https://github.com/ThorStarlord/ECC/blob/4adeee6732a12d1540f49a4d50a38ce8c97f9a53/skills/deepseek-harness-setup/SKILL.md)、[hook 生成器](https://github.com/ThorStarlord/ECC/blob/4adeee6732a12d1540f49a4d50a38ce8c97f9a53/scripts/dsh/generate-hooks-config.js)和[生成器测试](https://github.com/ThorStarlord/ECC/blob/4adeee6732a12d1540f49a4d50a38ce8c97f9a53/tests/scripts/dsh-generate-hooks-config.test.js)提供起点。指南针对较早的已验证 DSH 版本；文件存在及测试源码不能证明此 fork 或 Windows 上的行为。

DSH 已提供[文件系统 Skill 发现](../../../../packages/skill/skill-filesystem/README.zh.md)、[subagent provider](../../../../packages/subagent/README.zh.md)、[preset](../../../../packages/preset/README.zh.md)、[Profile 组合](../../../../docs/architecture.zh.md)、实验性[Claude Code hook bridge](../../../../packages/experimental/hooks-claude-code/README.zh.md)，以及将设计归因于 ECC 和 Superpowers 的受限[评审命令](../../../../packages/interaction/command-code-review/README.zh.md)。扩展现有评审路径，而非替换它。保留[显式 worktree 决策](../../implemented/feature/2026-09-13-explicit-worktree-creation.zh.md)，包括调用者权限，以及与清理、分配及分支集成的区分。

### 集成形式

| 形式 | 示例 | 选择条件 |
| --- | --- | --- |
| 直接复用 | 加载选定 ECC Skill。 | Host 与资源假设相符。 |
| 配置组合 | 组合 preset、命令及兼容 hook。 | 现有运行时服务足够。 |
| 行为适配 | 使用原生事件重新表达学习实践。 | 目标有价值但 host 机制不同。 |
| 原生能力构建 | 增加与职责关联的冲突视图。 | 已证明存在具有后果的原生缺口。 |
| 联邦式互操作 | 观察独立外部会话。 | 外部生命周期与权限必须保持独立。 |

### 能力集成组合

| 优先级与能力 | 来源与接收机制 | 有意义的成果 |
| --- | --- | --- |
| P0 Skill 互操作 | ECC、Superpowers、Sensemaking 经原生 Skill provider | 在真实工作中使用适当 Skill；验证优先级及资源。 |
| P0 工程专家 | ECC 定义经原生 preset 与 subagent | 在实际工具与权限内贡献相关工程成果。 |
| P1 Hook 与安全 | ECC 与 AgentShield 实践经 bridge 或原生事件 | 观察实际效果、拒绝、不支持事件及失败行为。 |
| P1 可移植知识 | ECC Memory Vault 经选择启用的 MCP | 召回和纠正带来源的相关知识，无跨项目泄漏或暗中提升为指令。 |
| P1 开发学习 | ECC instinct 与 Sensemaking 经原生观察 | 经佐证的经验影响获授权的后续活动，且可纠正。 |
| P2 评估 | ECC eval harness 与 ECC2 经 DSH 执行与 replay | 匹配条件的实际成果与负面证据；replay 本身不证明能力。 |
| P2 上下文优化 | ECC 模式经原生上下文和压缩职责归属 | 减少不必要上下文，同时保留约束与来源恢复。 |
| P2 Session 可观察性与 worktree | ECC2 经 Activity 工作区和显式 worktree 操作 | 识别真实阻塞、冲突或陈旧报告，并在授权内行动。 |
| P3 外部监督 | ECC 会话适配器与 ECC2 经可选观察适配器 | 真实外部运行保留身份、范围、新鲜度和不可用信号。 |
| 可选任务治理 | Dark Factory 经独立选择的关系 | 明确权限与证据交换；默认不迁移。 |

### 计划 A — 工程能力集成

构建首个可独立使用的 ECC–DSH 集成包。固定经过评审的 ECC 修订；选择有用的小型子集，如 TDD、验证、安全评审与架构审计；将相关专家（如 TypeScript 评审者）适配到现有受限 preset。保留仓库指令、Skill 优先级和规范 Sensemaking 来源。使用可选 Profile 组合或自定义 Skill 目录，不强制安装全部目录、不建立第二套注册表，也不从未经评审的 checkout 静默更新。

对于 hook，检查实际事件及工具名称映射。ECC 指南跳过 PreCompact、PostToolUseFailure 和 SessionEnd；bridge 缺少可读取的 Claude 式 transcript 路径。验证挂载配置、支持事件、Windows 命令执行、超时、权限及失败策略；从经过评审的建议性 hook 开始，缺失语义采用原生事件。不启用所有 hook，也不默认 hook 授予安全权限。

### 计划 B — 智能开发运营

ECC2 的[alpha 文档](https://github.com/ThorStarlord/ECC/blob/4adeee6732a12d1540f49a4d50a38ce8c97f9a53/ecc2/README.md)与[命令入口](https://github.com/ThorStarlord/ECC/blob/4adeee6732a12d1540f49a4d50a38ce8c97f9a53/ecc2/src/main.rs)提供生命周期、SQLite 状态、worktree 基础、模板、委派、收件箱分配、积压协调与风险可见性。其[HUD 契约](https://github.com/ThorStarlord/ECC/blob/4adeee6732a12d1540f49a4d50a38ce8c97f9a53/docs/architecture/hud-status-session-control.md)及[可观察性指导](https://github.com/ThorStarlord/ECC/blob/4adeee6732a12d1540f49a4d50a38ce8c97f9a53/docs/architecture/observability-readiness.md)提供有用状态模式，而非通过验证的集群管理证明。

通过现有 Session、Workspace 与 Activity 职责归属发展与职责关联的视图，呈现活动工作、依赖、证据新鲜度、待完成检查、阻塞、资源使用及 worktree 冲突。填补具有后果的缺口前先检查现有信号。复用获授权的显式 worktree 创建；分支权属、重叠写入、清理、合并及取消仍为不同决策。验证独立并行工作、依赖、停滞执行者和变化 checkout。监督者须识别状况并适当响应，而非仅显示状态颜色。

### 计划 C — 开发智力与学习

将 ECC 的[Memory Vault](https://github.com/ThorStarlord/ECC/blob/4adeee6732a12d1540f49a4d50a38ce8c97f9a53/docs/design/ecc-memory-vault.md)、[持续学习](https://github.com/ThorStarlord/ECC/blob/4adeee6732a12d1540f49a4d50a38ce8c97f9a53/skills/continuous-learning-v2/SKILL.md)及[评估框架](https://github.com/ThorStarlord/ECC/blob/4adeee6732a12d1540f49a4d50a38ce8c97f9a53/skills/eval-harness/SKILL.md)与 Sensemaking 一同评估。Session 事件是执行证据；可移植记忆是上下文数据，受治理的仓库知识在其范围内保持权威。保留来源标识、范围、保留期限、访问、替代与纠正机制。检查进程身份及根目录约束后，从选择启用的项目范围 MCP 访问开始；不写入用户范围，也不自动提升不受信任的指令。

区分观察、假设、暂定经验、经佐证知识和受治理的行为变更。ECC2 有界评估器比较已记录的测量及注册表晋升；它不执行候选 agent 或自动部署其配置。未来评估须将证据绑定到实际配置与执行，允许纠正或回滚，并保留负面结果。置信分数本身不改变策略。

[自适应开发智力计划](2026-12-12-adaptive-developmental-intelligence.zh.md)将比较扩展至 Hermes Agent 的经验学习、Mnemosyne 的记忆后端、SkillOpt 的暂存式 Skill 演进和 Harness² 的递归 harness 实验。区分 ECC 工程实践与 ECC2 运营职责及这些候选能力。选择接收权属前比较重叠的记忆与学习机制，复用 DSH 原生 Skill 和评审路径。首个 ECC 集成包与组合式 Superagent 候选记录于[PR #84](https://github.com/ThorStarlord/deepseek-harness/pull/84)和[PR #87](https://github.com/ThorStarlord/deepseek-harness/pull/87)；两者均不证明更广泛学习组合已获采用。

### 计划 D — 异构 agent 互操作

DSH 的[Codex provider](../../../../packages/subagent/subagent-codex/README.zh.md)与[Claude Code provider](../../../../packages/subagent/subagent-claude-code/README.zh.md)提供有界原生委派，而非对独立启动的持久会话的无限制监督。评估 ECC 的[规范会话适配契约](https://github.com/ThorStarlord/ECC/blob/4adeee6732a12d1540f49a4d50a38ce8c97f9a53/docs/architecture/session-adapter-contract.md)与 ECC2 作为可选观察后端。先只读观察真实外部运行，保留运行时、仓库、checkout、会话、任务、观察时间、输出与不支持或陈旧信号。

若观察确有用处，再单独设计启动、停止、恢复、派发与取消，并明确认证、授权、幂等、失败及恢复契约。不让两个控制器独立修改同一会话，不将状态视为授权，也不直接写入 ECC2 数据库。Pi 与 OpenCode 仍是选择性互操作或设计参考候选；Dark Factory 在其关系被另行选择前保持独立。

[异构执行环境编排提案](2026-12-12-heterogeneous-execution-environment-orchestration.zh.md)区分 agent 运行时联邦、执行世界放置及 DSH 本身在 Codex Cloud 内的运行。评估现有[POSIX SSH 提供者](../../implemented/architecture/2026-09-11-posix-ssh-runtime.zh.md)对持久远程执行的适用性；将托管云任务视为生命周期及访问契约尚未验证的独立环境。从获授权观察和有界可行性试点开始，再仅设计有用的缺失操作。不假定 ECC2 适配器授予远程执行权限，也不假定 SSH 提供者可控制任意云任务。

### 首个实现与评估

选择具有能识别缺陷的成果的真实有界开发修改。当比较影响决策时，对比普通 DSH、配备选定 ECC 能力的 DSH，以及同时配备 ECC 与 Sensemaking 的 DSH。保留基线、来源修订、任务范围、模型配置、工具和相关投入限制。记录实际成果、遗漏缺陷、评审质量、不必要工作、上下文使用、所有者干预及不利影响。小型试点属于定性证据，而非统计性能声明。隔离的构建可独立于 Superagent v1 推进；集成到活动分支栈须有相关兼容证据并遵循现行评审策略。

## Alternatives considered

**ECC2 作为主要外部控制器。** 若跨 harness 集群需求成为主导则保留为替代方案；它可减少 host 依赖，但与 DSH 原生监督和生命周期权属重叠。

**选择性原生适配。** 原生工作的优先候选；复用现有服务并补足缺失能力。保留原生生命周期事实来源，但带来适配与维护成本。

**联邦式集成。** 真正外部会话的优先候选；保留外部生命周期权属，从观察开始，再考虑获授权操作。分布式恢复、新鲜度及权限需要验证。

**整体 ECC2 集成或自动学习。** 暂缓至实际需求及逐项能力证据足以支持迁移或晋升；alpha 状态和现有 DSH 权属不足以支持整体引入。

## Acceptance criteria

保留原路线图、[Superagent 实际使用构想](https://github.com/ThorStarlord/deepseek-harness/pull/81)及 v1 完成范围。集成组合为每项能力明确来源、接收权属、成果和证据限制。首个集成包可选、可逆、固定来源，具备真实任务中的 Skill 使用或专家贡献证据。后续计划分别建立实际使用与失败证据，而非仅依据安装、适配器存在或测试通过。除非具体 fork 修改值得其成本，否则保持 ECC 跟踪上游；复用前检查来源许可证和供应链完整性。

## Risks

大型目录妨碍选择；特定 host 指令可能不适用。Hook 执行代码且失败时可能放行。记忆可能泄露项目数据或注入指令。ECC2 alpha 可能具有不兼容的进程、worktree 与恢复语义。通过固定且经评审的子集、有界权限、负对照、不受信任的上下文数据和初始只读外部界限降低风险。并行规划不得扩大 v1 或改变运行时权限。
