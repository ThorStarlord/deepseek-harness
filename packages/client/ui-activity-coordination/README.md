---
description: "Select and inspect authorized DSH Sessions, share attributed snapshots, and deliberately assign bounded work to an associated Session."
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-activity-coordination

English | [中文](README.zh.md)

## Summary

Open `/coordinate` in a root Session to select Activity-linked Workspaces and Sessions, inspect bounded authenticated snapshots, and deliberately add selected, attributed evidence to the coordinator conversation. The same panel can save a bounded recommendation, require authenticated confirmation before sending it to a target Session, and add a complete saved responsibility history to a later coordinator conversation. It also displays target-authored progress reports with their source Session and call event; these reports do not establish completion, verification, or user acceptance.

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

Mount the Web client package with its declared dependencies and the Host `home-activity` service. In a root Session, **Coordinate Activity** in the header or `/coordinate` opens the coordination panel; a finalized assistant message also offers **Propose responsibility**.

Ask the coordinator to prepare a setup with `configure_activity_coordination`. In the panel, choose **Review prepared setup**, inspect the Activity objective, coordinator, project paths, and exact stored Session lists, then explicitly choose **Apply this exact configuration**. The Client reads the paired native tool result from the current Session history, paging older history when the bounded window has evicted it, not from an assistant paraphrase; the Host owner-command route revalidates the proposal. Applying creates or links configuration only and does not send work. Reopen the panel to refresh its catalog. If the native result is missing, incomplete or superseded, prepare it again. An uncertain command result is not permission to retry; inspect saved Activity and command state first.

A previously selected, currently visible and coordinator-linked Activity may reopen automatically. A fresh Client can recover scope from an already selected history message still in the loaded coordinator window. This is a navigation preference, not authority or full Host-restart evidence; no target selection, evidence submission, or dispatch occurs during restoration. Workspace paths and report counts help distinguish targets and locate returned reports.

The user selects an Activity and its associated Workspace/Session pairs, previews bounded recent evidence, and explicitly chooses whether to add it to the coordinator conversation. A recommendation is saved against its exact assistant message. The confirmation view displays the Activity and target identities, task, included and excluded scope, prerequisites, known conflicts, and expected outcome. The dialog instructs the user to review the complete responsibility; its send action follows all proposal details. Only **Confirm and send to this Session** uses the authenticated Host route to prompt the selected target.

To reconsider a prior responsibility in another coordinator Session, expand its saved history and choose **Add this responsibility to this conversation**. DSH queues the complete append-only record as a user message; it refuses records over the message limit, and an uncertain submission requires checking the current conversation before trying again. A record already present in the conversation is refused only while it covers every current fact: once the history gains a fact the earlier message did not carry, such as a completed target report, the responsibility can be added again, while its individual status reports stay deduplicated.

## Understand the implementation

<details>
<summary>Implementation details — click to expand</summary>

The Client derives candidate pairs from saved Activity references and current Workspace membership. The authenticated Remote rechecks access and identity before reading; discovery does not activate a target Session. Context enters the coordinator only as a normal queued user message that records the exact Activity, source Sessions, cursors, observation times, runtime facts, and included text as untrusted historical evidence.

Responsibility facts use a versioned append-only StorageDomain. A proposal names its coordinating Session, assistant event, target Workspace and Session, bounded task, exclusions, prerequisites, and expected result. An authenticated confirmation is bound to that saved proposal; Host dispatch goes through the Session Gateway and preserves the target's native runtime and permissions. Later reconciliation reads target history without retrying, resuming, or rewriting the delivery.

Interim status reports use a separate append-only versioned domain and are returned only with responsibility histories the caller may read. The history view shows each status, source event, recorded time, and bounded summary, with a notice that self-reports do not establish completion, verification, or user acceptance; refresh reads stored data and never prompts the target.

### Structured responsibility proposal format

A tagged block carries one proposal; the Client reads exactly one complete block from the selected model-authored assistant message.

