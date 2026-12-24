---
description: "Declarative workspace hooks that inject skills, capture docs, or run on recurring schedules from .agents/hooks.yml."
kind: "package-bundle"
---

# @deepseek-ai/dsh-hooks

English | [中文](README.zh.md)

## Summary

`dsh-hooks` installs a profile layer that reads declarative rules from `<workspace>/.agents/hooks.yml`. On matching lifecycle events or recurring schedules it can inject a loaded skill into the agent's model input or ask an installed continuous-docs service to draft a proposal. Rules can match turn text or tool outcomes and support per-turn, per-session, and cooldown limits. `/hooks list` shows loaded rules and `/hooks reload` re-reads the file. Automatic evaluation adds no model request of its own; injected skill content consumes model tokens.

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

### Install into a profile

Install the bundle into a profile, for example through the Plugins page or with `dsh plugin --profile <name> add @deepseek-ai/dsh-hooks`. The bundle inserts a `hooks` row, which mounts `ctx.hooks`, its lifecycle listeners, and `/hooks`. Removing the bundle removes those contributions.

### Write hook rules

Create `.agents/hooks.yml` in the workspace root. The file is read when a session first evaluates hooks in that workspace.

```yaml
version: 1
hooks:
  - id: inject-doc-skill
    on: agent/pre-step
    match:
      userMessagePattern: "\\bdsh[- ]doc\\b"
    oncePerSession: true
    action:
      type: inject-skill
      skill: dsh-doc
```

Each rule has a unique `id`, an `on` event, optional `match` fields, scheduling fields, and an `action`. `userMessagePattern` is a case-insensitive regular expression. On `tools/post-execute`, `tool`, `pathPrefix`, `succeeded`, and `minPriorFailuresInTurn` can select a tool call. `oncePerTurn` defaults to `true`, `oncePerSession` to `false`, `includeSubagents` to `false`, and `enabled` to `true`; `cooldownMs` sets an optional per-session minimum interval. `inject-skill` requires a skill name. `capture-docs` is available when a `continuousDocs` service is mounted and otherwise logs a warning; it forwards a configured `trigger` when supported (`manual`, `user-correction`, or `tool-recovery`) and defaults to `manual`.

### Schedule recurring hooks

Set `on: schedule` and provide a recurring timing object in the Schedule service vocabulary. The loader supports `every`, `daily`, `weekly`, and `cron` kinds; `after`, `at`, and `rrule` are rejected.

```yaml
- id: periodic-doc-check
  on: schedule
  schedule:
    kind: every
    every_seconds: 300
  action:
    type: inject-skill
    skill: dsh-doc
```

A schedule rule must omit `match`. When rules load, the plugin creates a Schedule task titled `Hook: <id>` for each enabled rule and targets one new-once session in the calling session's workspace when it belongs to one, otherwise in the workspace directory as an ungrouped session. The task delivers a prompt marked for that workspace and rule; `agent/pre-step` recognizes the delivery and calls the rule's action. The Schedule service must be mounted, or the plugin logs a warning and skips schedule rules. Loading a changed rule file or running `/hooks reload` replaces the hook-owned Schedule tasks, and plugin disposal removes them. Disabled schedule rules are not registered.

### Commands and configuration

