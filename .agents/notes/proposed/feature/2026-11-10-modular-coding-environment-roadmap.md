# Agent Note: Modular coding environment roadmap

Status: proposed

English | [中文](2026-11-10-modular-coding-environment-roadmap.zh.md)

## Problem

The owner selected DeepSeek Harness (DSH) as the common execution foundation for a modular coding-agent environment. The repository already supplies model adapters, agent delegation, Skills, workspaces, durable Sessions, and other composable capabilities. Other repositories describe additional skills, workflows, runtime extensions, intake systems, semantic knowledge, and mission coordination, but their names do not establish that DSH lacks those capabilities or can reuse their implementations unchanged.

Without one durable account of current capability, owner-selected direction, candidate sources, and unresolved choices, future work can mistake a completed connectivity pilot for a multi-repository product, rebuild existing DSH mechanisms, or couple DSH to a separate system without an owner decision.

## Proposal

Keep DSH as the common execution foundation and selectively adapt capabilities that create a demonstrated user or maintainer benefit. Treat this roadmap as a proposal for construction order and decision context, not as authorization to implement every item or as a requirement to follow the list mechanically.

For each next responsibility, identify one bounded outcome, confirm the relevant DSH substrate and source evidence, name authority and integration dependencies, and set observable acceptance criteria before implementation. Revisit the ordering when a real dependency, user need, or verified reuse opportunity changes the construction choice.

### Utilization-driven product development

Distinguish changes to product capabilities, beneficiary experience, verification, qualification, intellectual resources and actual agent competency. Each can be valuable; advancement in one does not establish advancement in another. Deterministic scenarios establish bounded mechanism behavior and regression evidence, not live agent judgment. PR #80's review-to-correction browser scenario is useful verification of existing mechanisms, not by itself new production behavior or general supervisory competence.

At consequential transitions, compare the next verification increment with genuine bounded utilization, capability construction, interaction improvement and other enabling work. Identify the intended developmental object, the object actually changed and the relationship between them. A locally successful sequence can displace the governing objective even when every increment is useful. Preserve valid enabling increments; do not make their completion an automatic priority over the beneficiary's next worthwhile accomplishment.

When sufficiently safe and authorized, undertake genuine development through the assembled product using an authorized live provider, ordinary permissions and isolated work where appropriate. Observe actual accomplishments, intellectual contributions, owner administrative burden and limitations. Let these observations generate consequential improvements and, where practicable, resume the original work through the improved product. Retain deterministic verification as supporting evidence. Do not manufacture defects, require a live-provider trial for every change, or bypass necessary verification, qualification and protected authority. This is a proposed developmental orientation, not an additional gate or an assertion that live supervision has been established.

### Recursive utilization-driven development

DeepSeek Harness development becomes a principal utilization scenario for DeepSeek Harness itself, and every sufficiently reliable improvement becomes an instrument for subsequent development. Three complementary execution environments make that loop recoverable:

- **Stable Host:** a known-good integrated runtime that owns the ordinary persistent Sessions and authorized credentials. Its live program files, state format, and authorization boundaries are not modified while a candidate is unqualified.
- **Active development workspace:** a registered Harness repository checkout on a short-lived repair or feature branch where the stable Harness and complementary coding agents perform actual engineering work. A local Git worktree isolates source; it is not a second product or a permanent integration frontier.
- **Disposable verification Host:** the exact candidate revision under isolated application state. Migration, restart, interrupted coordination, permissions, scope, and real utilization are exercised there before promotion, and a reproducible rollback with a supported state backup is part of the candidate's operational qualification; resetting a source checkout is not data-migration rollback.

The normal cycle is use, detection of a genuine impediment, a bounded repair, verification, integration, promotion, and use again. A qualified improvement is promoted regularly instead of accumulating on candidate branches. The stable Host may coordinate development of its successor; when the mechanism under repair is the one that would supervise its own repair, an external coding agent performs the change. Recursive utilization is not uncontrolled mutation of the live Host: publication, merging, deployment, permission, credential, and installed-state transitions remain explicit owner or protected-policy decisions, and full filesystem access is not coordination authority.

