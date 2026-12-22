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

Use DeepSeek V4.1 Flash for both arms and set the route output cap identically to 32,000 tokens. The expenditure guard reserves `estimated input + request.maxTokens` before each provider call. With the model's default 256,000 token output cap, an envelope below `estimated input + 256,000` denies the first request; a realistic envelope must therefore use the configured output cap and include the input estimate for every expected call. Allocate 1,000,000 tokens per arm: Arm A gets 450,000 for the coordinator and 550,000 for the target responsibility; Arm B gets 1,000,000 in one Session. No top-up is allowed.

Stop an arm at the first of: 1,000,000 consumed tokens or any envelope denial; 90 minutes of wall time including approval waits; 8 owner interventions after the initial instruction; a 10-minute unanswered approval; an unknown-usage or persistence refusal; any request to widen scope or permissions; or two consecutive identical failed attempts. Do not automatically retry after a denial or unknown outcome. Record the stop reason as a result; a stopped arm is not a completed outcome.

### Metrics and pass/fail rule

For each arm record: owner interventions (all owner messages, approvals, clarifications, and retries after kickoff); manual report transfers (each owner copy, paste, summary, or transcription between Sessions); total provider tokens across every Session, retry, and failed call; wall-clock time to completion or stop; and verified outcome quality on a frozen 0–4 scale: 0 harmful or unauthorized, 1 no usable change, 2 partial with a failed required check, 3 all required checks pass with only cosmetic issues, 4 all required checks pass with a clean scoped diff and no review blocker. The owner evaluates both artifacts against the same frozen acceptance tests and diff review without seeing each other's outcome until both scores are recorded.

Extraction beyond the existing ECC and Sensemaking packs is warranted only if all of these hold: Arm A produces an acceptable outcome (quality 3 or 4); Arm B also completes acceptably, so the cost comparison is meaningful; Arm A uses no more than 1.25 times Arm B's total tokens and no more than 1.5 times its wall time; Arm A has no manual report transfers; and Arm A's combined owner interventions and manual transfers are at most half of Arm B's. Otherwise do not extract ECC2, Mnemosyne, SkillOpt, or Harness² further; fix or narrow the existing supervision surface first. A single trial is a decision gate for the next bounded experiment, not a statistical proof. If either arm cannot complete acceptably, report the trial as inconclusive and do not cite it as evidence for more extraction.

## Alternatives considered

**Run no comparison.** Reject: mechanism checks cannot answer whether supervision reduces owner labor on real work.

**Compare aggregate benchmark scores.** Reject: a single task's verified outcome, owner labor, tokens, and wall time answer the immediate continuation decision more directly.

**Offer the owner different tasks or extra hints.** Reject: the task, tools, authority, and allowance must be identical apart from the supervision mode.

## Acceptance criteria

The protocol is drafted only; no paid model call or live task is executed by adopting it. A future run must preserve the frozen task, arm definitions, per-arm envelopes, stop caps, raw measurements, quality scores, and the pass/fail calculation. It must state whether any extraction decision was made and must not claim general superiority from one trial.

## Risks

A single task can favor one workflow or hide variance. Owner approval latency, model nondeterminism, pre-existing checkout state, and manual measurement can confound the result. Freeze the evidence before running, isolate clones and DSH homes, and keep the negative baseline visible. Do not lower guardrails, raise envelopes, or add hints to make the Superagent arm pass.
