---
description: "Declarative workspace hooks that inject a skill or trigger continuous-docs capture from .agents/hooks.yml."
kind: "package-bundle"
---

# @deepseek-ai/dsh-hooks

English | [中文](README.zh.md)

## Summary

`dsh-hooks` installs a profile layer that reads declarative rules from `<workspace>/.agents/hooks.yml`. On matching lifecycle events it can inject a loaded skill into the agent's next step or ask an installed continuous-docs service to draft a proposal. Rules can match turn text or tool outcomes and support per-turn, per-session, and cooldown limits. `/hooks list` shows loaded rules and `/hooks reload` re-reads the file. Automatic evaluation adds no model request of its own; injected skill content consumes model tokens.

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

Each rule has a unique `id`, an `on` event, optional `match` fields, scheduling fields, and an `action`. `userMessagePattern` is a case-insensitive regular expression. On `tools/post-execute`, `tool`, `pathPrefix`, `succeeded`, and `minPriorFailuresInTurn` can select a tool call. `oncePerTurn` defaults to `true`, `oncePerSession` to `false`, `includeSubagents` to `false`, and `enabled` to `true`; `cooldownMs` sets an optional per-session minimum interval. `inject-skill` requires a skill name. `capture-docs` is available when a `continuousDocs` service is mounted and otherwise logs a warning.

### Commands and configuration

`/hooks list` reports the loaded rule IDs, their enabled state, event, and action type. `/hooks reload` clears the cached rules for the current workspace and reads the file again. The plugin accepts `hooksFile` (default `.agents/hooks.yml`), `maxHooksPerTurn` (default `5`), and `enabled` (default `true`); the generated [configuration catalog](../../../docs/config-catalog.md) lists the authoritative fields and constraints.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The loader validates YAML into normalized rules and caches them by workspace. The matcher tests one rule against an event context; the in-memory tracker enforces turn, session, cooldown, and per-turn limits. `agent/pre-step` evaluates the messages claimed for the proposed step, `tools/post-execute` evaluates the normalized tool outcome without changing the downstream decision, and `agent/turn-stopping` evaluates the latest human message in the session log. A successful `inject-skill` action calls `ctx.skills.get()` with the agent scope and calls `agent.inject()` with a new user message carrying the skill body and a `hooks` source.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Service, lifecycle listeners, skill injection, and `/hooks` command |
| [`src/loader.ts`](src/loader.ts) | YAML parsing, validation, and workspace path confinement |
| [`src/matcher.ts`](src/matcher.ts) | Rule matching and execution deduplication |
| [`src/types.ts`](src/types.ts) | Rule, action, event context, and configuration types |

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

When an `inject-skill` rule fires, the next admitted step includes a user-role message with source kind `hooks`. Its text names the activated rule and skill, gives the skill base directory when available, then contains the skill body returned by `ctx.skills.get()`. The effect appears on the next step rather than changing the request already prepared.

#### Token effect

The plugin makes no model request for this action. The injected skill body is added to the next model request. The `capture-docs` action delegates to `ctx.continuousDocs`, which may issue its own extraction request.

#### KV Cache effect

The skill message is appended after the existing conversation prefix, so earlier prefix tokens remain reusable. The appended content changes the request suffix and is not cached from earlier requests.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

These constraints apply to the first declarative hook implementation.

- **Cached rule files** — rules stay cached per workspace until `/hooks reload` or plugin reload; editing `.agents/hooks.yml` is not watched.
- **In-memory deduplication** — turn counts, session deduplication, cooldowns, and failure counts reset when the host restarts or the plugin reloads.
- **Next-step injection** — `inject-skill` waits for the next admitted step; it cannot modify the already prepared step in which the hook fired.
- **Optional capture integration** — `capture-docs` needs a mounted `continuousDocs` service and otherwise skips with a warning.
- **Heuristic tool matching** — `pathPrefix` is checked against path-like string arguments, not against the complete filesystem effect of a tool.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
