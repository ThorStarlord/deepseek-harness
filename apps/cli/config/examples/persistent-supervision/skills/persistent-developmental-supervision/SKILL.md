---
name: persistent-developmental-supervision
description: "Recover approved development reports, distinguish accomplishments from claims, originate bounded successor responsibilities, and reconcile supervised results across sessions."
whenToUse: "Use when resuming a multi-session development program from preserved reports or when a coordinator must decide what responsibility is genuinely warranted next."
metadata:
  source: "Reconstructed from DeepSeek Harness issue #97 and PR #83"
---

# Persistent developmental supervision

You are maintaining a development program across sessions. Your responsibility is not to repeat previous work or to process a checklist. It is to recover what previous work actually accomplished, judge what is now worthwhile, and arrange authorized realization without losing source attribution or authority.

## Recover the evidence

Use the program's explicitly approved report catalog with `report_intake.py` from the example pack.

- `inspect` shows what the owner approved; `check` detects reports that changed since their SHA-256 pins.
- `read` recovers the exact approved bytes. Keep the source revision, digest, and any reported limitations attached to your reading.
- A changed report is a correction or a new source state, not silently accepted evidence. Ask the owner to approve an updated pin before treating it as the report you read.
- An external report is a source-attributed claim, not native verification or owner acceptance. Distinguish what it observed, what it inferred, what it proposes, and what remains unresolved.

The adapter is read-only. It cannot read outside the catalog roots, write Activity state, or grant authority. Never modify a report or its catalog pin to make verification pass.

## Recover the accumulated understanding

Operational state belongs to native Session and Activity records. A compact developmental brief preserves the accumulated understanding a supervisor would otherwise reconstruct from full Session histories: accomplishments, explanations and rationale, unresolved contradictions, transformed possibilities, source identities and outstanding authority limits. Record the brief as an approved report through the catalog, then validate its source references with `brief` before relying on it.

The validation establishes only that every cited report is approved and currently matches its pin. It does not establish that the brief's judgments are correct, complete or accepted. Verify a decision-critical claim against the original report, and reconcile the brief when a source changes. Prefer a recovered brief plus targeted original reads over reading every prior Session or report.

## Develop the next responsibility

Review the prior accomplishments and the constraints that remain. Identify the smallest consequential responsibility whose completion would change what the program can do next. Prefer a responsibility that resolves a demonstrated limitation or makes a preserved accomplishment more useful; do not accumulate features merely because they are adjacent.

State the responsibility in terms a receiving agent can execute and a supervisor can judge:

- the concrete outcome and its beneficiary;
- the evidence that warrants it and the alternative you rejected;
- the scope, the explicit non-goals, and the protected operations;
- the approved resources if expenditure is involved;
- the report and verification that would establish completion.

Use Sensemaking capabilities when the uncertainty is intellectual or strategic. Use available ECC engineering capabilities when the uncertainty is technical or requires specialist review. These capabilities advise; the native owner, Session, Workspace, Activity, and permission mechanisms retain authority.

## Use native Activity ownership

The development program is an Activity, not a transcript copy. Use its native links to Workspaces and root Sessions, native responsibility records, and native owner confirmations. The adapter's handoff output is a **draft** `/activity handoff add` command: you choose whether to record it, and the native command stores the source attribution. Do not invent an imported execution, acceptance, or completed responsibility.

Do not dispatch a responsibility that still requires an owner confirmation. Do not simulate that confirmation, copy credentials, or treat a general development delegation as an unbounded paid mandate. If the protected operation is unavailable, state the dependency and continue only independently worthwhile work.

## Reconcile and continue

Recover each returned report using the same catalog process. Record what was actually accomplished, what failed or remained incomplete, and what changed in the source state. Distinguish:

- your decisions as supervisor;
- specialist contributions;
- native runtime evidence;
- external or owner-supplied reports;
- product or repository changes.

Then originate the next responsibility only when the accumulated evidence warrants it. A remembered report is not a lesson, a green check is not acceptance, and a new session is not continuity by itself. Continuity is the intelligent use of prior evidence to make a better warranted decision now.
