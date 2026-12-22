# Agent Note: Personal developmental partnership and persistent supervision reconception

Status: proposed

English | [中文](2026-12-16-developmental-partnership-reconception.zh.md)

## Problem

The [personal agentic development environment](2026-12-09-personal-agentic-development-environment.md), [adaptive developmental intelligence](2026-12-12-adaptive-developmental-intelligence.md), [ECC integration](2026-12-09-ecc-ecc2-capability-integration.md) and [heterogeneous execution](2026-12-12-heterogeneous-execution-environment-orchestration.md) proposals describe valuable capabilities, but the Generation 5 program still produced repeated owner report transfer, repeated context reconstruction and mechanism-level qualification without an ordinary owner experience of sustained developmental supervision. Issue #97 records the owner-endorsed reconception: the governing product is a personal developmental partner; persistent developmental supervision is its immediate realization; intelligent agent coordination is a constituent capability rather than the product's purpose.

Issue #97 reports repeated external review and prompt transfer, four coordinator attempts, setup and approval-delivery failures, and one independently originated coverage responsibility with no target dispatch. Local Generation 5 reports confirm the four recorded coordinator Sessions and their expenditure, the setup and prebuilt-CLI failures, the standing-mandate candidate, the isolated Hermes exercise, and the two supervisor-owned OhMyGame cycles. The records also confirm that no target responsibility was dispatched and that the native owner approval remains pending.

The evidence supports eight developmental problems. They are a reconstruction of the issue's findings, not eight independently measured incidents.

| Problem | Evidence | Epistemic status |
| --- | --- | --- |
| Means–ends displacement | Mechanisms and checks advanced without an ordinary owner-visible accomplishment. | Established from program reports; causal contribution to owner behavior is a hypothesis. |
| Qualification without utilization | The candidate passed artifact checks and typecheck while the owner-confirmed target journey remained unexercised. | Established; the consequence for adoption is a hypothesis. |
| Developmental substitution | External governing agents and reviews supplied judgment the product did not receive from its own supervisor. | Established from the issue and reports; whether the product can absorb it is a hypothesis. |
| Owner burden displacement | Session, context, and approval-delivery work remained outside the product. | Established from the issue; exact frequency is not independently measured. |
| Product identity drift | Coordination mechanisms became the apparent goal while developmental partnership remained implicit. | Established as a documentation and reporting pattern; causality is a hypothesis. |
| Capability composition inadequacy | Hermes, ECC and Sensemaking were available but did not establish productive cooperation on one accomplishment. | Established for the recorded exercises; generality is a hypothesis. |
| Economic intelligence inadequacy | Repeated reconstruction and retries persisted despite expenditure containment. | Established from reports; the causal share of each cost is not separated. |
| Operational–intellectual mismatch | Costly operational work competed with the intellectual judgment that warranted the work. | Established as an observed pattern; the causal mechanism is a hypothesis. |

## Proposal

Develop the product as a personal developmental partner. Its governing accomplishment is increased net developmental leverage: greater realization of the owner's ambitions with less unnecessary owner labor and proportionate computational expenditure. Persistent developmental supervision and intelligent agent coordination are constituent capabilities. They are judged by whether the owner receives better-warranted accomplishments, not by the number of available mechanisms.

The [existing product proposals](2026-12-09-personal-agentic-development-environment.md) remain the starting architecture. This note reconciles them with observed Generation 5 evidence and replaces their implicit assumption that a qualified coordination mechanism will produce a useful supervisory experience.

### Owner experiences

The product owes concrete experiences, not merely capability descriptions. Ordinary operation means the owner states an ambition, scope and resource authorization; the supervisor recovers source-linked understanding, selects a worthwhile responsibility, organizes authorized execution, reconciles evidence, and continues. The owner should see accomplishments, unresolved consequences and consequential decisions, not internal Session administration.