Success is actual integrated usage and reduced owner coordination burden, not the number of branches, tests, or documentation pages. This direction adds no sixth priority; it changes how the existing priorities are constructed and verified. ECC integration remains independent of the current stabilization frontier: it is used as optional engineering input only after a real focused responsibility demonstrates a useful contribution, and configuration alone establishes no model-quality claim.

### What utilization has already exposed

Genuine utilization has produced environment-level findings that deterministic scenarios did not. On Windows, the first `workspace-write` policy for a large dependency-installed checkout pays a one-time ACL propagation across the whole tree inside the Host's confinement call, before any child process exists; interrupting that call repeats the cost, and a checkout whose installed dependencies live behind a directory junction keeps the granted tree small. Confinement also denies piped child processes, so vitest/esbuild-based checks currently run outside a confined target while Git, lint, and compiler-only checks can run inside it. These are repair targets for the execution environment, not reasons to widen target authority or to switch target Sessions to Full Access.

Operational promotion needs its own evidence: exact stable and candidate identities, a non-secret state backup with a verified manifest, loading that state on a copy under the candidate, restoring after an interrupted promotion, and keeping the previous Host serving until the candidate is qualified. When the candidate's delta is additive state only, rollback is source rollback plus restoring the prior state copy; resetting a source checkout is not a data rollback.

### Superagent v1 feature completion contract

The owner wants to finish the usable Superagent feature and then develop the other capability families, not pursue an indefinitely expanding autonomous-development program. The bounded product is one central DSH root conversation from which the owner directs and supervises several existing DSH-native root Sessions in explicitly authorized repositories. Activities and responsibility records support that experience; they should not require repeated manual administration. Preserve the existing confirmation, resource access, sandbox, Session ownership and review contracts.

**Ordinary journey.** Begin in a root conversation with an objective. Discover the coordination entry without memorizing a command; create or recover a convenient visible Activity scope and select the intended repositories and Sessions through ordinary supported controls. Identify targets by meaningful names or paths with exact identities available for disambiguation. The coordinator receives only explicitly selected authorized evidence, recommends bounded responsibilities, and offers editable proposals without transcription. The owner reviews and confirms the exact target and scope before dispatch. The central conversation provides discoverable progress, attributed reports and explicit review or follow-up actions without switching to each target or copying text. Keep explicit selection and confirmation wherever the governing contract requires them; do not silently queue a report or dispatch work. Provide an accessible route to inspect, steer or interrupt an individual target through its existing authorized controls.

**Continuity and usability.** Reopen the Activity and its saved coordination history after closing the panel and after a supported Host restart; distinguish admitted, busy, denied, unavailable, stale, uncertain and completed work without accidentally repeating dispatch or treating self-reports as verified outcomes. Setup, ordinary follow-up and recovery should not require routine identifier lookup, linking commands, manual message relay or repeated reconstruction of previously established scope. Repair consequential lost-draft, target ambiguity, interaction and readability defects. The supported local Web experience must be operable with ordinary pointer and keyboard actions, with a basic narrow-screen check; secure remote access is a separate milestone.

**Bounded completion evidence.** On one coherent candidate revision, complete an ordinary authorized two-repository development objective with the supported live provider and existing Sessions, from initial scope to attributable results and a warranted next decision or stop. Include independently warranted review and correction only when the actual work calls for them; do not plant a defect. Demonstrate safe durable reentry without duplicate dispatch, ordinary interaction without forced clicks, and the existing relevant deterministic security and regression contracts. Record remaining limitations, independent evidence and actual owner-facing usability acceptance distinctly. Earlier pilots remain scoped historical evidence; inability to obtain a provider or a required review leaves that condition open, not passed.

**Stop and move on.** Once the bounded experience is realized and proportionately evidenced, stop expanding Superagent v1. Do not require general strategic intelligence, self-evolving Skills, advanced memory, new orchestration infrastructure, unrestricted autonomous assignment, continuous background supervision, every native provider, or Dark Factory integration. These are optional later feature responsibilities. Retain nonblocking improvements in existing planning surfaces only when useful. Finish applicable protected integration separately; feature construction, qualification, owner acceptance and canonical integration are different states. An external integration blocker need not stop independently warranted later feature construction, but it cannot be bypassed or described as completed integration.

