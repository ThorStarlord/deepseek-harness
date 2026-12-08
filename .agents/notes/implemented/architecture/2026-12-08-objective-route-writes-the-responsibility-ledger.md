# Agent Note: Make the objective route write the responsibility ledger

Status: implemented

English | [中文](2026-12-08-objective-route-writes-the-responsibility-ledger.zh.md)

## Problem

Objective-level dispatch answered the owner's convenience need and left no accountable record. `pursue_activity_objective` linked Activity associations, prompted each target, and returned an admission receipt that lived only in the coordinator's Session log. The append-only responsibility ledger — the history the coordination panel renders — recorded nothing, so the Responsibility Manager could not show what Superagent had organized, a process stop left only conversation text, and two pathways claimed different trust properties for the same work.

A new conversation also had no supported way to resolve a repository root. The model guessed absolute paths or read Harness storage to identify Sessions, both of which are owner burden rather than product capability.

## Decision

The objective route writes the ledger instead of paralleling it.

`pursue_activity_objective` takes one explicit responsibility per project — the absolute root, that target's own task, expected outcome and scope — rather than one shared task for every target. After the single approval it records, per target, a `proposed` fact sourced from the coordinator Session, a `confirmed` fact with the owner principal, a `dispatch-attempted` fact before the prompt, and a `dispatch-settled` fact carrying the admission outcome. A busy target is refused before any responsibility is recorded.

`collect_activity_objective_results` records the observed target state and the attributed report as durable facts, and skips a report already recorded for the same admitted request. Its attribution rule is unchanged: one admitted request, one completed turn, and no second human-origin input inside that turn.

`list_coordination_workspaces` gives any live root Session the registered Workspace titles, absolute roots and root-Session counts. It names no Session, reads no Session content, and cannot start, resume or message one.

`list_activity_responsibilities` gives a coordinating Session the responsibilities that Session itself recorded for one Activity, with a state derived only from recorded facts — proposed, authorized but unsent, admission refused, dispatch uncertain, admitted awaiting report, or reported — and the action that state warrants. It returns no Session content and no report body, and it counts other coordinators' entries without quoting them.

One approval authorizes exactly one prompt per target inside one objective. It is not authority over later responsibilities: a follow-up objective, or a further responsibility, needs its own approval, and no fact in this route renews one. The delivered prompt is also read-only in intent, so a responsibility that must change repository state stays on the authenticated route, where the owner confirms that exact proposal and the target works under its own permission preset.

The objective route still consults neither the responsibility confirmation Remote nor a Client-read principal. Its owner authorization is the one-shot approval, or the owner-selected trusted deployment mode when that mode is on.

## What the receipt still owns

The admission receipt remains the coordinator's evidence that a specific request id was accepted by a specific target Session. `collect` searches the most recent eight receipts this coordinator produced and accepts at most four ids per call, resolving a repeated target to its newest receipt whose responsibility has no recorded report, so repeated collection recovers both an earlier and a later objective against the same target. A Session no recent receipt names stays uncollectable, which is what keeps this from being a general Session read capability, and older admitted work beyond that window is a recorded limit rather than a silent absence.

The ledger answers a different question: what was authorized, attempted and established, durably, for each responsibility. One record is not a substitute for the other.

## Alternatives considered

**A second durable store for objective receipts.** It would duplicate the responsibility history, the panel would not see it, and two append-only stores would eventually need their own reconciliation.

**Require the owner to confirm each responsibility in the panel.** That is the existing authenticated route and it keeps a Client-read authorization. It restores the per-responsibility administration the product exists to remove, and the owner already reviews the same responsibilities inside one approval.

**Treat existing Activity links as the dispatch authorization envelope.** Activity links describe intent and grant nothing today. Reinterpreting them as consent to dispatch would silently change governing authorization semantics rather than make the existing one usable.

**Expose Session ids in the Workspace inventory.** The receipt already names the exact admitted targets, and an inventory that enumerates root Sessions invites reading them.

## Consequences

The panel now shows objective-dispatched work with per-responsibility history, so the conversation and the Responsibility Manager describe the same facts rather than two accounts of them.

A process stop between a recorded attempt and its settlement leaves a durable `dispatch-attempted` fact with no settlement. The coordinator can now see that state through the recovery view and is told not to repeat the dispatch, but it still cannot settle the attempt itself; that reconciliation is the owner's action in the panel. The receipt is still absent until the tool returns, so `collect` still refuses work whose admission was never confirmed.

`confirmed` records the owner principal in both authorization modes, and the fact schema does not distinguish a one-shot approval from the deployment-level trusted mode. That distinction lives in the tool's authorization label and in the conversation transcript, not in the fact.

Each objective now needs a complete proposal per target, so a model that supplies thin scope is refused before anything is recorded. The review bounds are tighter than the durable schema so that one approval stays reviewable.

Verification and acceptance remain separate owner actions; this change adds no writer for them.
