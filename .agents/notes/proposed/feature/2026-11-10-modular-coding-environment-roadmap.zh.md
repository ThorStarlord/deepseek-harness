# Agent Note: Modular coding environment roadmap

Status: proposed

[English](2026-11-10-modular-coding-environment-roadmap.md) | 中文

## Problem

所有者已选择 DeepSeek Harness（DSH）作为模块化编程 agent 环境的共同执行基础。仓库已经提供模型适配器、agent 委派、Skill、工作区、持久 Session 等可组合能力。其他仓库描述了更多技能、工作流、运行时扩展、请求接入、语义知识和任务协调能力，但仓库名称本身不能证明 DSH 缺少这些能力，也不能证明上游实现可以原样复用。

若没有一份长期维护的说明，记录当前能力、所有者选定的方向、候选来源和待决问题，后续工作可能把已完成的连接试点误认为多仓库产品，重建 DSH 已有机制，或在没有所有者决定的情况下让 DSH 与独立系统耦合。

## Proposal

保持 DSH 为共同执行基础，并有选择地适配能够带来明确用户或维护者价值的能力。将本路线图视为暂定的构建顺序和决策背景，不把它当成实现所有条目的授权，也不要求机械地按列表顺序实现。

选择下一项责任时，应先明确一个范围有限的结果，确认相关 DSH 机制与来源证据，指出权限和集成依赖，并在实现前设定可观察的验收标准。当真实依赖、用户需求或已验证的复用机会改变构建选择时，应重新评估顺序。

### 产品方向与能力状态

所有者选定的方向是模块化编程环境：可将多个模型和 agent 运行时与多个仓库中的工作组合成连贯的开发流程。用户应能组合可复用的 Skill、专用 agent、命令和可配置 hook；跨 Session 恢复有界工作；并使用自适应委派、上下文管理、记忆、学习、可观察性、验证、权限和证据来源记录。高级 Sensemaking 与持久任务协调仍属于可选能力。

所有者确认的 Windows 多模型试点已经完成。该试点建立了多模型委派基础；它没有证明一次对话可以编排多个仓库、原生 Session 共享、provider 认证或权限策略共享，也没有确立与任务控制系统的关系。

| 状态 | 现有能力 | 证据的限制 |
| --- | --- | --- |
| 已由完成的试点验证 | DSH 可通过多个模型/运行时集成委派工作；参见[原生 Codex](../../../../packages/subagent/subagent-codex/README.zh.md)和[Claude Code](../../../../packages/subagent/subagent-claude-code/README.zh.md) provider。 | 各 provider 保留自己的 host Session、认证、设置和执行控制。试点完成不等于实现了跨仓库编排或共享权限。 |
| 已演示的 Priority 2 切片 | Web profile 提供 `/review`，组合了可复用 reviewer Skill、受限子 preset 和建议性质的证据 hook；参见 [`dsh-command-code-review`](../../../../packages/interaction/command-code-review/README.zh.md)。 | 这是一个只读工作流，通过生产 Loader 和 AgentLoop 配合确定性模型 adapter 验证；它并未完成整组可复用能力，也未验证实时模型或原生 provider 行为。 |
| 可复用指令与 agent | [文件系统 Skill provider](../../../../packages/skill/skill-filesystem/README.zh.md)、[subagent providers](../../../../packages/subagent/README.zh.md)和[agent preset](../../../../packages/preset/README.zh.md)可加载可复用指令并组合子 agent。 | 不能假定不同 host 的发现方式和 Skill 行为相同；应逐一验证目标 host。 |
| 用户命令与扩展点 | DSH 提供[交互命令](../../../../packages/interaction/README.zh.md)、Cordis 插件组合与事件，以及若干实验性兼容集成。 | 这些机制尚未组成统一的 hook API；hook 仅因被执行并不会自动获得安全策略权限。 |
| 项目与任务协调 | [工作区](../../../../packages/workspace/workspace/README.zh.md)按名称归组项目和 Session；[Team](../../../../packages/team/agent-team/README.zh.md)、[Workflow](../../../../packages/workflow/workflow/README.zh.md)、[Goal](../../../../packages/goal/goal/README.zh.md)、[Job](../../../../packages/jobs/README.zh.md)和[Schedule](../../../../packages/schedule/README.zh.md)提供不同的协调机制。 | 项目归组不等于一个多仓库对话。这些机制也不会自动形成统一的持久委派产品或 Dark Factory Campaign。 |
| Session 历史与上下文 | [Session 日志](../../../../packages/session/README.zh.md)、[Session 查询](../../../../packages/session-query/README.zh.md)、[上下文](../../../../packages/context/README.zh.md)、[压缩](../../../../packages/compaction/README.zh.md)、反馈和遥测包支持历史重建与观测。 | 这些能力本身不等于跨仓库语义记忆或经验证的学习策略。 |
| 执行控制 | DSH 在 provider 各自的原生控制之外还提供凭证、审批和[sandbox](../../../../packages/sandbox/README.zh.md)能力。 | 尚未证明父级策略能约束每个原生子进程；每种集成都必须明确权限与证据规则。 |