### Superagent and the Responsibility Manager

Two complementary capabilities share this product, and the distinction decides what is being built. The Responsibility Manager is the operational capability responsible for assignments, scope, authorization, execution records, progress, attribution, accountability and recovery; it remains available for direct inspection and intervention whenever that is useful. Superagent is the intelligent capability responsible for understanding a development objective, formulating responsibilities, organizing agent contributions, collecting authorized results, evaluating what those results establish, adapting the strategy and determining whether continuation is warranted. The Responsibility Manager is an instrument Superagent uses, not an administrative system the owner must routinely operate. The owner's primary activity should be directing development, not administering coordination.

Three levels of product improvement are distinct. Presentational simplification improves discovery, terminology, readability and information presentation. Interaction simplification reduces navigation, repeated configuration and unnecessary interaction steps. Responsibility redistribution moves routine coordination work from the owner to Superagent. Only the third is the governing ambition, and the first two should serve it. Within established authority, Superagent should understand the governing objective, resolve appropriate repositories and Sessions, formulate warranted responsibilities, recognize dependencies and conflicts, organize concurrent or sequential execution, monitor progress and identify blockers, collect substantive authorized results, distinguish target self-reports from verified accomplishments, determine whether review or correction is warranted, formulate subsequent responsibilities, and continue, adapt, escalate or conclude as appropriate. Redistributing operational responsibility is not transferring unrestricted governing authority.

Three supervision levels are also distinct. Responsibility-level supervision has the owner review individual responsibilities. Objective-level supervision has the owner authorize a bounded objective, after which Superagent organizes its constituent responsibilities within the established authority. Mission-level supervision has Superagent adapt successive objectives and coordinate sustained development under a broader delegated mandate. Conversation-first objective-level supervision is the Superagent v1 experience; sustained mission-level supervision remains a longer-term product direction and not a v1 requirement, and neither indefinite background supervision nor unrestricted autonomous execution is required.

What has actually been demonstrated is narrower than the full objective-level description, and the difference governs what may be claimed. One approval authorizes exactly one prompt per target inside one objective. Superagent formulated different responsibilities per repository, organized their delivery, collected attributed results, distinguished self-reports from evidence it rechecked, and reached a supervisory conclusion that declined further work. That is agent-led coordination of one authorized objective plus supervisory conclusion. It is not adaptive continuation under a broader delegated authority envelope: no mechanism yet authorizes a second round of responsibilities within the same approval, renews an earlier approval, or lets Superagent keep dispatching as evidence changes. A follow-up responsibility needs its own authorization. Describing the demonstrated capability as standing objective-level authority over subsequent responsibilities would overstate it, and mission-level supervision remains undemonstrated rather than merely unimplemented.

Authority is not one quantity, and treating it as one is what makes Full Access look like coordination permission. Filesystem and execution permissions, approval policy, cross-Session coordination authority, intellectual and developmental discretion, repository mutation authority, and publication and protected-integration authority are separate. Full Access is a filesystem and execution setting, not coordination authority, and the shipped `danger-full-access` preset also selects an approval policy that rejects every approval prompt, so a Session under that default cannot obtain the per-objective authorization conversational dispatch needs. The supported alternatives are a preset whose approval policy can ask, the owner-selected trusted deployment mode, or the authenticated Responsibility Manager route, which is authorized by the owner's own interaction and does not depend on the approval policy. Any change to governing authorization semantics must be explicit, reviewed and consistent with repository policy.

Completion is assessed by utilization rather than feature count: observable owner burden and useful developmental accomplishments. The comparable measures are the necessary owner decisions, unnecessary administrative interventions, configuration reviews and repeated selections, dispatch confirmations, panel transitions, manual report transfers, identifier and command lookups, explicit prompts needed to continue routine work, requests for assistance, unnecessary serialization or delay, useful intellectual and developmental accomplishments, and authority comprehension and intervention effectiveness. A baseline is preserved rather than weakened, because a comparison against a degraded baseline establishes nothing.

