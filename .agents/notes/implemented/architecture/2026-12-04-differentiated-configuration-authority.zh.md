# Agent Note: Differentiate configuration authority from execution approval

Status: implemented

[English](2026-12-04-differentiated-configuration-authority.md) | 中文

## Problem

随版本发布的 `danger-full-access` 权限预设把会话审批策略固定为 `never`，而 `never` 会在任何应答者运行之前把每一次 `ctx.approval.request` 解析为 `rejected`。`configure_activity_coordination` 在写入之前请求审批，因此恰好在所有者已经授予不受限文件访问的那个预设下，协调配置无法完成。

这个失败还被错误地呈现。对于没有任何人产生的结局，该工具回答“所有者未批准此配置（rejected）”，因为封闭的 `ApprovalOutcome` 联合类型无法说明一次请求为何失败。两种不同的权限被混为一谈：执行工具的许可，与变更 Superagent 自身协调配置的授权。

## Decision

配置授权与执行审批被分离开来。

模型工具 `configure_activity_coordination` 现在只做准备工作。它解析 Activity、协调者、项目 Workspace 以及其中存储的 Session；对稳定的实质事实计算摘要；并返回确切的提案以及应用该提案的那一条命令。它不写入任何内容，也不请求任何内容。

所有者通过 `/activity config apply <proposal>` 应用它。命令传输是仅限所有者的：`commands/execute` 被归类为 `owner-only`，Host 从经过身份验证的浏览器对端提交的 Session 解析出 Agent，每一次被接纳的运行都以 `source: { kind: 'user' }` 记录 `command/run`。没有任何面向模型的工具会调用命令，因此该路径无法自我授权，而且它从不查询审批策略。

应用时会从实时状态重新解析意图，把稳定投影与已审阅的提案比较，并在写入任何内容之前对任何差异予以拒绝。已注册的身份被刻意排除在摘要之外：提案本身将会创建的 Activity 或 Workspace 在创建时获得 id，因此重试会采纳该资源，而不是把漂移报告为错误。所有写入仍然经过 `homeActivities`、`workspaceRegistry` 和 `homeActivityAssociations`，保留单写者队列与幂等链接契约。

`ApprovalService.effectivePolicy` 现在是公开的，这正是 `docs/subsystems/approval.md` 已经告诉使用方去调用的内容。工具管线使用它：在 `never` 下，被拒绝的请求报告 `approval policy "never" denied tool "…" without prompting the owner`，而归因于所有者的措辞只保留给真实的应答者拒绝。`ApprovalOutcome` 联合类型与 `never` 的短路逻辑保持不变。

## Alternatives considered

**把 `danger-full-access` 重新映射为 `ask`。** 一行配置就能让旧工具工作，但它为所有者为了无摩擦运行而选择的预设中的每一个会请求审批的工具都增加了审批提示，并且让配置继续与一个无关的策略耦合。

**增加第四个“完全访问 + 确认”预设。** 这是被授权的过渡选项，而且更小。它仍然把“配置需要另一个预设”编码进去，因此所有者必须切换预设才能配置 Superagent，而这正是本次协调被要求消除的摩擦。

**持久化 proposal 事实并通过协调 Remote 确认。** 这最字面地遵循责任确认模式，并且会给出持久的 proposal id。它同时需要一个新的仅追加存储域、一个由所有者门控的 Host Remote，以及针对一次幂等写入的客户端 UI，而该写入的效果已经完全由提案本身描述。

**保留审批请求，只修正措辞。** 措辞准确，但在受益方实际使用的预设下配置仍然无法完成。

## Consequences

配置现在在每一个预设下都能工作，包括 `never`，并且没有削弱任何执行拒绝：`approval: never` 会话仍然拒绝每一个需要审批的工具请求。

直接目标路径对其自身失败采用同一区分。`pursue_activity_objective` 会把批准策略造成的拒绝报告为策略拒绝，并列出受支持的替代方式，因为派发确实需要 `never` 会话无法给出的所有者授权。配置不需要这种授权；派发需要。

所有者必须把确切的提案行复制进命令。该复制行为就是授权动作，而摘要是让“审阅即应用”成为可机械检验的事实、而非一句承诺的东西。

提案是对话状态，而不是持久状态。重新准备成本很低且总是重新读取实时状态，而过期的提案会以发生变化的那一项具体差异安全失败。

`cordis_inspect_query listTools` 不再宣称工具“当前可调用”。它是注册表视图：注册的资格判定按步骤求值，因此被列出的 schema 仍可能被排除在某一步的声明与派发之外。该检查面是唯一做出相反宣称的地方。

推迟且未改变：把已启动的 Session 重新绑定到不同的预设代际仍被拒绝为 `agent-preset/locked`；在插件被加入之前已启动的 Host 仍需要重启才能注册该插件，这属于模块加载边界而非 Session 绑定缺陷；应用提案仍然需要所有者粘贴它，而不是按下面板控件。

## Verification

单元覆盖固定了这一分离：准备阶段不写入任何内容，且上下文中不需要审批服务；应用会链接协调者与项目 Session，在重试时幂等，在某个项目 Workspace 新增 Session 后拒绝过期提案，拒绝由另一个 Session 准备的提案，并在任何写入之前拒绝格式错误或超大的输入。既有的加载器端到端标注测试在父修订版上即已失败，并且仍因同一无关原因失败。