`/hooks list` reports the loaded rule IDs, their enabled state, event, and action type. `/hooks reload` clears the cached rules for the current workspace and reads the file again. The plugin accepts `hooksFile` (default `.agents/hooks.yml`), `maxHooksPerTurn` (default `5`), and `enabled` (default `true`); the generated [configuration catalog](../../../docs/config-catalog.md) lists the authoritative fields and constraints.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The loader validates YAML into normalized rules and caches them by workspace. The matcher tests one rule against an event context; the in-memory tracker enforces turn, session, cooldown, and per-turn limits. `agent/pre-step` evaluates the messages claimed for the proposed step, `tools/post-execute` evaluates the normalized tool outcome without changing the downstream decision, and `agent/turn-stopping` evaluates the latest human message in the session log. A successful `inject-skill` action calls `ctx.skills.get()` with the agent scope and builds a user message carrying the skill body and a `hooks` source; a matching `agent/pre-step` rule appends that message to the downstream enter decision, while other events call `agent.inject()` for the next admitted step. Schedule rules register durable Schedule tasks for one reserved session per rule. When the Schedule service delivers the marked prompt, `agent/pre-step` evaluates the matching schedule rule.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Service, lifecycle listeners, skill injection, scheduled delivery, and `/hooks` command |
| [`src/loader.ts`](src/loader.ts) | YAML parsing, schedule timing validation, and workspace path confinement |
| [`src/matcher.ts`](src/matcher.ts) | Rule matching and execution deduplication |
| [`src/types.ts`](src/types.ts) | Rule, action, schedule, event context, and configuration types |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

Read these pages for the harness interfaces this package uses.

- [Architecture overview](../../../docs/architecture.md) — the plugin composition model.
- [Cordis primer](../../../docs/cordis-primer.md) — services, events, and commands.
- [Experimental packages](README.md) — the rest of this package group.

-----

<a id="model-experience"></a>
## Model Experience

### Hook skill injection

#### What the model sees

When an `inject-skill` rule matches during `agent/pre-step`, its user-role message is appended to that step's claimed messages, so the model sees it in the same request. A rule fired by `tools/post-execute` or `agent/turn-stopping` uses `agent.inject()` and appears on the next admitted step instead. The message has source kind `hooks`; its text names the activated rule and skill, gives the skill base directory when available, then contains the skill body returned by `ctx.skills.get()`.

#### Token effect

The plugin makes no model request for this action. The injected skill body is added to the current request for a pre-step match, or to the next model request otherwise. The `capture-docs` action delegates to `ctx.continuousDocs`, which may issue its own extraction request.

#### KV Cache effect

The skill message is appended after the existing conversation prefix, so earlier prefix tokens remain reusable. The appended content changes the request suffix and is not cached from earlier requests.

### Scheduled hook delivery

#### What the model sees

Each due schedule task delivers a marker prompt as a user-role message with source kind `schedule` in its new-once session. The marker names the workspace and rule; `agent/pre-step` uses it to dispatch the rule action. An `inject-skill` action then appends its usual hook skill message to that pre-step request.

#### Token effect

The scheduled marker prompt is a model-visible user turn and consumes input tokens. The plugin adds no separate model request for dispatch; `capture-docs` may issue its own extraction request from the scheduled session.

#### KV Cache effect

Repeated deliveries to the same new-once session can reuse that session's earlier prefix. The new marker prompt and any injected skill extend the request suffix.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

These constraints apply to the declarative hook implementation.

- **Cached rule files** — rules stay cached per workspace until `/hooks reload` or plugin reload; editing `.agents/hooks.yml` is not watched.
- **In-memory deduplication** — turn counts, session deduplication, cooldowns, and failure counts reset when the host restarts or the plugin reloads.
- **Post-step injection timing** — a skill injected by `tools/post-execute` or `agent/turn-stopping` waits for the next admitted step; it cannot modify the step that has already run.
- **Optional service integrations** — `capture-docs` needs a mounted `continuousDocs` service, and schedule rules need a mounted `schedule` service; missing services skip affected rules with a warning.
- **Heuristic tool matching** — `pathPrefix` is checked against path-like string arguments, not against the complete filesystem effect of a tool.
- **Supported schedule timing** — schedule rules accept only `every`, `daily`, `weekly`, and `cron` timing objects; one-shot and `rrule` timings are rejected.
- **Scheduled sessions and tasks** — each enabled schedule rule reserves a new-once session and appears in Schedule management as `Hook: <id>`; removing the rule deletes the task but leaves any created session in workspace history.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