Preserved utilization evidence at 2026-12-08 establishes that one central conversation can direct two existing repository Sessions with one explicit approval and attributed per-Session reports without manual transcription, and that coordination state survives a supported Host restart without duplicate dispatch. It also records what was still missing at that revision: the objective route kept no durable responsibility record, a new conversation had no supported way to resolve repository roots, the objective route's approval requirement was unavailable under the default Full Access preset, and the coordination entry existed in the session header but was not advertised in the command palette. Those recorded tests were run by independent testers; tester observation is not owner acceptance, and owner acceptance and protected integration remain separate states.

### Product direction and capability status

The owner-selected direction is a modular coding environment that can combine multiple model and agent runtimes with work across repositories in a coherent development workflow. Users should be able to compose reusable Skills, specialized agents, commands, and configurable hooks; resume bounded work across sessions; and use adaptive delegation, context management, memory, learning, observability, verification, permissions, and evidence attribution. Advanced Sensemaking and durable mission coordination remain optional capabilities.

The owner-confirmed multi-model Windows pilot is complete. It establishes a multi-model delegation foundation; it does not demonstrate one conversation orchestrating several repositories, shared native sessions, common provider authentication or permission policy, or a mission-control relationship.

| Status | Existing capability | Limit of the evidence |
| --- | --- | --- |
| Demonstrated by the completed pilot | DSH can delegate work through multiple model/runtime integrations; see the [native Codex](../../../../packages/subagent/subagent-codex/README.md) and [Claude Code](../../../../packages/subagent/subagent-claude-code/README.md) providers. | The providers retain host-specific sessions, authentication, settings, and execution controls. Pilot completion does not establish cross-repository orchestration or shared authority. |
| Demonstrated Priority 2 slice | The Web profile provides `/review` with a reusable reviewer Skill, a restricted child preset, and an advisory evidence hook; see [`dsh-command-code-review`](../../../../packages/interaction/command-code-review/README.md). | This is one read-only workflow verified through the production Loader and AgentLoop with a deterministic model adapter; it does not complete the reusable-capability family or qualify live-model and native-provider behavior. |
| Reusable instructions and agents | The [filesystem Skill provider](../../../../packages/skill/skill-filesystem/README.md), [subagent providers](../../../../packages/subagent/README.md), and [agent presets](../../../../packages/preset/README.md) load reusable instructions and compose child agents. | Host discovery and Skill behavior are not identical by assumption; verify each target host. |
| User commands and extension points | DSH exposes [interaction commands](../../../../packages/interaction/README.md), Cordis plugin composition and events, and selected experimental compatibility integrations. | These do not constitute one universal hook API, and a hook does not gain security authority merely by running. |
| Project and task coordination | The [workspace](../../../../packages/workspace/workspace/README.md) groups named projects and Sessions; [teams](../../../../packages/team/agent-team/README.md), [workflows](../../../../packages/workflow/workflow/README.md), [goals](../../../../packages/goal/goal/README.md), [jobs](../../../../packages/jobs/README.md), and [schedules](../../../../packages/schedule/README.md) provide distinct coordination primitives. | A project grouping is not one multi-repository conversation. These primitives do not automatically provide one durable delegated-work product or a Dark Factory Campaign. |
| Session history and context | [Session logs](../../../../packages/session/README.md), [Session queries](../../../../packages/session-query/README.md), [context](../../../../packages/context/README.md), [compaction](../../../../packages/compaction/README.md), and feedback and telemetry packages support reconstruction and observation. | They are not, by themselves, cross-repository semantic memory or an adaptive learning policy. |
| Execution controls | DSH provides credential, approval, and [sandbox](../../../../packages/sandbox/README.md) capabilities alongside provider-specific native controls. | A parent’s policy is not proven to constrain every native child process; permission and evidence rules must be explicit at each integration. |

### Candidate source repositories

These candidates are sources for selective evaluation. The references below support only the stated capability descriptions; they do not claim DSH integration or prove that upstream behavior is portable. A repository license applies to that repository's material, not automatically to separate hosted services or dependencies.

