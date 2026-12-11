---
description: "Create, list, reopen, associate, and explicitly delegate or continue saved Home Activities through the Web composer or SDK session.run()."
kind: "package-reference"
---

# @deepseek-ai/dsh-command-home-activity

English | [中文](README.zh.md)

## Summary

Use `/activity` in Web or SDK `session.run()` to manage saved Activities and explicitly request source-grounded strategic briefs or bounded delegation. An assessment loads existing Sensemaking Skills and reads selected repositories only through the separate approval. Opening a saved brief does not rerun it. A dispatched target DSH Session can append bounded, source-attributed progress reports; these remain self-reports and do not imply task completion. Delegation records provider reports separately from verification and user acceptance; Codex and Claude Code retain their native authentication and one-shot behavior.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

The Web and SDK profiles mount the command with the command registry, tool registry, durable Activity, association, annotation, strategic episode and deliberation services, Workspace registry, and Session persistence. Strategic assessment requires the active Agent's DSH Skill registry to provide `using-sensemaking` and `multi-repository-strategic-analysis`, plus the existing read-only multi-repository tool. Historical reconsideration requires `using-sensemaking` and `strategic-repository-analysis` but does not read repositories. Delegation also requires the Activity delegation and subagent services plus a supported DSH-native provider.

### When to choose it

Use `/activity` when a user needs to save intent for later conversations. Use `/goal` for a completion objective attached to the current Session; an Activity does not start or activate a Goal.

### Coordination setup and objective collection

`configure_activity_coordination` prepares a read-only, digest-bound proposal. The owner can review and apply it in the coordination panel or use the exact `/activity config apply` command. Apply re-resolves the saved objective, previously reviewed identities, Workspace paths and Session membership; ambiguous names or paths and changed reviewed material facts are refused. A resource that the proposal would create can still be adopted on an idempotent retry. The result distinguishes newly recorded links from existing ones. Configuration does not dispatch work or change native permissions.

The normal bounded responsibility workflow uses exact authenticated proposal confirmation, attributed report history and explicit review. The existing `pursue_activity_objective` route is the objective-level convenience over that same ledger. `list_coordination_workspaces` answers the cold-start question a new conversation cannot: which registered Workspaces exist, at which absolute root, and how many existing root Sessions each holds. It is read-only, omits every Session identifier, reads no Session content, and leaves the choice to the owner.

`pursue_activity_objective` takes one explicit responsibility per project: the absolute root, that target's own task, expected outcome and scope. It presents the exact responsibilities, the Activity, the coordinator, and the configuration delta as one approval. On allow it reuses an Activity with the exact supplied name or creates one, reuses the single existing root Session in each target Workspace or creates one when none exists, links the missing associations, records one durable proposal, owner authorization, dispatch attempt and dispatch settlement per target, and delivers one prompt per target. The delivered prompt names the exact Activity and responsibility ids and points to `report_activity_responsibility_status`, so the target can append progress without guessing identifiers; that status is its own report, never verification or acceptance. Different targets may carry different work. A target is refused while it is busy, and a prompt whose admission is not established is settled rather than left ambiguous. `collect_activity_objective_results` accepts only targets named by a native admission receipt this coordinator produced, revalidates current associations and exact root identities, records the observed target state and any attributed report as durable responsibility facts, and returns bounded output attributable to the matching request and one completed turn. The runtime and time context snapshots every turn carries do not make a turn unattributable, while a second human-origin input in the same turn does. Unrelated inputs, an incomplete bounded event window, missing receipts, and incomplete turns do not establish a result.

Cold-start creation is part of the same reviewed action, not a separate manual setup step. The review names the Activity to create, every Workspace that will receive a new root Session, the exact existing Session ids that will be reused, and every link to add. When a Workspace has several root Sessions, the route reuses the newest idle one and names that exact id in the review; the owner can use Coordinate Activity to target a different Session deliberately. New Sessions use the deployment's current default permission preset; the route does not change existing Session permissions or grant repository write access.

