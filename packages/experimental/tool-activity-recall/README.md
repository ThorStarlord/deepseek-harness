---
description: "Search prior Sessions across the exact Workspace roots explicitly linked to one saved Activity."
kind: "package-reference"
---

# @deepseek-ai/dsh-tool-activity-recall

English | [中文](README.zh.md)

## Summary

Give the model one explicit Activity-scoped recall tool. The tool accepts a saved Activity id and requires the calling Session to be linked to that Activity; every linked Workspace must resolve to an exact `cwd` root. By default every whitespace-separated query term must occur in one matching event; `exact_phrase` requires the terms as one adjacent phrase. It never falls back to the caller's own workspace or silently widens an ordinary session search. Results are bounded, current-caller-excluded prior Sessions in those roots.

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

Mount the plugin in a `cordis.yml` or preset composition. It is not an installable bundle; the Superagent Home optional bundle mounts it beside the general session-query tools.

### When to choose it

Choose it when the Activity record is the authority for the recall scope and the caller is one of its linked Sessions. Avoid it for ordinary same-workspace search or when an Activity association is missing; use the separate session-query tools for that work. The tool refuses rather than guessing a root.

### Minimal configuration

```yaml
- id: activity-recall
  name: '@deepseek-ai/dsh-tool-activity-recall'
  config:
    maxResults: 20
```

| Field | Default | Meaning |
|---|---|---|
| `maxResults` | `20` | Maximum matching Sessions returned by one call, accepted from `1` to `100`. |

The generated [configuration catalog](../../../docs/config-catalog.md) is the exhaustive source for accepted fields.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The caller identity comes from the tool execution's Agent Session. The plugin reads `homeActivityAssociations` and `workspaceRegistry` optionally through `ctx.get`; a missing service, unknown Activity, unlinked caller, empty Workspace list, or unresolved Workspace refuses the whole call before any search. Resolved roots are de-duplicated and passed as exact `cwd` filters to the session-query service. The caller's Session is removed from the returned hits even when it matches the query.

The registration uses `defineTool`, so the runtime validates the required string arguments. Empty values are rejected by the tool body. The tool passes the session-query `terms` mode by default and `phrase` mode only when `exact_phrase` is true. The result is one text report with the roots and at most `maxResults` Session summaries.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Generated tool catalog](../../../docs/tool-catalog.md#deepseek-aidsh-tool-activity-recall) — the exact model-facing schema.
- [Superagent Home optional bundle](../superagent-home/README.md) — the composition that mounts this tool with the local full-text index.
- [dsh-session-query](../../session-query/session-query/README.md) — the search service and cursor model.
- [dsh-session-query-sqlite](../../session-query/session-query-sqlite/README.md) — the full-text backend used by the preset.

-----

<a id="model-experience"></a>
## Model Experience

### Tool schema

#### What the model sees

The model sees the generated [`activity_session_search` schema](../../../docs/tool-catalog.md#deepseek-aidsh-tool-activity-recall). It has required `activity_id` and `query` strings and an optional `exact_phrase` boolean; there is no target-root, extra-Session, or fallback parameter. The tool description names the caller-link requirement, the every-term default, and the direct path for ordinary same-workspace recall.

#### Token effect

One fixed schema is sent on each request while the tool is visible.

#### KV Cache effect

Prefix-stable while tool visibility and the schema are unchanged.

### Tool results

#### What the model sees

Each successful call emits one plain-text block starting with `Activity-scoped session recall`, the Activity id, and every authorized Workspace root. Matching Sessions follow with their id, exact `cwd`, and a whitespace-collapsed best-match snippet capped at 500 characters. A result-limit sentence appears when the service returns a continuation cursor; no cursor is exposed. The caller's own Session is omitted.

#### Token effect

Results are data-dependent and remain in logged tool history until compaction; `maxResults` bounds the hit list but not the per-snippet cap beyond 500 characters.

#### KV Cache effect

Append-only result text follows the reusable request prefix and does not invalidate earlier cache entries.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Explicit scope only** — an unlinked caller, unknown Activity, absent service, or unresolved linked Workspace refuses the call; there is no caller-workspace fallback.
- **Exact path identity** — Workspace authority uses exact `cwd` strings; symlink-equivalent roots do not share scope.
- **Bounded search only** — the tool returns matching Sessions, not event reads or lineage traces, and exposes no cursor; refine the query to continue. Default terms must occur in one matching event; use `exact_phrase` for adjacent matching.
- **Experimental composition** — the tool ships in an optional experimental bundle and is not part of the default Web preset roster.

-----

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Maintainer context — click to expand</summary>

The plugin has no prompt section of its own. Authority is derived from the immutable calling Agent Session and the saved Activity association; the tool never takes a caller identity or root list from model arguments.

</details>