| Experience | Required behavior | Distinguishing failure |
| --- | --- | --- |
| Intelligent agent coordination | Selects relevant specialists, states bounded responsibilities, preserves source attribution, and returns a useful synthesis. | Dispatching every plausible specialist or reporting activity without an accomplishment. |
| Persistent developmental supervision | Carries an objective across interactions: recovers prior evidence, originates warranted successors, and reconciles results without the owner copying reports. | Treating a new Session or remembered transcript as continuity by itself. |
| Personal developmental partnership | Uses accumulated understanding to offer a worthwhile next responsibility within the owner's authority and to explain what changed. | Presenting a backlog, asking the owner to restate context, or claiming autonomy from simulation. |

The partnership must handle ordinary operation and six consequential situations.

- **Returning after interruption:** recover intent, evidence, authorization state and pending responsibility without rediscovery or fabricated approval. Distinguish what is known, uncertain and superseded.
- **Changed intent:** preserve completed work and its evidence, identify what the new intent makes irrelevant, and reconsider scope instead of silently continuing the old objective.
- **Rejected authorization:** keep the proposal and evidence available, do not replay it, and continue only independently worthwhile work within authority.
- **Conflicting specialist judgments:** preserve attribution, state the contested claim and evidence, and adjudicate substantively rather than averaging or selecting by confidence.
- **Unsuccessful implementation:** separate the failed action, an unknown outcome and a changed source state; do not report a retry as a new accomplishment.
- **Unknown usage:** fail closed for further expenditure until the owner or an authoritative accounting mechanism resolves it.

Owner authority means deciding purposes, consequential risks, protected operations and resource allocation. Owner labor means reconstructing context, copying reports, rediscovering authorization, administering Sessions, or resolving avoidable setup failures. Removing the latter is the product's responsibility; transferring the former to an agent is not.

### Discriminating architectural requirements

The experiences require: one authoritative owner for each identity, authorization and expenditure state; recovery of source-linked understanding without reconstructing complete Session histories; durable distinction between a claim, an accepted decision and a verified effect; explicit adjudication of conflicting judgments; preserved completed work across changed intent; and an accounting trail that separates known from unknown usage. A mechanism that supplies none of these is not part of the supervisory experience merely because it is available.

### Architectural alternatives

All three alternatives retain native protected approvals and existing execution mechanisms. They differ in which system owns persistent understanding and supervisory continuity.

| Alternative | Persistent understanding and continuity | Execution, authorization and expenditure | Status |
| --- | --- | --- | --- |
| A: DSH-native supervision | DSH Activity records, source-linked reports and root Sessions; Sensemaking and ECC provide optional advice; Hermes recall is optional and subordinate. | DSH owns all three through native Sessions and durable envelopes. | Preferred current realization; preserves one control plane. |
| B: Hermes-centered supervision | Hermes profile memory and Session recall own supervisory continuity and recall. | DSH remains the execution and authorization owner; expenditure reaches Hermes as governed evidence, not as Hermes accounting authority. | Candidate only where a measured Hermes continuity benefit warrants federation. |
| C: Compositional developmental partnership | A product-level set of experiences and authority rules, realized through A or B; compact source-linked briefs preserve understanding across the chosen supervisor. | The realization's native owner remains authoritative; composition creates no new runtime. | Recommended product design; current realization is A. |

The [heterogeneous execution proposal](2026-12-12-heterogeneous-execution-environment-orchestration.md) and [adaptive developmental intelligence program](2026-12-12-adaptive-developmental-intelligence.md) remain relevant. Neither selects the Hermes runtime as a dependency. On `sync/rc4`, the optional switched-off [`@deepseek-ai/dsh-superagent-home`](../../../../packages/experimental/superagent-home/README.md) bundle provides an experimental DSH-native realization of selected Hermes Agent capabilities: `MEMORY.md`/`USER.md` memory and owner-approved `memory_propose`, Activity-scoped SQLite FTS5 `activity_session_search`, owner-approved `skill_manage`/`skill_curation`, and an opt-in proposal-only curator. The curator enforces its estimated-hard token envelope through the token meter, including each request's output allowance; exhaustion or unknown usage denies later requests; it stages proposals but cannot accept them. With that curator row enabled, the owner-initiated `/curator pending`, `/curator accept <id>`, and `/curator reject <id>` commands decide its staged records by id, and no model-facing accept tool exists. Autonomous unbudgeted background loops and the messaging gateway are not extracted. Hermes profile memory is not DSH approval, and no Hermes-centered control plane is present.