`pursue_activity_objective` distinguishes three authorities. `read-only` investigations may not create, modify, or delete repository files; `analysis` may create only artifacts and receipts under the listed paths; `implementation` may modify repository files only inside each target's explicit `allowedPaths`, may run the listed verification, and may not commit, push, merge, deploy, publish, or change permissions. The single approval review states the authority, every allowed path, and every verification item. Targets must preserve pre-existing uncommitted changes. Implementation reports are target self-reports, not independent verification; inspect the exact working tree and verification results before declaring the objective accomplished. Omitting `changeKind` defaults to read-only.

The durable proposal records the authorized implementation or analysis paths, an explicit `Authority:` statement, the instruction-only enforcement boundary, and the no-commit/no-permission-change boundary alongside the declared task and scope. This makes declared, authorized, and enforced scope recoverable from the responsibility facts; detected changes remain target reports until the coordinator inspects the working tree. Path-level filesystem enforcement is not added by this route; the target's own Session permissions remain the technical limit.

When several root Sessions exist, the route prefers a blank Session, then an idle Session, then the newest, and names the exact selection and candidate count in the review. Up to two further idle root Sessions are named as reviewed fallbacks; if the selected target is busy at dispatch, the route uses a reviewed fallback and records the exact replacement identity. If the Session's execution approval policy is `never`, the owner is asked once through the user-question surface; if that surface is unavailable or the owner declines, coordination refuses without writing. After inspecting a report, `record_activity_verification` records independent source, result, summary, and optional reference evidence against that exact report, selected by the receipt's `responsibilityId` when one Session carries more than one reported responsibility. For implementation and analysis, the host captures the comparison itself: a scope violation, a changed protected path, or a changed HEAD records a failed fact, a missing or incomplete baseline records unavailable evidence, and an implementation claim with no detected change records inconclusive evidence. `changedPaths` is coordinator-observed evidence for read-only verification only. The model-facing receipt names only the count of pre-existing dirty paths per target; the paths themselves stay in the host-only baseline. The evidence is coordinator-authored, separate from the target self-report, and does not record owner acceptance. The same host comparison is summarized at collection, before any verification is recorded: a bounded line names how many paths were already dirty at dispatch, which paths are newly dirty, which were dirty at dispatch and are now clean, and whether a newly dirty path is outside the authorized paths or inside the protected set. It never includes stored hashes. The path-set comparison cannot detect content changes on a path that was dirty in both sets and cannot establish who changed a path: a pre-existing dirty path may also have been modified by the responsibility, and only the fingerprint comparison in `record_activity_verification` assesses that and the resulting scope.

Collection is non-blocking by default: it returns current target state and reports instead of holding the coordinator for minutes. A bounded `waitMs` is capped at 10 seconds. When an admitted target reaches a turn end, a routing notice wakes the coordinator with the exact Session id to collect. A host-side watchdog also notices a target that has produced no new session event for five minutes while running; it wakes the coordinator with a stall notice but does not infer completion. Prepare a bounded replacement responsibility with a new approval, or ask the owner to cancel it. A coordinator may use `waitMs` for a short explicit wait, but should not busy-poll.

Implementation and analysis responsibilities may also name `protectedPaths`. Before any prompt is admitted, the host saves the complete Git-visible dirty set and HEAD identity as immutable baseline evidence in a separate version-1 `home_activity_objective_baselines` domain keyed by the exact responsibility, so it survives a Host restart and never enters the model-facing receipt. The comparison covers staged, unstaged, and untracked paths, per-path content and executable-mode fingerprints, index entries, restored files, and removed files. Every Git command runs with the same hardened environment the multi-repository inspection uses: ambient system and global configuration, inherited `GIT_CONFIG*` overrides, hooks, fsmonitor, and configured clean/process filters cannot execute, and filter drivers are enumerated from the repository's effective configuration including included files and then disabled for the capture. Git 2.31 or newer is required. It refuses a capture above 50,000 paths or 16 MiB, a path it cannot represent safely, an incomplete configuration listing, and a Workspace that is not the exact Git root. A missing baseline is unavailable evidence, never a clean tree. This closes the common false positive where a repository already contains unrelated work before the target starts, and it also detects work that silently restores or removes an owner's pre-existing change.

