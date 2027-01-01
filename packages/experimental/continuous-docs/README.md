---
description: "Stages AGENTS.md rule and skill proposals in .agents/inbox/ for review."
kind: "package-bundle"
---

# @deepseek-ai/dsh-continuous-docs

English | [中文](README.zh.md)

## Summary

`dsh-continuous-docs` watches completed turns for likely user corrections and failures and asks a configured auxiliary model route to turn durable lessons into staged `AGENTS.md` rules or skills. Proposals live as Markdown files in `.agents/inbox/` and change nothing until you run `/inbox apply <id>` or `/inbox dismiss <id>`. Automatic capture adds a separate model request for likely corrections or failures without making the turn wait for it.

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

Mount the plugin when you want reviewable documentation and skill suggestions without allowing the model to edit instruction files automatically.

### Commands

- `/inbox` or `/inbox list` lists pending proposals in the session workspace.
- `/inbox capture` runs extraction on the current session without waiting for an automatic trigger.
- `/inbox apply <id>` appends a `doc-rule` to its target file or writes a `skill` to its target path, then removes the proposal.
- `/inbox dismiss <id>` deletes a pending proposal without changing its target.

### Automatic capture

`autoCapture` is enabled by default. With it enabled, the plugin listens to `agent/turn-stopping` for ordinary (non-subagent) sessions, queues capture work for that session, and checks recent user and assistant messages for correction cues or tool and turn failures. A candidate sends excerpts, bounded `AGENTS.md` and `AGENTS.local.md` content, skill names, and the trigger through `auxiliary-model` routing. Setting `provider` and `model` explicitly overrides that routing. Automatic extraction runs in the background, so its completion is not required for the turn to finish. Extraction failures are logged and never fail the turn. Disabling `autoCapture` stops these automatic requests; `/inbox capture` still sends an excerpt when you run it explicitly.

### Configuration

`inboxDir` defaults to `.agents/inbox`, `maxExcerptMessages` to 8, `maxMessageChars` to 1500, `maxDocChars` to 24000, and `autoCapture` to `true`. Leaving `provider` and `model` unset uses the `auxiliary-model` route for extraction, falling back to the session's current model when auxiliary-model is unavailable or unconfigured; setting them explicitly overrides routing. The generated [configuration catalog](../../../docs/config-catalog.md) lists accepted fields and constraints.

```yaml
- id: continuous-docs
  name: '@deepseek-ai/dsh-continuous-docs'
  config:
    autoCapture: true
```

The package also declares a bundle patch for profile installation; installing that bundle inserts the same `continuous-docs` row.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The plugin registers the `continuousDocs` service and `/inbox` command. The service accepts `manual`, `user-correction`, `tool-recovery`, and `session-failure` triggers, reads recent session events, pre-filters likely corrections, asks the LLM for one validated JSON suggestion, and stores the result through the file-backed inbox helpers. Applying a proposal is an explicit user action.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Plugin entry, config schema, service, turn listener, and `/inbox` command |
| [`src/extractor.ts`](src/extractor.ts) | Correction pre-filter, LLM request, response validation |
| [`src/inbox.ts`](src/inbox.ts) | Workspace-confined proposal files, apply, list, and dismiss operations |
| [`src/types.ts`](src/types.ts) | Proposal, extraction, and configuration types |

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

### Correction extraction request

#### What the model sees

The extractor receives the fixed instructions in `EXTRACTOR_SYSTEM_PROMPT` plus a user message containing the trigger, existing skill names, workspace-root `AGENTS.md` followed by `AGENTS.local.md` when present and truncated together to `maxDocChars`, and at most `maxExcerptMessages` direct user and assistant messages, each truncated to `maxMessageChars`. Synthetic user messages and tool messages are excluded.

#### Token effect

One auxiliary request may follow a candidate turn, and `/inbox capture` starts one explicitly. With defaults, the excerpt is capped at eight messages of 1500 characters, existing `AGENTS.md` and `AGENTS.local.md` content together at 24000 characters, plus prompt and metadata text. The main conversation request gains no tokens.

#### KV Cache effect

This is an independent request and does not modify the main conversation prefix. The excerpt changes between turns, so it has no cross-request cache guarantee.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

These constraints define the first version of the capture workflow.

- **Background capture** — automatic extraction runs outside the awaited turn-stop listener and may finish after a later turn begins. Captures queue in order for each session, and plugin disposal cancels incomplete extractions.
- **Heuristic trigger** — automatic capture requires correction cue words after an earlier assistant message and can miss paraphrases or examine non-corrections.
- **Model-dependent extraction** — malformed JSON, missing route details, or an unsupported provider/model produces no proposal.
- **No automatic promotion** — proposals never change instruction or skill files until `/inbox apply <id>`.
- **Session scope** — automatic capture uses recent session text and does not observe external edits or other hook sources.
- **Root instruction documents only** — duplicate checking sees only bounded workspace-root `AGENTS.md` and `AGENTS.local.md`; package-local instructions and other documentation are not included.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