The `dsh-v0.3.0-rc.4` tree supplies optional Change requests & worktrees, Connectors, Auto review, Timeline, and Session auto-resume, on-demand Codex and Claude Code subagent bundles, and default-on Computer use. These are execution substrate; they do not supply the persistent supervisory experience, the owner-confirmed target dispatch, or the comparative evidence that remain pending.

### Ownership of persistent supervisory state

| Concern | Authoritative owner | Permitted contributor |
| --- | --- | --- |
| Persistent understanding | DSH Activity records and approved source-linked reports; Sensemaking for governed semantic knowledge | Hermes recall, ECC practices, specialist reports |
| Supervisory continuity | The selected supervisor's durable Session and Activity identity; in A, DSH | A compact approved brief and native Session recovery |
| Execution | DSH Sessions and native runtimes | Hermes or other external runtimes only through separate execution ownership |
| Authorization | Native DSH owner confirmation and qualified standing authority | Sensemaking, ECC and Hermes may advise but cannot authorize |
| Expenditure accounting | DSH durable envelopes and provider admission | OhMyGame project aggregation and reporting, not enforcement duplication |

Unresolved capacity is stated rather than invented. A Hermes-centered supervisor may recover its own profile memory while DSH remains authoritative for a target's expense and approval. The supervisor must not present Hermes recall as proof of authority or DSH accounting as a Hermes grant.

### Persistent developmental understanding

Recovery should separate operational state, information, intellectual rationale and developmental significance. Operational state belongs to native Session and Activity records. Information belongs to exact source bytes and identities. Rationale belongs to supervisor judgments and specialist reports. Developmental significance belongs to the explanation of which new possibilities the accomplishment makes available.

A compact developmental brief is the economical recovery artifact. It preserves accomplishments, explanations, unresolved contradictions, source identities, transformed possibilities and outstanding authority limits, and it cites approved report pins. The [persistent supervision pack](../../../../apps/cli/config/examples/persistent-supervision/SETUP.txt) now validates a brief through `report_intake.py brief`: every cited report must be approved, its revision and digest must match the catalog, and its current bytes must still match the pin. Validation establishes identity and currentness, not the correctness or acceptance of the judgment.

Prefer an approved brief plus targeted reads of decision-critical originals over reading every prior Session. Prefer existing Activity handoffs and source-linked reports over a new database. If a later receiving failure shows that a brief cannot preserve a necessary distinction, that failure is the evidence for a new mechanism.

### Developmental economy

The corrected known coordinator expenditure is 1,587,395 tokens across four Sessions: 557,610, 525,758, 391,351 and 112,676. The earlier 337,330 figure for the fourth Session was reconciled to the authoritative 391,351 record. This is known coordinator expenditure, not a complete portfolio cost; unknown and historical unrecorded usage remains unknown. A separate known OhMyGame product expenditure of 843,183 tokens is product-side evidence and is not folded into the coordinator total.

| Cost source | Evidence | Current response |
| --- | --- | --- |
| Repeated context reconstruction | Four coordinator Sessions and repeated report transfer. | Compact source-linked briefs and targeted original reads. |
| Redundant exploration and setup | Prebuilt CLI misclassification, stale dependency resolution, catalog and overlay setup, missing owner pack. | Keep source-launch and artifact qualification explicit; validate setup as receiving evidence. |
| Owner intervention | Native approval remains pending; setup and approval delivery required external effort. | Preserve one protected confirmation; remove routine Session administration from owner responsibility. |
| Retries and lost accounting | Concurrent storage loss, unknown usage and reconciled Session records. | Fail closed on unknown usage; prefer durable native records and do not tune away disclosure. |

