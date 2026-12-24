# Agent Note: Differentiate configuration authority from execution approval

Status: implemented

English | [中文](2026-12-04-differentiated-configuration-authority.zh.md)

## Problem

The shipped `danger-full-access` permission preset pins the session approval policy to `never`, and `never` resolves every `ctx.approval.request` to `rejected` before any answerer runs. `configure_activity_coordination` asked for approval before it wrote, so coordination configuration was impossible in exactly the preset where the owner had already granted unrestricted file access.

The failure was also misreported. The tool answered "the owner did not approve this configuration (rejected)" for an outcome no human produced, because the closed `ApprovalOutcome` union cannot say why an ask failed. Two different authorities had been conflated: permission to execute tools, and authorization to change the Superagent's own coordination configuration.

## Decision

Configuration authorization is separated from execution approval.

The model tool `configure_activity_coordination` now only prepares. It resolves the Activity, coordinator, project Workspaces, and their stored Sessions; digests the stable material facts; and returns the exact proposal plus the one command that applies it. It writes nothing and requests nothing.

The owner applies it with `/activity config apply <proposal>`. The command transport is owner-only: `commands/execute` is classified `owner-only`, the Host resolves the Agent from the Session an authenticated browser peer submitted, and every admitted run logs `command/run` with `source: { kind: 'user' }`. No model-facing tool invokes a command, so the path cannot self-authorize, and it never consults the approval policy.

Apply re-resolves the intent from live state, compares the stable projection with the reviewed proposal, and refuses on any difference before writing anything. Registered identities are deliberately outside the digest: an Activity or Workspace that the proposal itself would create gains an id when it is created, so a retry adopts that resource instead of reporting drift as an error. All writes still go through `homeActivities`, `workspaceRegistry`, and `homeActivityAssociations`, preserving the single-writer queue and the idempotent link contract.

`ApprovalService.effectivePolicy` is now public, which is what `docs/subsystems/approval.md` already told consumers to call. The tool pipeline uses it: under `never` a denied ask reports `approval policy "never" denied tool "…" without prompting the owner`, and the owner-attribution wording is reserved for a real answerer rejection. The `ApprovalOutcome` union and the `never` short-circuit are unchanged.

## Alternatives considered

**Remap `danger-full-access` to `ask`.** One config line makes the old tool work, but it adds an approval prompt to every tool that asks in the preset the owner selected for frictionless operation, and it keeps configuration coupled to an unrelated policy.

**Add a fourth "full access + confirm" preset.** This was the authorized interim option, and it is smaller. It still encodes "configuration needs a different preset", so the owner must switch presets to configure the Superagent, which is the friction the reconciliation was asked to remove.

**Persist a proposal fact and confirm through the coordination Remote.** This follows the responsibility-confirmation pattern most literally and would give a durable proposal id. It also needs a new append-only storage domain, an owner-gated Host Remote, and Client UI for one idempotent write whose effect is already fully described by the proposal itself.

**Keep the approval ask and fix only the message.** Accurate wording, but configuration would remain impossible under the preset the beneficiary actually uses.

## Consequences

Configuration now works under every preset, including `never`, and no execution denial is weakened: an `approval: never` session still rejects every tool ask that requires approval.

The direct objective route applies the same distinction to its own failure. `pursue_activity_objective` reports an approval-policy denial as a policy denial and names the supported alternatives, because dispatch genuinely needs an owner authorization that a `never` session cannot give. Configuration needs no such authorization; dispatch does.

The owner must copy the exact proposal line into the command. That copy is the authorization act, and the digest is what makes "reviewed equals applied" mechanically checkable rather than a promise.

A proposal is conversation state, not durable state. Re-preparing is cheap and always re-reads live state, and a stale proposal fails closed with the specific difference that changed.

`cordis_inspect_query listTools` no longer advertises "currently callable" tools. It is a registry view: a registration's eligibility predicate is evaluated per step, so a listed schema can still be withheld from a step's declarations and dispatch. The inspection surface was the only place that claimed otherwise.

Deferred and unchanged: rebinding a started Session to a different preset generation is still refused as `agent-preset/locked`; a Host that booted before a plugin was added still needs a restart to register it, which is a module-load boundary rather than a Session-binding defect; and applying a proposal still requires the owner to paste it rather than pressing a panel control.

## Verification

Unit coverage pins the split: preparation writes nothing and needs no approval service in the context; apply links the coordinator and project Sessions, is idempotent on retry, refuses a stale proposal after a project Workspace gains a Session, refuses a proposal prepared by another Session, and rejects malformed or oversized input before any write. The pre-existing loader end-to-end annotation test failed at the parent revision and still fails for the same unrelated reason.