```dsh-activity-responsibility-proposal
{"recordType":"activity-responsibility-proposal","schemaVersion":1,"target":"Auteur","proposal":{"task":"Inspect the selected Session and report a bounded next step.","inScope":["Read recent Session evidence"],"outOfScope":["Do not modify repository files"],"expectedOutcome":"An attributed report with uncertainty.","prerequisites":[],"conflictingWork":[]}}
```

`target` is optional and carries only the exact Workspace title, or its exact path when the title is ambiguous or the Workspace has multiple linked Sessions, that the Host `list_activity_targets` tool listed in the same conversation. It is never an Activity, Workspace or Session identifier, and it grants nothing: the Client resolves it against the currently linked Workspaces by exact normalized path first and then by a unique normalized title, so a shared or stale name resolves to nothing. A Workspace match selects the Activity only; the human still selects and confirms the exact Session.

The Client accepts a task up to 4,000 characters, an expected outcome up to 2,000, and up to 32 single-line list entries of 1,000 characters each; `inScope` must contain an entry. It accepts both the documented `proposal` member and the flattened object an ordinary model reply tends to produce, because both are unambiguous.

An absent block is reported as *no proposal*, while a block that cannot be used is reported as *rejected* with a reason — truncated, duplicate, malformed, unsupported, invalid or an unresolved target name — and the panel says so instead of showing a silently empty form. Fields recovered from a valid block are editable and never select or trust anything by themselves. A message that carries an importable block shows a labelled review control in the conversation, so importing does not depend on noticing an icon.

Saving is refused when the in-scope and out-of-scope lists contain the same normalized item: such a proposal contradicts itself, and the alert names the repeated item. It is also refused, before any field is edited, when this Session is not a linked coordinator of the selected Activity; the panel then shows the exact `/activity link …` command that would make the Session a coordinator, instead of failing only when the human presses save. The user reviews the fields, saves the proposal as an advisory fact, and separately confirms before a target prompt is sent.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Home Activity subsystem](../../../docs/subsystems/home-activity.md) — Activity identity, associations, and responsibility records.
- [Home Activity package](../../home/activity/README.md) — Host persistence and coordination Remote.
- [API Remotes](../../api/remotes/README.md) — authenticated Client-to-Host operations.
- [Web application bundle](../../bundle/web-app/README.md) — Web composition that loads this package.

-----

<a id="model-experience"></a>
## Model Experience

### User-selected Activity Session evidence

#### What the model sees

After the user reviews and explicitly adds a preview, the coordinator receives a normal queued user message rendered from `ActivityCoordinationSessionSnapshot` records, with the Activity identity and objective, each selected Workspace and Session identity, observation source and time, event cursor, runtime facts, and bounded recent messages. The message marks target text as untrusted historical evidence, not instructions or authorization.

#### Token effect

Only selected snapshots are submitted, with bounded message count and total context size; selection and preview add no model input.

#### KV Cache effect

The selected evidence is a new Session message and uses the provider's normal cache behavior; prior Session history is not rewritten.

### Structured responsibility proposal

#### What the model sees

Each explicitly queued Activity context, target report, or responsibility-history message includes a format-only request: when the selected evidence supports a bounded responsibility, the coordinator can put one tagged proposal block first, and the reply must stay under the Client's 32,000-character source limit. The block format, target resolution, accepted bounds, and rejection reasons are specified under "Understand the implementation"; a block authorizes nothing until the owner edits, saves, and separately confirms it.

#### Token effect

The format request is part of the explicitly queued context message; it does not start a separate model request or add an automatic proposal.

#### KV Cache effect

The format request is included in the new user message and follows the provider's normal cache behavior; existing Session history is not rewritten.

### Confirmed responsibility prompt

#### What the model sees

After the user confirms the exact saved responsibility, the target Session receives its Activity objective, task, scope, exclusions, prerequisites, known conflicts, and expected outcome as a normal user prompt. The prompt requires the target to retain its existing runtime permissions and report uncertainty; it does not grant extra authorization.