The measure remains multidimensional: beneficiary accomplishments, owner attention and intellectual labor, operational labor, known and unknown expenditure, judgment quality, continuity and legitimate independence. No composite score is constructed. The existing evidence does not establish that integrated supervision is cheaper or better than an ordinary direct coding agent on comparable responsibilities. The two local OhMyGame cycles were supervisor-owned realization, not target-Session supervision, and the coordinator overhead is large relative to those bounded outcomes. This is a negative comparative finding that must remain visible.

### Constructed increment and receiving evidence

The [persistent supervision pack](../../../../apps/cli/config/examples/persistent-supervision/SETUP.txt) was extended with read-only brief validation, an example brief and tests. The suite passed 18 tests. The example brief verified against the example report. A real OhMyGame brief, written from the retained owner-approved reports, verified with both source reports unchanged at revisions `8704c6acba83` and `d8f8c56511ce`. The brief preserves the two reported accomplishments, their rationale, the unresolved route-coverage and local-only limits, the later baseline work absent from the older reports, possible successors and authority limits.

This establishes deterministic recovery and source identity. It does not establish that an independent receiving agent can appropriate the brief as understanding, or that a target responsibility was dispatched. The retained candidate also includes native Activity handoffs, a bounded standing-mandate candidate and deterministic ECC Loader composition; all retain their recorded limits. The pending owner approval remains the protected boundary for target-Session supervision.

### Continuation strategy

Continue Generation 5 as the candidate baseline. Do not start Generation 6 merely because documentation and pack mechanics improved. The warranted next steps are: complete one genuine owner-confirmed bounded target responsibility through the native route; use a source-linked brief to originate the successor and reconcile its report in a later interaction; compare the owner attention and expenditure with the ordinary direct-agent baseline; and evaluate Hermes federation only if it demonstrably reduces report transfer while preserving DSH authority. Extend to multiple projects only after that receiving evidence. The [drafted comparison protocol](../testing/2026-12-22-superagent-home-supervision-comparison.md) fixes one task and the stop, metric, and decision rules for that comparison; it has not been executed.

## Alternatives considered

**Create another supervisory runtime or orchestration service.** Rejected. Composition C does not require a new service; the current DSH Activity, Session, authorization and expenditure owners already hold the authoritative state. A new control plane would duplicate ownership and recovery.

**Select Hermes as the mandatory supervisor.** Rejected. The isolated exercise demonstrated memory, recall and Skill discovery, not a better supervised accomplishment. Hermes delegation routing is not DSH authorization and its profile memory is not owner acceptance.

**Import complete external frameworks to obtain the experience.** Rejected. The evidence identifies missing organization and recovery, not missing catalogs. The existing Sensemaking and ECC resources remain optional contributions.

**Treat the recovered report or brief as authority.** Rejected. Reports are claims, brief validation is identity and currentness, and native protected decisions remain separate.

**Optimize expenditure alone.** Rejected. Lower token use at the cost of a missed defect, a lost source distinction or a false approval would reduce developmental leverage.

**Supersede the PR #83 proposals with a competing roadmap.** Rejected. This note reconciles the existing proposals; it is not an authority grant or a new program.

## Acceptance criteria

The maintained product definition, architecture, roadmap and qualification documents link this reconception without duplicating it. The owner experiences and six consequential situations are explicit, the architectural alternatives and ownership of persistent state are discriminating, and the eight problems distinguish observations from causal hypotheses. The brief mechanism is tested, a real brief verifies against approved sources, and its limits are stated. Comparative economy findings preserve the negative result and do not claim a complete portfolio cost. Native target dispatch, owner acceptance and any protected promotion remain separate receiving evidence.

## Risks

The reconception can become another documentation program that delays use. Briefs can become stale summaries that hide contradictions; validation must not be mistaken for judgment. A Hermes federation can create two control planes or copy credentials. Expenditure accounting can be optimized by omitting unknown usage. Each risk favors narrower construction, source-checked recovery and explicit protected limits over more mechanisms.
