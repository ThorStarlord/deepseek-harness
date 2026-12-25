---
description: "Workspace-scoped memory with transparent .agents/memory.md storage, pre-step prefetch, and model tools."
kind: "package-bundle"
---

# @deepseek-ai/dsh-memory

English | [中文](README.zh.md)

## Summary

`dsh-memory` keeps concise, transparent workspace memories in `.agents/memory.md`. It automatically prefetches relevant entries at `agent/pre-step` for non-trivial prompts and registers `memory_remember`, `memory_recall`, and `memory_forget` plus `/memory` commands. Memory stays workspace-local and requires no database or external service.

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

Install this bundle into a profile, for example through the Plugins page or with `dsh plugin --profile <name> add @deepseek-ai/dsh-memory`. The bundle inserts a `memory` row that mounts `ctx.memory`, its lifecycle listener, the memory tools, and `/memory`. Removing the bundle removes those contributions.

Mounting the row requires the `commands` and `tools` services.

### What it does

`memory_remember` stores a concise fact in `.agents/memory.md` with an optional kebab-case id, tags, an update timestamp, and the calling session id. `memory_recall` searches entries by id, tag, and content tokens; `memory_forget` deletes one entry by id. The `/memory` command exposes `list`, `search <query>`, and `forget <id>`.

At `agent/pre-step`, non-trivial prompts are matched lexically against stored memories. Matching entries are appended to the same step's claimed messages as one user message with source kind `memory`; short acknowledgements, empty prompts, and `/commands` are skipped.

### Configuration

`memoryFile` defaults to `.agents/memory.md`, `prefetchEnabled` to `true`, `maxPrefetchItems` to 5, `maxPrefetchChars` to 2000, and `maxEntries` to 200. The generated [configuration catalog](../../../docs/config-catalog.md) lists accepted fields and constraints.

```yaml
- insert:
    - id: memory
      name: '@deepseek-ai/dsh-memory'
      config: {}
```

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The bundle patch inserts the `memory` row. The function plugin registers `MemoryService`, the `memory_remember`, `memory_recall`, and `memory_forget` tools, the `agent/pre-step` prefetch listener, and `/memory`. Entries are stored as readable Markdown sections with id, tags, update time, optional session id, and content.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Plugin entry, config schema, service, tools, pre-step listener, and `/memory` command |
| [`src/store.ts`](src/store.ts) | Markdown file storage, lexical search, prefetch formatting, and prompt gating |
| [`src/types.ts`](src/types.ts) | Entry, match, recall status, and configuration types |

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

### Automatic memory prefetch

#### What the model sees

On a non-trivial prompt with lexical matches, the next model request gains one extra user-role message with source kind `memory` and `count`/`ids` metadata. It begins `[Memory recall: N entry]` (or `entries`) and lists matched ids, tags when present, and content. Trivial prompts and slash commands receive no such message.

#### Token effect

At most `maxPrefetchItems` entries (default 5) are considered for one prefetch and the formatted block is bounded by `maxPrefetchChars` (default 2000). The message is part of the next request; memory recall makes no separate LLM request.

#### KV Cache effect

The injected message is appended to the claimed messages for that step, so it changes the request prefix relative to an unprefetched conversation. Different queries can prefetch different entries, so there is no cross-request cache guarantee.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Lexical recall only** — matching is deterministic token, id, and tag scoring; paraphrases with no shared token do not match and no semantic search is available.
- **Workspace-local storage** — entries live in one workspace's `.agents/memory.md` and are never shared across workspaces.
- **Prefetch gating** — automatic prefetch skips blank or acknowledgement prompts and any text starting with `/`; it also runs only for non-subagent sessions with a workspace cwd.
- **Awaited prefetch** — file reads and matching run inside `agent/pre-step`; a filesystem failure is logged and the step continues without memory context.
- **Last-write-wins file store** — concurrent remember or forget operations can overwrite each other; there is no lock or merge protocol.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