One objective may need more than one contribution. After collecting reports and inspecting the repositories, compare the detected result with the governing objective, not only with the individual responsibilities. If the objective is not yet accomplished and a bounded follow-up is genuinely warranted inside the same Activity and objective, call `pursue_activity_objective` again with the same Activity name, the exact remaining responsibilities, and implementation authority. The owner receives one new authorization for that follow-up. Do not ask the owner to formulate the next assignment, create an unrelated Activity, or continue work that the evidence does not warrant. If the evidence shows the objective is accomplished, or the remaining items are historical, schema-only, or otherwise outside the governing scope, stop and state the completion disposition and limits.

An allowed path is file eligibility, not semantic permission. A change to a skill contract, runtime behavior, output schema, unrelated file, or another category excluded by `outOfScope` is detected-scope overreach even when its path is inside `allowedPaths`. Compare the diff with both lists; do not declare the objective accomplished. Present the conflict and either dispatch a bounded reconciliation inside the same Activity or return an owner decision when accepting or reverting requires owner authority.

The direct objective route writes the same append-only responsibility facts the authenticated panel route writes, so the Responsibility Manager shows the objectives it dispatched. It is still not equivalent to that route: the owner authorization is derived from the one-shot approval or the owner-selected trusted deployment mode rather than a Client-read principal, the fact schema does not distinguish the two authorization mechanisms, and the admission receipt is written after admission. A process stop between a recorded dispatch attempt and its settlement leaves a durable uncertain record; do not repeat that dispatch, infer acceptance from a report, or treat either route as restart-qualified for work that was already running. The objective route cannot obtain its one-shot approval when the Session's approval policy rejects prompts, which the default `danger-full-access` preset selects; Full Access is a filesystem and execution setting, not coordination authority. The refusal names that cause and the supported alternatives.

**Supervision scope.** One approval authorizes exactly one prompt per target inside one objective. It is not standing authority over later responsibilities: a further responsibility, or a follow-up objective, needs its own authorization, and nothing in this route renews an earlier approval. The delivered prompt is read-only in intent, so a responsibility that must change repository state belongs to the authenticated responsibility route, where the owner confirms that exact proposal and the target works under its own permission preset. Neither route converts the other's authorization into a broader envelope.

**Coordinator eligibility.** A Session cannot start another objective while an unreported responsibility's exact assignment prompt is present in that Session's own event history or pending in its live Agent inbox; the refusal names the exact Activity and responsibility ids. The durable settlement alone is not the delegation state: a settled `accepted` prompt whose user message was never persisted or executed is confirmed absence and does not block, while an attempt with no settlement whose exact prompt did arrive is confirmed active and does block. A prompt queued under the exact request identity is treated as pending delegation even before its user message enters the event history. If the Session cannot establish either the history or the live queue, the delegation state is unresolved and coordination is refused until the owner reconciles it in Coordinate Activity. A recorded report restores eligibility, and a later responsibility still needs its own authorization. The assignment prompt carries the exact ids and points at `report_activity_responsibility_status`; reconciliation, collection and verification remain owner or coordinator actions and the eligibility rule adds no authorization.

**Recovery.** `list_activity_responsibilities` shows a coordinating Session the responsibilities that Session itself recorded, with a state derived only from recorded facts — proposed, authorized but unsent, admission refused, dispatch uncertain, admitted awaiting report, or reported — plus the action that state warrants. Responsibilities other coordinators recorded in the same Activity are counted but never quoted, and every report body stays out, so a panel-confirmed responsibility is reconciled in the panel rather than through this view. An attempt with no settled admission is uncertain and must not be repeated; an admitted responsibility is collected rather than dispatched again. `collect_activity_objective_results` accepts Session ids named by a native objective receipt of this coordinator, searching the most recent eight receipts and at most four ids per call: a repeated target resolves to its newest receipt whose responsibility has no recorded report yet, so collecting twice recovers both an earlier and a later objective against the same target. A Session that no recent receipt names is refused, and older admitted work beyond that window is not collectable here.

### Minimal configuration

This package has no configuration fields. In a composition that already provides both injected services, add this plugin:

```yaml
- name: '@deepseek-ai/dsh-command-home-activity'
```

