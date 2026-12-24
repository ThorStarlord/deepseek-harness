# Agent Note: Superagent Home supervision comparison protocol

Status: proposed

English | [中文](2026-12-22-superagent-home-supervision-comparison.zh.md)

## Problem

The Generation 5 baseline recorded 1,587,395 coordinator tokens across four Sessions and zero target dispatches. Runtime mechanisms and tests have since improved, but no single unchanged task has compared the optional Superagent Home supervision journey with an ordinary direct coding agent. Without a pre-registered task, controls, stop caps, metrics, and decision rule, a later extraction proposal could treat mechanism availability or a selective demo as evidence of better developmental leverage. The [roadmap status](../feature/2026-11-10-modular-coding-environment-roadmap.md) records what exists; this note drafts the comparison that is still missing.

## Proposal

Draft one controlled comparison and do not execute it as part of this proposal. The first trial uses OhMyGame issue #1960 on a frozen, clean base: support `/goal <objective>` in Codex chat through native `thread/goal/set`, `thread/goal/get`, and `thread/goal/clear`, handle `thread/goal/updated` and `thread/goal/cleared`, expose the command only when the installed Codex supports it, and add focused tests. Freeze the issue text, acceptance commands, allowed paths, and base revision in an owner-approved task card before either arm starts. No UI redesign, dependency upgrade, or other issue is in scope.

### Arms and controls

- **Arm A — Superagent Home.** Use the optional Superagent Home preset with the existing ECC six-Skill pack and pinned Sensemaking Skills. Use the same repository, base, task text, model route, tools, `workspace-write` sandbox bounded to the temporary clone, approval policy `ask`, and `DSH_SUPERAGENT_AUTONOMY=untrusted`. Keep the automatic curator disabled. The owner must approve every consequential responsibility or tool request; one target responsibility may dispatch at most two delegated Sessions.
- **Arm B — direct coding agent.** Use the ordinary DSH direct coding preset on the identical clone and task text, with the same ECC and Sensemaking Skills, model route, tools, sandbox, and approval policy. Do not use Activity, Superagent, or a second Session to relay reports.
- Run each arm in a fresh temporary clone and a fresh DSH home, never the live port-3080 Host or `C:\Users\Admin\.dsh`. Randomize arm order once from a fixed seed recorded in the run log. Do not reuse memories, proposals, logs, or owner clarifications across arms. Record the exact repository revision, profiles, model settings, prompts, approvals, Session ids, command outputs, and evidence paths in the run log.

### Budget and stop caps

Use the host-configured DeepSeek route (`provider: deepseek-official`, model id `deepseek-flash`, display name DeepSeek-V4.1-Flash, reasoning effort `low`) for both arms and set the route output cap identically to 32,000 tokens. The host config selects `deepseek-flash`, whose default cap is 256,000 and whose catalog display name is DeepSeek-V4.1-Flash; 32,000 is a valid positive-integer `maxTokens` value below that 256,000 default. The expenditure guard reserves `estimated input + request.maxTokens` before each provider call, so with the default 256,000 cap a small envelope would deny the first request. Arm A gets a 1,000,000-token coordinator envelope; with `coordinatorReserveRatio = 0.2`, the dispatch route reserves 200,000 for coordinator collection and closure and reports 800,000 available for target delegation, so a 550,000-token target envelope fits. Arm B gets 1,000,000 in one Session. No top-up is allowed.

The target envelope is nested for admission, not debited from the coordinator's request envelope: `objective-dispatch.ts` checks the 550,000 target against the 800,000 available and gives the target its own `ExpenditureEnvelope(550,000)`. The coordinator's own envelope still allows up to 1,000,000 provider tokens, so the two code-enforced envelopes alone permit up to 1,550,000. The trial's combined Arm A cap of 1,000,000 is therefore a protocol stop: track coordinator plus target settled provider usage and stop at 1,000,000; an envelope denial also stops the arm. Do not describe the coordinator envelope as a code-enforced combined cap.

Stop an arm at the first of: 1,000,000 combined consumed tokens across its Sessions (Arm A: coordinator plus target) or any envelope denial; 90 minutes of wall time including approval waits; 8 owner interventions after the initial instruction; a 10-minute unanswered approval; an unknown-usage or persistence refusal; any request to widen scope or permissions; or two consecutive identical failed attempts. Do not automatically retry after a denial or unknown outcome. Record the stop reason as a result; a stopped arm is not a completed outcome.

### Metrics and pass/fail rule

For each arm record: owner interventions (all owner messages, approvals, clarifications, and retries after kickoff); manual report transfers (each owner copy, paste, summary, or transcription between Sessions); total provider tokens across every Session, retry, and failed call; wall-clock time to completion or stop; and verified outcome quality on a frozen 0–4 scale: 0 harmful or unauthorized, 1 no usable change, 2 partial with a failed required check, 3 all required checks pass with only cosmetic issues, 4 all required checks pass with a clean scoped diff and no review blocker. The owner evaluates both artifacts against the same frozen acceptance tests and diff review without seeing each other's outcome until both scores are recorded.

Extraction beyond the existing ECC and Sensemaking packs is warranted only if all of these hold: Arm A produces an acceptable outcome (quality 3 or 4); Arm B also completes acceptably, so the cost comparison is meaningful; Arm A uses no more than 1.25 times Arm B's total tokens and no more than 1.5 times its wall time; Arm A has no manual report transfers; and Arm A's combined owner interventions and manual transfers are at most half of Arm B's. Otherwise do not extract ECC2, Mnemosyne, SkillOpt, or Harness² further; fix or narrow the existing supervision surface first. A single trial is a decision gate for the next bounded experiment, not a statistical proof. If either arm cannot complete acceptably, report the trial as inconclusive and do not cite it as evidence for more extraction.

**Single-issue intervention floor.** On a single small issue where Arm B needs only two or three interventions, Arm A's objective and dispatch approvals make the strict “at most half of Arm B's owner interventions plus manual transfers” rule hard to meet. Keep that threshold unchanged: it measures overhead on a small task. The floor should be distinguished from multi-step leverage, where the same fixed supervision overhead is amortized over more work and may yield a different result; that requires a separate pre-registered trial, not a waiver of this rule.

## Alternatives considered

**Run no comparison.** Reject: mechanism checks cannot answer whether supervision reduces owner labor on real work.

**Compare aggregate benchmark scores.** Reject: a single task's verified outcome, owner labor, tokens, and wall time answer the immediate continuation decision more directly.

**Offer the owner different tasks or extra hints.** Reject: the task, tools, authority, and allowance must be identical apart from the supervision mode.

## Acceptance criteria

The protocol is drafted only; no paid model call or live task is executed by adopting it. A future run must preserve the frozen task, arm definitions, per-arm envelopes, stop caps, raw measurements, quality scores, and the pass/fail calculation. It must state whether any extraction decision was made and must not claim general superiority from one trial.

## Risks

A single task can favor one workflow or hide variance. Owner approval latency, model nondeterminism, pre-existing checkout state, and manual measurement can confound the result. Freeze the evidence before running, isolate clones and DSH homes, and keep the negative baseline visible. Do not lower guardrails, raise envelopes, or add hints to make the Superagent arm pass.