| Source and evidence | Capabilities worth evaluating | DSH relationship and likely reuse | Limits, dependencies, and open checks |
| --- | --- | --- | --- |
| [Everything Claude Code (ECC)](https://github.com/affaan-m/ECC) [README](https://github.com/affaan-m/ECC/blob/main/README.md), [MIT license](https://github.com/affaan-m/ECC/blob/main/LICENSE) | Reusable Skills, specialized agents, commands, hooks, rules, memory practices, and multi-host configuration. | DSH already has Skills, agents, commands, plugin extension points, and experimental hook compatibility. Select individual Skill/workflow content or adapt a specific hook/configuration through the owning DSH extension point. | Review each host’s command, tool, and hook semantics before adaptation. Do not assume repository licensing covers the separate ECC Tools service or that its host configuration runs in DSH unchanged. |
| [Superpowers](https://github.com/obra/superpowers) [README](https://github.com/obra/superpowers/blob/main/README.md), [MIT license](https://github.com/obra/superpowers/blob/main/LICENSE) | Skills for brainstorming, implementation planning, test-driven development, debugging, verification, and subagent-driven work; host-specific installation guidance. | DSH’s Skill provider and subagent/workflow mechanisms supply possible homes. Reuse a small set of compatible Skills or re-express a useful workflow as DSH configuration or a plugin. | Upstream installation and tool names vary by host. Check Skill frontmatter, tool assumptions, and each workflow in DSH before calling it portable; do not add the upstream suite wholesale. |
| [DSH Superagent Prototype](https://github.com/ThorStarlord/dsh-superagent-prototype) [README](https://github.com/ThorStarlord/dsh-superagent-prototype/blob/main/README.md), [MIT license](https://github.com/ThorStarlord/dsh-superagent-prototype/blob/main/LICENSE) | Research prototype patterns for GitHub or optional Feishu intake, admission, Tickets and Assignments, worker Sessions, isolated ticket directories, and operator handoff. | DSH already has workspace, subagent, Session, Goal, Job, and Team primitives. Evaluate validated intake or handoff patterns against those owners; any implementation should use DSH’s existing composition and persistence mechanisms where they fit. | The upstream README labels the project a research prototype, not an official or production-ready product. Intake credentials, Feishu, ticket policy, and directory isolation add dependencies; no prototype behavior establishes a production authority model. |
| [Dark Factory](https://github.com/ThorStarlord/dark-factory), with the current comparison in [fork foundation](../../../../docs/fork-foundation.md) | Durable mission authority, Campaign transitions, bounded delegation, evidence admission and reconciliation, protected integration, and recovery. | DSH has adjacent Goal, Workflow, Team, Session, and sandbox capabilities, but they are not equivalent. Keep Dark Factory independent. A future relationship must explicitly select among independent harnesses, a typed layered adapter, or capability-by-capability consolidation. | The repository is private and no public license is declared in the inspected source metadata. Do not reuse source without owner authorization. Do not assume a shared database, identical Goals, inherited authority, or migration permission. |
| [Sensemaking Skills](https://github.com/ThorStarlord/sensemaking-skills) [README](https://github.com/ThorStarlord/sensemaking-skills/blob/main/README.md), [MIT license](https://github.com/ThorStarlord/sensemaking-skills/blob/main/LICENSE) | Local repository understanding, source-linked knowledge, prospective reasoning, and optional construction guidance through reusable Skills. | DSH can load Skills and provides Session query, context, feedback, and telemetry. Those are useful integrations but are not equivalent to a durable semantic repository model. Start with optional Skills or references; consider a DSH plugin only for a validated persistent capability. | The source describes a local-first Python tool and Skills. Transfer across projects, long-term knowledge quality, write authority, retention, and maintenance costs need direct evaluation; do not make it a core dependency by default. |
| [Pi](https://github.com/earendil-works/pi) [README](https://github.com/earendil-works/pi/blob/main/README.md), [MIT license](https://github.com/earendil-works/pi/blob/main/LICENSE) | A minimal agent runtime, a multi-provider model API, Skills, packages, and extension/plugin mechanisms. | DSH already uses pi-ai in its [Pi model adapter](../../../../packages/llm/llm-pi-ai/README.md). Proposed [Pi extensions](2026-10-03-pi-extensions-bridge.md) and [Pi plugins](2026-10-03-pi-plugins-compatibility.md) notes map compatibility gaps; neither proposal is a shipped bridge. Evaluate specific adapters or compatibility levels only when a user needs them. | Pi’s README states that the harness has no built-in permission system and that some agent features are outside its core. DSH must retain its own execution and permission controls. Pi extension and plugin APIs have different maturity and host behavior; recheck the exact version and test each supported capability. |
| [OpenCode](https://github.com/anomalyco/opencode), with the narrow comparison recorded in the [DSH request-recovery note](../../implemented/architecture/2026-06-21-bounded-llm-request-recovery.md) | A bounded request-recovery comparison only. | DSH already owns provider failure handling, visible retry attempts, and durable retry state. The prior comparison can inform a specific future review; it does not identify a missing DSH subsystem or selected integration. | No broad OpenCode capability or license review is recorded here. Verify a pinned upstream source and its license before using it for any new decision. |

### Provisional construction priorities

The owner selected this initial order. Each group names a user outcome and completion evidence; its placement is revisable, and reaching one item does not authorize the next.

#### 1. Multi-repository orchestration in one conversation

**Purpose and user capability:** A user can direct one coherent coding workflow across explicitly selected repositories and understand which repository each action, change, and result belongs to.

**Existing substrate:** DSH has persistent workspace projects, filesystem and process providers, durable Sessions, and subagents. Workspace grouping alone does not make several repositories available to one conversation.

**Dependencies and meaningful completion:** Specify repository membership, working directories or worktrees, branch ownership, per-repository permissions, and result attribution. Demonstrate a user task that reads and changes at least two selected repositories, identifies the source revision for each change, and respects each repository’s independent controls. Do not assume a common native session or credential context.

#### 2. Reusable Skills, specialized agents, commands, and configurable hooks

**Purpose and user capability:** Users can reuse maintained procedures and role-specific agents, invoke named commands, and configure event-driven extensions for their chosen workflow.

**Existing substrate:** DSH has `SKILL.md` loading, subagent providers and presets, interaction commands, Cordis plugins and events, and limited experimental hook compatibility. ECC and Superpowers provide candidate content and patterns.

**Dependencies and meaningful completion:** Define supported configuration, composition, ordering, lifecycle, host compatibility, and error reporting for each adopted mechanism. A useful release lets a user enable one documented Skill, agent, command, and hook in a supported profile, verifies each behavior, and states where host semantics differ. Keep enforcement authority in explicit policy owners; a callback alone is not a permission system.

#### 3. Persistent delegated work and bounded autonomous continuation

**Purpose and user capability:** Users can delegate a scoped task, leave or restart the parent conversation, and later inspect, continue, cancel, or accept the child result within stated limits.

**Existing substrate:** DSH already has durable Sessions, continuable subagents, per-Session Goals, team task boards, workflows, background jobs, and scheduled follow-ups. These have different owners and lifetimes; this direction may be composition or focused product work rather than new infrastructure.

**Dependencies and meaningful completion:** Define task ownership, durable status, resume and cancellation behavior, autonomy limits, evidence returned to the parent, and recovery after process loss. Verify a delegated task across the relevant restart and failure cases. Do not equate these primitives with Dark Factory Campaign authority.

#### 4. Adaptive orchestration, memory, context management, and learning

**Purpose and user capability:** The environment can select useful delegation and context actions from observed work while retaining inspectable evidence and allowing the user to correct or constrain the result.

**Existing substrate:** DSH has provider routing, context assembly, compaction, Session search and tracing, feedback, and telemetry. It does not thereby provide persistent cross-repository semantic memory or a validated learning policy.

**Dependencies and meaningful completion:** First define which data may be retained, who can read or change it, how evidence is attributed and corrected, and which actions require approval. Complete a bounded workflow where a user can inspect the source evidence behind one adaptive choice, correct a wrong memory, and observe that the correction affects only authorized future work.

#### 5. Advanced Sensemaking and optional mission-control integration

**Purpose and user capability:** Users may add source-linked repository reasoning or durable mission coordination when a concrete workflow benefits from it, without making either requirement for ordinary DSH coding.

**Existing substrate:** Sensemaking Skills can be evaluated as optional reusable guidance. DSH has Session and task coordination primitives. Dark Factory remains a separate system with distinct authority and campaign records.

**Dependencies and meaningful completion:** Establish the user value and data/authority model for each optional capability separately. A Sensemaking adoption needs verified output quality, sources, and lifecycle behavior. A Dark Factory relationship needs a new explicit owner decision, a chosen A/B/C relationship, and defined typed authority and evidence exchange before implementation. Continued independence is a valid outcome.

### Architectural boundaries and unresolved choices

Keep these distinctions explicit when selecting work:

- Multiple model providers do not imply multi-repository orchestration.
- Native Codex and Claude Code do not share one Session, authentication context, or permission policy by default; DSH adapters do not erase host-specific controls.
- Portable `SKILL.md` files may rely on host-specific tools or conventions. Verify each target host rather than promising uniform behavior.
- DSH Tasks, Goals, Workflows, Teams, and Sessions have separate contracts; none is equivalent to a Dark Factory Campaign.
- A hook may observe or transform an event only within its configured runtime. Security enforcement requires an explicit authority and policy path.
- Evidence needs source, repository, Session or run, agent/provider, and relevant permission context wherever those facts affect review or acceptance.
- Dark Factory remains independent until a future explicit decision chooses another relationship. The existing A/B/C alternatives remain open.

The order of repository selection, worktree ownership, and branch integration for a multi-repository conversation remains open. The user-facing model for hook configuration and host-specific Skill discovery remains open. The retention, correction, and authority model for semantic memory remains open. The runtime and recovery model for continuing work after restart remains open. None should be silently resolved by selecting a source repository or by reusing a similarly named DSH primitive.

### Selecting the next bounded responsibility

Choose one user or maintainer outcome from this roadmap only when repository evidence supports it. Inspect the current package owner and its documented behavior first. Check the candidate source and license when external material matters. Separate existing mechanisms from the actual gap, and state integrations, permissions, and source attribution before choosing a design. Define a small, observable acceptance result and the relevant repository-prescribed verification. If authority, dependency, or user value is unresolved, record that decision boundary instead of implementing an assumption.

## Alternatives considered

**Import one framework as the product architecture.** Rejected because the candidate repositories have different runtimes, permissions, persistence, maturity, and licensing. DSH already supplies useful execution infrastructure, and adopting a complete framework would couple unrelated product decisions.

**Recreate Dark Factory inside DSH.** Rejected because similar names do not establish equivalent mission authority, campaign transitions, evidence admission, or recovery. The relationship remains an explicit future decision; Dark Factory keeps its current ownership meanwhile.

**Treat the completed multi-model pilot as the next product.** Rejected because it establishes provider connectivity and delegation, not the multi-repository workflow or shared authority the owner selected for further development.

**Put the roadmap in always-loaded instructions or architecture reference.** Rejected because the roadmap is proposed strategic direction, not a standing order or current architecture contract. This proposed Agent Note owns the rationale; the existing fork-foundation page links to it for discovery.

## Acceptance criteria

- A new coding agent can find the selected DSH foundation and provisional priority order from the fork-foundation page.
- The note distinguishes the completed multi-model pilot and existing DSH capabilities from proposed work.
- Each required candidate source has evidence links, a bounded capability description, a DSH comparison, a likely adaptation form, and its meaningful limitations or license status.
- The note states the requested architectural boundaries, keeps Dark Factory independent, and records unresolved choices without deciding them implicitly.
- Chinese and English counterparts mirror the structure and their pairing record is regenerated.
- Documentation checks pass, except for an already established Windows-only symlink failure that is reported with its exact evidence and no other failure is concealed.

## Risks

- Upstream features, names, and licenses can change; implementation work must recheck the exact source and version instead of treating this inventory as a permanent endorsement.
- An inventory can become a second, stale capability catalog. Package READMEs and source remain authoritative for what DSH currently does; this note owns only the strategic comparison and open construction choices.
- A priority can be mistaken for a commitment or dependency. Revisit its order when a concrete task provides new evidence, and do not implement a later group only because an earlier group was completed.
- Similar workflow terms can hide different authority or persistence. Keep each integration explicit and preserve independent runtime, authentication, permission, and evidence controls.