The [command registry](../commands/README.md) owns direct human-command invocation, and [`dsh-home-activity`](../../home/activity/README.md) owns durable records. Mount `@deepseek-ai/dsh-home-activity/handoffs` to record user-supplied external work summaries and references.

A composition that enables delegation also mounts `@deepseek-ai/dsh-home-activity/delegations`, `@deepseek-ai/dsh-subagent`, and a supported provider. The command supports `spawn`, `codex` when the optional native Codex provider is enabled, and `claude-code` when the optional native Claude Code provider is enabled.

### Command reference

| Command | Behavior |
|---|---|
| `/activity create <JSON>` | Save a name, objective, and `boundaries` object with `inScope` and `outOfScope` string arrays. At least one `inScope` item is required. |
| `/activity list` | List saved Activities newest first, with their names and stable ids. |
| `/activity open <activity-id>` | Show the saved objective, descriptive boundaries (in-scope statements are numbered for the continuation command), the current user annotation and latest revisions, the latest strategic brief and deliberation, context references, delegation records, the captured profile and preset selection, and read-only next actions supported by saved lifecycle facts and currently registered provider routes. Earlier brief revisions remain saved and can be inspected with `/activity brief <activity-id> <revision>`. Route registration does not establish credential readiness, user consent, native permission, or provider admission. |
| `/activity brief <activity-id> <revision>` | Inspect one saved strategic brief revision with its cited evidence and uncertainties. The view reports later saved observations without re-reading a repository. |
| `/activity consider <activity-id> <brief-revision> <decision-question>` | Ask the active Agent to reconsider one exact historical brief using the existing Sensemaking Skills. DSH logs the selected historical intent, source metadata, evidence, and question in the receiving Session; a request-scoped guard permits only the advisory recorder and blocks repository reads, providers, and delegation. A next-responsibility decision must cite or explicitly reject at least one historical evidence item. The result is appended separately and may retain, adapt, reject, defer, escalate, or make no selection. It does not establish current facts, owner approval, acceptance, verification, or execution authority. |
| `/activity consider cancel` | Cancel an unfinished deliberation setup or pending request. Before a model turn claims the queued instruction, cancellation removes it and releases the guard. If the turn already claimed it, cancellation blocks the recorder and execution tools but does not stop generation; the turn may finish without saving a decision. A saved deliberation is terminal and cannot be canceled. No repository reads or execution are started. |
| `/activity decisions <activity-id>` | List saved advisory deliberations with their exact source brief identities and decision revisions. |
| `/activity decision <activity-id> <decision-revision>` | Reopen one saved deliberation with its linked historical evidence references and freshness limitations; no current repository is checked. |
| `/activity assess <activity-id> <workspace-id> <workspace-id>` | Explicitly request an advisory strategic assessment of exactly two registered Workspaces. If the active Agent cannot use the read-only coordinator because the profile or its tool restrictions exclude it, DSH reports that before loading Skills or applying the request guard. Otherwise DSH loads the two Sensemaking Skills into the active Agent's logged task. Before reading, the existing coordinator asks for separate one-shot approval of the exact task and selected Workspaces; after approval it starts one read-only DSH child Session per Workspace, with no implementation or repository mutation tools. A request-scoped tool saves a structured brief with repository revisions, source references, alternatives, uncertainties, and recommendation or no-selection. |
| `/activity assess cancel` | Discard the unfinished brief request for the current Session. Before a model turn claims the queued assessment instruction, cancellation removes that instruction and releases the request guard. After a claim, cancellation prevents saving only if no save has started; an approved repository read already running continues, a started save must settle, and a saved brief cannot be canceled. Other model tool calls remain blocked until that claiming turn ends, any approved coordinator call returns, and any started save settles. |
| `/activity annotate <activity-id> <JSON>` | Append a user-authored coordination note or correction without changing provider reports or specialist assertions. JSON requires `text`; `/activity open` shows the current note and retained revision history separately. |
| `/activity workspaces` | List registered Workspace contexts that can be linked. |
| `/activity sessions` | List stored DSH Sessions and their available summary metadata. |
| `/activity link <activity-id> workspace <workspace-id>` | Record a selected Workspace reference without changing the Workspace record. |
| `/activity link <activity-id> session <session-id>` | Record a selected DSH Session reference without changing its Session log. |
| `/activity unlink <activity-id> workspace <workspace-id>` | Remove a Workspace reference while preserving its source record. |
| `/activity unlink <activity-id> session <session-id>` | Remove a DSH Session reference while preserving its log. |
| `/activity artifact add <activity-id> <delegation-id> <workspace-id> <JSON>` | Record a user-linked output pointer with a Workspace already linked to the same Activity and a delegation owned by that Activity. JSON fields are `label`, `location`, and optional `revision`; an absent revision is displayed as unknown. |
| `/activity handoff add <activity-id> <JSON>` | Record a user-supplied external handoff for an existing Activity. JSON fields are `source`, optional `summary`, optional `sourceReference`, and optional `artifacts` containing `label`, `location`, and optional `revision`. Include at least one summary, source reference, or artifact. |
| `/activity delegate <activity-id> spawn <task>` | Save the request, explicitly start one DSH-native child activation, and report the provider outcome separately. The task is limited to 4,096 UTF-8 bytes. |
| `/activity delegate <activity-id> codex <task>` | Save the request, explicitly start one native Codex execution, and report its outcome separately. It is one-shot and does not create a DSH Session. The task is limited to 4,096 UTF-8 bytes. |
| `/activity delegate <activity-id> claude-code <task>` | Save the request, explicitly start one native Claude Code execution, and report its outcome separately. It is one-shot and does not create a DSH Session. The task is limited to 4,096 UTF-8 bytes. |
| `/activity continue <activity-id> spawn|codex|claude-code in-scope:<n> <bounded next step>` | Explicitly start a new delegation with the saved objective, the selected one-based in-scope statement, and the user's next step. This does not resume prior provider execution. Activity scope is descriptive; native provider permissions remain unchanged. |
| `/activity review set <activity-id> <delegation-id> <JSON>` | Record an explicit user disposition and optional user-supplied evidence for a saved provider report without changing the report; the command rejects reviews until that report is saved. JSON requires `disposition` (`pending`, `accepted`, `declined`, or `requires-investigation`); optional `evidence` contains `source`, `result` (`passed`, `failed`, `inconclusive`, or `unavailable`), and `summary`, with optional `reference` and `observedAt`. Its response distinguishes new evidence, retained evidence, and no evidence recorded. |