### 候选来源仓库

以下候选来源可供有选择地评估。下列引用仅支持所述能力，不代表 DSH 已集成，也不证明上游行为可移植。仓库许可证仅适用于该仓库材料，不会自动涵盖独立的托管服务或依赖项。

| 来源与证据 | 值得评估的能力 | DSH 现状与可能的复用方式 | 限制、依赖和待验证事项 |
| --- | --- | --- | --- |
| [Everything Claude Code（ECC）](https://github.com/affaan-m/ECC) 的 [README](https://github.com/affaan-m/ECC/blob/main/README.md) 与 [MIT 许可证](https://github.com/affaan-m/ECC/blob/main/LICENSE) | 可复用 Skill、专用 agent、命令、hook、规则、记忆实践和多 host 配置。 | DSH 已有 Skill、agent、命令、插件扩展点和实验性 hook 兼容。可选用单个 Skill/工作流内容，或通过 DSH 所属扩展点适配特定 hook/配置。 | 适配前须检查各 host 的命令、工具和 hook 语义。不得假定仓库许可证也适用于独立的 ECC Tools 服务，或其 host 配置无需修改即可在 DSH 运行。 |
| [Superpowers](https://github.com/obra/superpowers) 的 [README](https://github.com/obra/superpowers/blob/main/README.md) 与 [MIT 许可证](https://github.com/obra/superpowers/blob/main/LICENSE) | 用于构思、实现计划、测试驱动开发、调试、验证和 subagent 驱动工作的 Skill；以及按 host 区分的安装说明。 | DSH 的 Skill provider、subagent 和 workflow 机制提供了可选承载位置。可复用少量兼容 Skill，或将有价值的工作流重新表达为 DSH 配置或插件。 | 上游安装方式和工具名称因 host 而异。将其视为可移植内容之前，应检查 Skill frontmatter、工具假设，并在 DSH 中验证每项工作流；不要整体引入上游套件。 |
| [DSH Superagent Prototype](https://github.com/ThorStarlord/dsh-superagent-prototype) 的 [README](https://github.com/ThorStarlord/dsh-superagent-prototype/blob/main/README.md) 与 [MIT 许可证](https://github.com/ThorStarlord/dsh-superagent-prototype/blob/main/LICENSE) | 研究原型包含 GitHub 或可选 Feishu 请求接入、准入、Ticket 与 Assignment、worker Session、隔离的 Ticket 目录和操作员交接等模式。 | DSH 已有 workspace、subagent、Session、Goal、Job 和 Team 基础机制。应对照这些机制评估经过验证的接入或交接模式；若实现，应在适用处使用 DSH 现有的组合与持久化机制。 | 上游 README 将项目标为研究原型，而非官方或可用于生产的产品。请求接入凭证、Feishu、Ticket 策略和目录隔离会引入依赖；原型行为不构成生产权限模型。 |
| [Dark Factory](https://github.com/ThorStarlord/dark-factory)，当前比较见[本 fork 基础文档](../../../../docs/fork-foundation.zh.md) | 持久任务权限、Campaign 转移、有界委派、证据接纳与协调、受保护集成和恢复。 | DSH 有相邻的 Goal、Workflow、Team、Session 和 sandbox 能力，但语义并不等同。保持 Dark Factory 独立。未来若要建立关系，必须在独立 Harness、类型化分层适配器或逐项能力整合中明确选择。 | 仓库为私有，检查过的源码元数据没有声明公开许可证。未经所有者授权不得复用源码。不得假定共用数据库、Goal 等同、权限继承或迁移授权。 |
| [Sensemaking Skills](https://github.com/ThorStarlord/sensemaking-skills) 的 [README](https://github.com/ThorStarlord/sensemaking-skills/blob/main/README.md) 与 [MIT 许可证](https://github.com/ThorStarlord/sensemaking-skills/blob/main/LICENSE) | 通过可复用 Skill 进行本地仓库理解、带来源的知识、前瞻推理和可选构建指导。 | DSH 可加载 Skill，并提供 Session 查询、上下文、反馈和遥测。这些集成有用，但不等同于持久语义仓库模型。先将 Skill 或参考资料作为可选能力；只有验证出持久能力需求后，才考虑 DSH 插件。 | 源码将其描述为本地优先的 Python 工具和 Skill。跨项目迁移、长期知识质量、写入权限、保留策略和维护成本都需要直接评估；默认不将其作为核心依赖。 |
| [Pi](https://github.com/earendil-works/pi) 的 [README](https://github.com/earendil-works/pi/blob/main/README.md) 与 [MIT 许可证](https://github.com/earendil-works/pi/blob/main/LICENSE) | 精简 agent 运行时、多 provider 模型 API、Skill、package 和扩展/插件机制。 | DSH 已在 [Pi 模型适配器](../../../../packages/llm/llm-pi-ai/README.zh.md)中使用 pi-ai。[Pi 扩展](2026-10-03-pi-extensions-bridge.zh.md)和 [Pi 插件](2026-10-03-pi-plugins-compatibility.zh.md)提案记录了兼容性差距，但都不是已发布的 bridge。只有在用户有实际需求时，才评估特定适配器或兼容级别。 | Pi 的 README 声明 Harness 没有内置权限系统，且部分 agent 能力不属于其核心。DSH 必须保留自身执行与权限控制。Pi 扩展和插件 API 的成熟度及 host 行为不同；使用前应重新检查具体版本并逐项测试支持能力。 |
| [OpenCode](https://github.com/anomalyco/opencode)，DSH 的[请求恢复决策记录](../../archived/architecture/2026-06-21-bounded-llm-request-recovery.md)仅记录了有限比较 | 仅作有界请求恢复的比较来源。 | DSH 已自行管理 provider 失败、可见的重试尝试和持久重试状态。此前比较可辅助未来的特定评审；它没有发现 DSH 子系统缺口，也没有选定集成方案。 | 本文未记录对 OpenCode 的全面能力或许可证评估。若用于新决策，应先核验固定版本的上游源码及其许可证。 |

### sync/rc4 上的当前实现状态

以下记录 `dsh-v0.3.0-rc.4` 合并后 `sync/rc4` 上已有的内容。若此状态与代码不一致，以 package README 和源码为准。

- **Superagent Home 是实验性可选包，默认关闭。** 该可选 bundle 现以原生方式提供选定的 Hermes Agent 能力：[`MEMORY.md`/`USER.md` 记忆与需所有者批准的 `memory_propose` 提案](../../../../packages/experimental/superagent-memory/README.zh.md)；通过 [`activity_session_search`](../../../../packages/experimental/tool-activity-recall/README.zh.md) 提供按 Activity 范围的 SQLite FTS5 词项召回；需所有者批准的 [`skill_manage`/`skill_curation`](../../../../packages/experimental/tool-skill-authoring/README.zh.md)；以及 [`dsh-superagent-home`](../../../../packages/experimental/superagent-home/README.zh.md) 中需显式启用的仅提案 curator。只有单独启用 curator 行后它才会运行；它使用隔离的 reviewer，仅可调用 `curator_memory_propose` 与 `curator_skill_manage`，限制提案数与 transcript 输入，并通过 token-meter 支出防护执行估算性硬 token 包络（包括每个请求的输出额度）。额度耗尽或用量未知时拒绝后续请求；暂存提案保持待处理状态，绝不会被自动接受。启用该行后，所有者发起的 `/curator pending`、`/curator accept <id>` 与 `/curator reject <id>` 命令可按 id 查看并决定这些已存的记忆与技能提案；接受会复用各存储的摘要、文件哈希与冲突检查，且不会暴露面向模型的接受工具。Hermes Agent 的自主无预算后台循环和消息网关尚未提取。
- **原生 `dsh-v0.3.0-rc.4` 树提供原先被这些提案视为缺失的基础能力。** 它提供 Change requests & worktrees（[可选 bundle](../../../../packages/experimental/forge-bundle/README.zh.md)）、Connectors（[可选 UI bundle 与需单独安装的官方 connector](../../../../packages/util/official-bundles/README.zh.md)）、Auto review（[实验性 bundle](../../../../packages/experimental/auto-review/README.zh.md)）、Timeline（[可选 bundle](../../../../packages/experimental/timeline/README.zh.md)）、Session auto-resume（[可选 bundle](../../../../packages/experimental/session-auto-resume/README.zh.md)）、Codex 与 Claude Code [按需 subagent bundle](../../../../packages/util/official-bundles/README.zh.md)，以及 [Computer use](../../../../docs/user/guide/computer-use.zh.md)。可选 bundle 默认关闭；Connectors 和原生 subagent bundle 需单独安装；Computer use 默认开启。这些功能不提供 Superagent 的责任协调、证据对账、跨运行时权限或持续任务连续性。
- **其他来源仍保持原有范围。** ECC 在一个可选的示例包中提供六个改编 Skill；ECC2、hooks 与 Memory Vault 集成仍属提案。Sensemaking 有一个固定版本的 opt-in Skill 示例，Agent 范围的 provider 选择仍未解决。Superpowers、DSH Superagent Prototype、Pi、OpenCode、Mnemosyne、SkillOpt 与 Harness² 仍是选择性参考或提案，在此没有已发布集成。Dark Factory 保持独立。已知 Generation 5 基线不变：四个协调者 Session 花费 1,587,395 tokens，且完成零次目标派发。

### 暂定构建优先级

所有者选定了以下初始顺序。每组都描述用户结果与完成证据；顺序可以调整，完成某项也不会自动授权下一项。

#### 1. 在一次对话中编排多个仓库

**目的与用户能力：**用户可通过一个连贯的编程流程处理明确选定的多个仓库，并能辨认每个操作、改动和结果所属的仓库。

**现有基础：**DSH 有持久 workspace 项目、文件系统与进程 provider、持久 Session 和 subagent。workspace 归组本身并不会让多个仓库都能被一个对话访问。

**依赖与有意义的完成标准：**明确仓库成员关系、工作目录或 worktree、分支所有权、各仓库权限和结果归属。通过一个用户任务证明：读取并修改至少两个选定仓库，记录每项改动的来源，并遵守各仓库独立控制。不得假定原生 Session 或凭证上下文共用。

#### 2. 可复用 Skill、专用 agent、命令和可配置 hook

**目的与用户能力：**用户可复用维护中的流程和特定角色 agent，可调用命名命令，并能为所选工作流配置事件驱动扩展。

**现有基础：**DSH 有 `SKILL.md` 加载、subagent provider 与 preset、交互命令、Cordis 插件和事件，以及有限的实验性 hook 兼容。ECC 与 Superpowers 可提供候选内容和模式。

**依赖与有意义的完成标准：**为采用的每种机制定义配置、组合、顺序、生命周期、host 兼容和错误报告。一个有用的发布应使用户能在受支持的 Profile 中启用一个文档化 Skill、agent、命令和 hook，验证每项行为，并说明 host 语义差异。执行权限必须归于明确的策略所有者；回调本身不是权限系统。

#### 3. 持久委派工作与有界自主续行

**目的与用户能力：**用户可委派范围明确的任务，离开或重启父对话，之后再检查、继续、取消该子任务，或在规定限制内接收结果。

**现有基础：**DSH 已有持久 Session、可继续的 subagent、每个 Session 的 Goal、Team 任务看板、Workflow、后台 Job 和定时跟进。这些机制的所有者和生命周期不同；此方向可以是组合或针对性产品工作，而不一定需要新基础设施。

**依赖与有意义的完成标准：**明确任务所有权、持久状态、恢复与取消行为、自主权限限制、返回父任务的证据，以及进程丢失后的恢复方式。针对相关重启和失败情况验证委派任务。不得将这些机制等同于 Dark Factory Campaign 权限。

#### 4. 自适应编排、记忆、上下文管理和学习

**目的与用户能力：**环境可依据观测到的工作选择合适的委派与上下文操作，同时保留可检查证据，并允许用户纠正或限制结果。

**现有基础：**DSH 已有 provider 路由、上下文组装、压缩、Session 搜索与追踪、反馈和遥测。这并不表示它已有持久的跨仓库语义记忆或经过验证的学习策略。

**依赖与有意义的完成标准：**首先定义哪些数据可以保留、谁可以读取或修改、如何归属与纠正证据，以及哪些操作需要审批。完成一项有界工作流，使用户可检查一次自适应选择的来源证据、纠正错误记忆，并确认修正只影响获授权的后续工作。

#### 5. 高级 Sensemaking 与可选任务控制集成

**目的与用户能力：**当具体工作流确有收益时，用户可添加带来源的仓库推理或持久任务协调，但这两者都不是普通 DSH 编程任务的前置条件。

**现有基础：**可将 Sensemaking Skills 作为可选指导来评估。DSH 已有 Session 和任务协调机制。Dark Factory 仍是具有不同权限模型与 Campaign 记录的独立系统。

**依赖与有意义的完成标准：**分别确认每种可选能力的用户价值及数据/权限模型。采用 Sensemaking 时须验证输出质量、来源和生命周期行为。若要与 Dark Factory 建立关系，须先由所有者作出新的明确决定，选定 A/B/C 关系，并在实现前定义类型化权限与证据交换。继续保持独立也是有效结果。

### 按用户结果组织的开发里程碑

以上五组优先事项描述的是能力类别。应按完整用户流程安排构建顺序，而非孤立地完成每类能力。拟议产品是以持久 Home Activity 为中心的可扩展开发工作区，使用户能够跨 Session 和运行时指导仓库开发，同时保留对受保护状态转移的权限。

**1. 集成协调。** 协调 PR #59、#61、#70、#71 和 #73 中的跨 Session 协调与报告转交候选实现；集成前评估 PR #58、#66 和 #65 中相互重叠的评估 guard 与只读仓库检查修复。将 PR #68 的 runner 适配与产品行为区分开。完成标准是受支持的应用可以分别向两个既有根 Session 发送经确认的有界责任，将有明确归属的报告恢复到协调者，并在重启后恢复历史而不重复派发。报告并不等同于独立验证或验收。

**2. 连贯的 Activity 工作区。** 利用现有 Activity、Workspace、Session 和责任记录的所属服务组成完整流程，消除对提案及报告的手动转录。保留准确确认和授权界限。完成标准是用户无需在 Session 之间复制任务或报告文本即可完成协调流程，且重复、不确定、拒绝和过时状态仍能区分。

**3. 策略连续性。** 将 PR #57 与选定的评估生命周期修复协调起来。在后续 Session 中有意识地恢复指定的历史简报，区分历史陈述与当前观测，提出范围明确的下一项责任而不隐式启动执行。完成标准是用户可以跨 Session 恢复策略判断，同时保留来源标识、不确定性以及建议与授权之间的区别。

**4. 经评审的开发。** 将现有 Skill registry、agent preset、subagent 和评审工作流与权威来源中的 Sensemaking Development Strategy Review Skill 组合。先使用现有只读评审者组合；保留发现、裁决、修正和验证结果，不进行递归评审或虚构审批。完成标准是真实开发过程产生实现、必要时的独立评审、经裁决的发现和经过验证的修正，而无需用户手动安排每项智力活动。

**5. 远程监督。** 复用 Web 应用和已认证的 Gateway，构建适合手机屏幕的监督流程。在开放 host 访问前验证安全传输、访问界限、重连和明确的操作准入。完成标准是用户可通过手机启动范围明确的责任，断开并重新连接，查看结果并作出获授权的决定。响应式界面的回放本身不能证明远程连接或 host 安全。

**6. 自适应开发自主性。** 仅在明确限定的权限范围内扩展续行。优先复用既有 Goal、工作流和委派机制；只有经证实的限制确有必要时才增加运行时行为。完成标准是在持续的真实仓库开发过程中选择合适的方法与 agent，恢复有明确归属的证据，修正不充分的工作，并在真正的权限或证据界限处停止，不自动执行受保护的状态转移。

这些里程碑可调整，不构成全面合并或发布授权。应区分候选实现、已集成实现、已观测结果、已验证结果和已验收结果。保持 Dark Factory 独立以及 Sensemaking Skill 的单一权威来源。投入新协调基础设施前，先对照真实用户流程；资格验证步骤受阻既不构成绕过安全要求的理由，也不应阻止有独立依据的工作。

### 架构界限与待决选择

选择工作时应保留以下区别：

- 多模型 provider 不代表已经实现多仓库编排。
- 原生 Codex 与 Claude Code 默认不共享 Session、认证上下文或权限策略；DSH 适配器不会消除 host 各自的控制。
- 可移植的 `SKILL.md` 可能依赖 host 特定工具或约定。应验证每个目标 host，不承诺行为一致。
- DSH 的 Task、Goal、Workflow、Team 和 Session 有各自的契约；它们都不等同于 Dark Factory Campaign。
- Hook 只能在已配置的运行时中观察或转换事件。安全执行需要明确的权限主体和策略路径。
- 当审查或验收需要这些事实时，证据应记录来源、仓库、Session 或运行、agent/provider 以及相关权限上下文。
- 在未来明确决定选择其他关系之前，Dark Factory 保持独立。现有 A/B/C 选项仍未选定。

多仓库对话的仓库选择、worktree 所有权和分支集成顺序仍待决定。Hook 配置的用户界面和各 host 的 Skill 发现方式仍待决定。语义记忆的保留、纠正和权限模型仍待决定。重启后继续工作的运行时与恢复模型仍待决定。不得因为选择某个来源仓库，或复用名称相似的 DSH 机制，就暗中解决这些选择。

### 如何选择下一项范围明确的责任

仅在仓库证据支持时，才从本路线图选择一项用户或维护者结果。先检查当前 package 所有者及其文档行为。若涉及外部材料，检查候选来源与许可证。区分已有机制和实际缺口，并在选择设计前写明集成、权限和来源追踪要求。定义小而可观察的验收结果以及相关的仓库规定检查。若权限、依赖或用户价值仍不明确，应记录决策界限，而不是实现未经确认的假设。

### 后续产品与能力集成

所有者认可在保持 Superagent v1 为主要构建路径的同时规划[个人 agentic 开发环境](2026-12-09-personal-agentic-development-environment.zh.md)及[ECC 与 ECC2 能力集成计划](2026-12-09-ecc-ecc2-capability-integration.zh.md)。这些提案细化现有能力分类及路线图候选（[PR #74](https://github.com/ThorStarlord/deepseek-harness/pull/74)、[PR #81](https://github.com/ThorStarlord/deepseek-harness/pull/81)），不替代这些候选或增加 v1 完成条件。工程智力、开发运营、知识与学习、异构监督以及持续任务或产品组合工作是可调整的后续成果。优先采用原生组合和选择性适配，外部权属确有需要时考虑可选联邦式集成。认可规划不等于实施、合并、发布或扩大执行权限。

所有者同时认可[自适应开发智力计划](2026-12-12-adaptive-developmental-intelligence.zh.md)。该计划增加 Hermes Agent、Harness²、SkillOpt 和 Mnemosyne，分别作为经验学习、harness 优化、Skill 演进与记忆的候选来源。Sensemaking 智力集成与 ECC 工程集成仍互为补充。新说明负责扩展后的能力组合、发展活动区分、后续顺序及有界实现标准；保留现有路线图能力分类和基于成果的里程碑，不将新顺序视为替代方案或强制流程。

所有者同时认可[异构执行环境编排提案](2026-12-12-heterogeneous-execution-environment-orchestration.zh.md)，即自适应开发智力计划 H。它区分临时云工作区、持久远程 Host 与本地专门执行，并增加 Godot 无头验证、Ren'Py CLI 和 Superagent 云运行的独立可行性试点。环境感知放置、产物传输、混合证据及连续性属于后续机会，而非当前保证或新的 v1 前提。优先现有执行提供者及显式外部权限界限。

所有者认可的[发展伙伴关系重构](2026-12-16-developmental-partnership-reconception.zh.md)依据 Generation 5 证据协调这些提案。它把个人发展伙伴关系确立为产品身份、持续监督为其当前实现、协调为组成能力，并记录八个发展问题、A/B/C 方案、来源关联理解恢复及负面的比较经济发现。Generation 5 仍是候选基线；该重构不启动 Generation 6，也不替代现有路线图能力分类。

## Alternatives considered

**将一个框架整体作为产品架构。** 不采用，因为候选仓库的运行时、权限、持久化、成熟度和许可证各不相同。DSH 已有可复用的执行基础；整体采用会把无关的产品决策耦合起来。

**在 DSH 内重建 Dark Factory。** 不采用，因为名称相似不能证明任务权限、Campaign 状态转移、证据接纳或恢复语义等同。该关系仍是未来需明确决定的事项；在此之前 Dark Factory 保持现有权属。

**将已完成的多模型试点视为下一项产品。** 不采用，因为它证明了 provider 连接和委派，但没有证明所有者选定的多仓库工作流或共享权限。

**将路线图放入常驻指令或架构参考文档。** 不采用，因为路线图是拟议的策略方向，不是常驻命令或当前架构契约。本拟议 Agent Note 记录其理由；现有 fork 基础文档负责链接发现。

## Acceptance criteria

- 新的 coding agent 能从 fork 基础文档找到已选定的 DSH 基础和暂定优先顺序。
- 本 Note 区分已完成的多模型试点、现有 DSH 能力和拟议工作。
- 每个要求的候选来源都提供证据链接、明确范围的能力描述、与 DSH 的比较、可能的适配形式，以及重要限制或许可证状态。
- 本 Note 写明所要求的架构界限，保持 Dark Factory 独立，并在不暗中决定的情况下记录待决选择。
- 中英文版本结构对应，且重新生成配对记录。
- 文档检查通过；若唯一失败是已独立确认的 Windows 符号链接限制，应以准确证据报告，且不得隐瞒其他失败。

## Risks

- 上游功能、名称和许可证可能变化；实现工作必须重新检查确切来源与版本，不能将此清单视为永久背书。
- 能力清单可能变成第二份过时目录。DSH 当前行为仍以 package README 和源码为准；本 Note 只负责策略比较和未决的构建选择。
- 优先级可能被误认为承诺或依赖。具体任务带来新证据时应重新评估顺序，不得仅因完成前一组就实现后一组。
- 相似的工作流术语可能隐藏不同的权限或持久化语义。应明确记录每种集成，并保留独立的运行时、认证、权限和证据控制。
