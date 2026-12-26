---
description: "Scoped typecheck and lint gate for edited packages, with bounded self-healing feedback at turn stop."
kind: "package-bundle"
---

# @deepseek-ai/dsh-auto-verify

English | [中文](README.zh.md)

## Summary

`dsh-auto-verify` records successful code edits during a turn and runs scoped `tsc --noEmit` and `oxlint` checks when the turn is stopping. When a check fails while the retry budget allows, it injects the diagnostics back into the agent so the agent can repair its own changes. Markdown and other non-code edits schedule no checks.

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

Install this bundle into a profile, for example through the Plugins page or with `dsh plugin --profile <name> add @deepseek-ai/dsh-auto-verify`. The bundle inserts an `auto-verify` row that mounts `ctx.autoVerify`, its lifecycle listeners, and `/verify`. Removing the bundle removes those contributions.

Mounting the row requires the `commands` and `subprocess` services.

### What it does

Successful `write`, `edit`, and `apply_patch` calls record edited code files for the session. When a turn is stopping, the service resolves each file to its nearest workspace package containing `package.json` and `tsconfig.json`, runs scoped `tsc --noEmit` and/or `oxlint` for up to `maxPackagesPerTurn` packages, and injects failures back to the agent while the retry budget allows. Edited root `scripts/*.ts` files use a file-scoped `oxlint --type-aware --type-check` check instead of a package tsc project. Markdown and other non-code edits do not schedule checks.

Use `/verify status` to inspect settings and the pending edited-code count, and `/verify run` to check the pending files manually.

### Configuration

`enabled`, `runTypecheck`, and `runLint` default to `true`. `maxRetriesPerTurn` defaults to 2, `maxPackagesPerTurn` to 3, `timeoutMs` to 30000, and `maxOutputChars` to 4000. The generated [configuration catalog](../../../docs/config-catalog.md) lists accepted fields and constraints.

```yaml
- insert:
    - id: auto-verify
      name: '@deepseek-ai/dsh-auto-verify'
      config: {}
```

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The bundle patch inserts the `auto-verify` row. The function plugin registers `AutoVerifyService`, edit tracking on `tools/post-execute`, verification on `agent/turn-stopping`, and `/verify`.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Plugin entry, config schema, service, listeners, and `/verify` command |
| [`src/runner.ts`](src/runner.ts) | Scoped subprocess checks and feedback formatting |
| [`src/scope.ts`](src/scope.ts) | Edited-path extraction, package lookup, and retry tracking |
| [`src/types.ts`](src/types.ts) | Configuration and result types |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

Read these pages for the harness interfaces this package uses.

- [Architecture overview](../../../docs/architecture.md) — the plugin composition model.
- [Cordis primer](../../../docs/cordis-primer.md) — services, events, and commands.
- [Experimental packages](../README.md) — the rest of this package group.

-----

<a id="model-experience"></a>
## Model Experience

### Verification feedback injection

#### What the model sees

When a scoped check fails and retries remain, the agent receives a user-role message whose source kind is `auto-verify`. The message starts with `[Auto-verify gate — attempt N/M]`, lists each failed check's kind, package, command, and exit status, and includes truncated diagnostics.

#### Token effect

Feedback is injected at most `maxRetriesPerTurn` times per turn (default 2) and adds one text message to the next model request. Each failure's diagnostics are bounded by `maxOutputChars` (default 4000). The gate runs no separate LLM request.

#### KV Cache effect

Injected feedback becomes part of conversation history and changes the prefix of subsequent requests; there is no independent model request or cache guarantee.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Awaited checks** — verification runs on `agent/turn-stopping`; slow checks delay the turn boundary. Verification errors are logged as warnings and do not fail the turn.
- **Edited code only** — only successful `write`, `edit`, and `apply_patch` calls for recognized TypeScript/JavaScript extensions schedule checks. Markdown edits, shell-created changes, and unsupported edit tools are not tracked.
- **Whole-package checks** — each edited file schedules its owning package's configured `tsc --noEmit` and `oxlint` commands; the checks are not narrowed to the changed file. At most `maxPackagesPerTurn` packages are checked.
- **Advisory retry cap** — after `maxRetriesPerTurn` injected feedback messages in a turn, further failures are returned to the caller but no longer injected.
- **Package lookup** — a file is checked only when an ancestor package contains both `package.json` and `tsconfig.json`; skipped files leave no verification record.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