Annotation JSON is limited to 16,384 UTF-8 bytes, and note text to 4,000 characters. Note text must stay on one line and rejects control, format, line, and paragraph separators. Each Activity retains at most 256 user-command revisions; `/activity open` shows the current note and latest 8 while earlier revisions remain saved. A rejected annotation write does not confirm whether the revision was persisted or rolled back. Because JSON storage may report an error after file replacement, restart DSH and open the Activity to inspect saved history before deciding whether to retry.

Create, artifact, and review JSON are limited to 16,384 UTF-8 bytes. Each Activity can reference at most 256 Workspaces, 256 DSH Sessions, and 512 artifact pointers. Review evidence is append-only within the current review record and capped at 128 entries per delegation. Evidence names its user-entered source and reported result; DSH does not check it. A provider success remains a provider report and never implies verification or user acceptance. A review requires a saved provider report. A delegation request is saved before provider startup; a proposed `spawn` child Session id is not proof of admission, and external providers do not invent DSH Session ids. The command returns after DSH accepts activation while outcome recording continues independently. A rejected startup is recorded as not admitted. If a Codex or Claude Code start call rejects after provider invocation begins, its outcome is unconfirmed because the external run may already have started; do not repeat the task unless you independently confirm it did not start. Opening an Activity never retries it. If `spawn` admission is uncertain, `/activity sessions` shows whether a Session with the proposed id is stored and its available summary metadata; it does not inspect the transcript. An absent Session does not confirm startup failure. An external admission records the provider adapter's `SubagentRun.id`, not a DSH Session or native provider conversation id. Artifact pointers remain separate from reports and mark their relation to output as unverified.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The command is registered for explicit human invocation, not as a model tool. Save/list/open use `ctx.homeActivities`; context references use `ctx.homeActivityAssociations`; strategic reconsideration loads one saved episode and records a distinct append-only deliberation; delegation uses the existing `ctx.subagents.startActivation` lifecycle and separate persisted facts. DSH `spawn` captures the launcher profile bundle selection and the exact active Agent preset modules before startup. Codex and Claude Code are recorded as unavailable because their external runtimes do not expose DSH profile or preset data. Reconsideration never reads repositories, starts work, creates a Goal, or records an owner decision. External handoffs use `ctx.homeActivityHandoffs`.

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Command registration and dispatch |
| [`src/responsibility-status.ts`](src/responsibility-status.ts) | Target-only status tool bound to the live Session and logged call event |
| [`src/coordination-targets.ts`](src/coordination-targets.ts) | Read-only target inventory for a Session that coordinates a saved Activity |
| [`src/coordination-workspaces.ts`](src/coordination-workspaces.ts) | Read-only Workspace inventory for any live root Session |
| [`src/coordination-responsibilities.ts`](src/coordination-responsibilities.ts) | Read-only recorded-state recovery view for a coordinating Session |
| [`src/objective-dispatch.ts`](src/objective-dispatch.ts) | Objective-level responsibilities, owner authorization, durable dispatch facts, and attributed collection |
| [`src/delegation-command.ts`](src/delegation-command.ts) | Delegation parsing, lifecycle, and user-facing results |
| [`src/next-actions.ts`](src/next-actions.ts) | Read-only recovery guidance from saved outcomes and registered provider routes |
| [`src/continuation-command.ts`](src/continuation-command.ts) | Explicit continuation parsing and delegation through the existing provider path |
| [`src/execution-selection.ts`](src/execution-selection.ts) | DSH profile and preset snapshot and conservative product classification |
| [`src/association-command.ts`](src/association-command.ts) | Workspace and Session catalogs, reference commands, and resolution |
| [`src/artifact-command.ts`](src/artifact-command.ts) | User-linked artifact pointer commands and rendering |
| [`src/review-command.ts`](src/review-command.ts) | Review input, persistence command, and outcome rendering |
| [`src/handoff-command.ts`](src/handoff-command.ts) | User-supplied external handoff command and rendering |
| [`src/strategic-reentry-command.ts`](src/strategic-reentry-command.ts) | Historical brief reconsideration lifecycle, recorder guard, and decision rendering |
| [`tests/command.spec.ts`](tests/command.spec.ts) | Command behavior, safe failures, and no-execution assertions |
| [`apps/web/tests/home-activity-review.e2e.ts`](../../../apps/web/tests/home-activity-review.e2e.ts) | Review disposition and evidence through the assembled Web app and command RPC |
| [`tests/delegation.e2e.spec.ts`](tests/delegation.e2e.spec.ts) | Provider-backed command success and failure through the host seam |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Home Activity service](../../home/activity/README.md) — durable identity and saved intent.
- [Human command registry](../commands/README.md) — command registration and invocation.
- [Home Activity subsystem](../../../docs/subsystems/home-activity.md) — domain and persistence semantics.