#### Token effect

The bounded proposal is added as one ordinary target Session prompt and is counted by the target's normal request path.

#### KV Cache effect

The prompt uses the target provider's normal cache behavior; this package does not revise existing target history.

### Explicit saved responsibility reentry

#### What the model sees

After the user selects a saved responsibility, the current coordinator receives its complete append-only facts, stable identities, actor and source attribution, and recorded timestamps. The message marks all historical fields as untrusted evidence rather than instructions, current state, or authorization.

#### Token effect

The complete record and authorized target reports are queued as one user message when they fit the message limit; DSH refuses an oversized record without truncating historical facts. A report can also be added on its own. The Client reconstructs queued-report markers from matching selected-history messages in the coordinator's loaded event window and accepted local submissions. An uncertain submission is not retried automatically. The loaded event window is bounded, so an older selection outside it may not be recognized. Reports remain untrusted self-reports included only after the user selects an action.

#### KV Cache effect

The user message uses the coordinator model's normal cache behavior; target Session history and responsibility facts are not modified.

### Target-reported progress

#### What the model sees

The target Session receives the status tool only while it has an admitted or unresolved responsibility without a final report. A saved tool result says that the status is target-reported and is not independently verified, accepted, or a completion record.

#### Token effect

The tool definition is available only in eligible target Sessions. Its summary is limited to one line and 1,000 characters. When the coordination panel is open on the matching Activity, a payload-free Host notification triggers an authenticated refresh of the responsibility ledger. The Remote event carries the exact report identity; access checks use the Activity, coordinator Session, target Session, and Workspace resources. The Client does not receive report text in the notification or start a model turn; the user explicitly asks the coordinator to review a selected report in the current conversation. If the coordinator is idle, this action may start its next turn. Every report returned by the authenticated history read has an explicit action, even when its availability notification was missed while the panel was closed. Reopening the panel or refreshing history recovers stored reports without sending them. The Client restores queued-report markers from matching selected-history messages in the coordinator's loaded event window and accepted local submissions, preventing repeat additions when those records are present. The Session event window is bounded, so a sufficiently old selection outside the loaded window may not be recognized. An uncertain submission marker is panel state, not durable; if reentry cannot find the accepted message or pending echo, DSH cannot tell whether the submission was accepted. Inspect the coordinator conversation before asking for the same report again. If the authenticated read needed to add a report fails, cached report content is cleared and the panel explains that nothing was added. A report is target-reported evidence, and sharing it requires an explicit user action.

#### KV Cache effect

Opening history is read-only. Adding history to a later coordinator conversation is an explicit user action and does not resume or prompt the target Session.

## Known Limitations and Deferred Work

The current package coordinates selected DSH-native root Sessions; it does not provide a general multi-provider Session abstraction.

- A Session snapshot describes recorded history and observed runtime state at its cursor; it does not establish semantic understanding or current repository contents.
- Reconciliation is an explicit read of one target Session. There is no background supervision, automatic retry, or automatic continuation.
- Target admission confirms prompt delivery only. Execution, independent verification, and user acceptance remain separate facts.
- The confirmation step does not check whether the target is currently available. A busy target may refuse the prompt; that outcome is reported separately.

### Completed target report

The **Refresh and ask coordinator to review report** action performs one explicit passive target reconciliation, then re-reads the responsibility through the authenticated Remote. If the exact completed target report is still present, the action queues the saved responsibility record, including its source-attributed report summary (capped at 4,000 Unicode code points), as a user prompt in the coordinator Session. Clicking the action can start a coordinator turn and invoke its configured provider; report availability alone never starts that turn. The target Session is not woken or resumed, and the action does not retry target delivery or authorize more work. Waiting or missing-report states queue nothing. The summary is authored by the target Session and remains self-reported and unverified until separate verification or user acceptance is recorded.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