-----

<a id="model-experience"></a>
## Model Experience

Indirectly, through explicit Activity commands that add selected coordination context or enable a status report from an eligible target Session.

#### KV Cache effect

An explicit assessment adds the Activity objective, selected Workspace roots, and loaded Sensemaking Skill bodies to the active Session. After separate one-shot approval of the exact task and selected repositories, the coordinator starts one read-only DSH child Session per repository; those Sessions can inspect repository sources but cannot implement or mutate either repository. An assessment itself does not start implementation, grant write access, or change the active Agent's existing tools or permissions. Implementation delegation remains a separate Activity action with its own provider authorization. The target status tool is available only in an eligible live root DSH Session and appends a bounded self-report; it cannot dispatch work or change completion, verification, or acceptance state. A live root DSH Session that coordinates a saved Activity also sees the target inventory tool, but only when the Activity links both that Session and one of its own Workspaces — a Session link alone grants nothing, matching the coordination write path. The tool lists bounded Activity metadata and each linked root Session by Workspace title, prints an exact Workspace path only when two linked Workspaces share a title, omits every Activity, Workspace and Session identifier, reads no Session content, and cannot start, resume, or message a Session. A reconsideration adds the Activity intent, exact historical brief record, new question, and loaded Skills; it does not load current repository data. Its request guard permits only the structured record tool and denies every repository, provider, and delegation tool until the claiming turn ends. Delegation starts one provider execution and records the request, DSH admission, and provider report separately without implying verification or user acceptance. Continuation creates a new request from the saved objective, selected descriptive scope statement, and user's next step; it does not resume prior provider execution.


## Known Limitations and Deferred Work
<a id="known-limitations-and-deferred-work"></a>

Activity scope statements describe requested work; they do not change provider permissions. DSH runtime policy controls `spawn`; native Codex configuration and its configured permission mode control `codex`; native Claude Code configuration and permission handling control `claude-code`.

- The Web composer and SDK session.run() are the supported interaction surfaces; there is no standalone Activity browser or native Desktop command. SDK support requires a profile that mounts the Home Activity plugins.
- Create input is JSON text, and Activities cannot be edited or deleted through this command. `/activity continue` records a new explicit request; selecting a descriptive scope statement does not semantically prove the next step fits it or restrict provider permissions. Codex and Claude Code executions remain one-shot and cannot be resumed, inspected, or rolled back through Activity. The Session catalog shows summary metadata only; it does not inspect child conversations or prove provider admission.
- Assessment requires two registered Workspaces and both Sensemaking Skills to be available through the receiving Agent's existing DSH Skill registry. Read authorization is separately requested by the existing coordinator. The recorder binds repository ids, `HEAD` revisions, working-tree state, and observation times to a matching successful coordinator tool-result event in the originating Session; it does not independently inspect source contents, citations, or findings. Unavailable, dirty, changed, or stability-unknown sources require an incomplete brief. Saved briefs are agent-authored reports, not independent verification or user acceptance; opening the Activity does not recheck current repository revisions, so present applicability may be uncertain. The assessment installs a request-scoped tool guard bound to the queued instruction and the model turn that claims it. It blocks unrelated model tool calls until the brief is saved or canceled, that claiming turn ends, any approved coordinator call returns, and any started save settles. An unclaimed instruction is removed on cancellation, expiry, command unload, Agent disposal, or the restart/orphan sweep, so it cannot run without its guard. The guard does not change configured permissions; approved repository analysis uses one read-only DSH child Session per selected Workspace.
- Strategic reconsideration requires both Sensemaking Skills to be loadable but uses saved brief evidence only. Its decision is an agent-authored advisory record, not an owner decision, independent verification, or user acceptance; source freshness remains unknown. A tool guard prevents current repository reads and execution during reconsideration. Persistence or rendered-interaction tests do not establish live strategic effectiveness.
- Review evidence and its reported result are user supplied and not checked by DSH. The current disposition remains pending until the user changes it; reporting execution success does not accept the outcome.
- `/activity open` labels known provider stop reasons as reported completion, failure, partial output, or refusal; unrecognized reasons remain unknown. It shows report source and time, and uncertainty source category and observation time when available. DSH has no freshness check for a saved report, so it may be stale; opening an Activity does not query later provider state or retry work.
- Product classification uses only the captured bundle list or active preset modules using product-supplied metadata. Profile patches and runtime overlays are not classified; a stable label is limited to an exact shipped profile-template bundle list, and an unclassified preset remains unavailable. These labels do not establish sandbox isolation, permission enforcement, or Skill qualification.
- Recovery guidance offers inspection for pending or uncertain starts. It offers a separately and explicitly initiated request only when the saved outcome supports new work and a provider route is registered; registration does not establish credential readiness, consent, native permission, or admission. Activity exposes no stop action, and external one-shot runs have no Activity status query, transcript inspection, or resume action. Unclassified outcomes remain unresolved.
- Artifact locations, revisions, and Workspace selection are user supplied. The command does not inspect referenced files or infer a Git root from a Workspace directory; missing revisions remain unknown, and pointers do not verify execution context or provider output.

- External handoff source labels, summaries, and artifact references are user supplied. The command does not import external transcripts, synchronize external Sessions, or verify who performed reported work.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
