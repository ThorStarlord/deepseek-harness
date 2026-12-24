---
description: "Let a Session propose owner-approved skills in an isolated local DSH root, with usage curation and threat scanning."
kind: "package-reference"
---

# @deepseek-ai/dsh-tool-skill-authoring

English | [中文](README.zh.md)

## Summary

Provide owner-approved skill authoring and read-only usage curation for the Superagent Home preset. The package registers an isolated `agent-skills` provider, a `skill_manage` proposal tool, and a `skill_curation` ledger tool. Accepted skills live only under `$DSH_HOME/agent-skills`; every create, patch, file change, removal, or deprecation needs owner approval through the DSH approval seam. No background model call is made.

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

Mount the plugin in a `cordis.yml` or preset composition. It is not an installable bundle; the Superagent Home optional bundle is the only shipped preset that includes it.

### When to choose it

Choose it when a Session should propose reusable procedural skills after completing work, inspect recorded skill usage before curating, and keep agent-authored skills separate from project, owner, and bundled skill trees. Avoid it when an agent must modify owner-controlled or shipped skills in place, when autonomous background reviews are required, or when a static regex scan is expected to be a complete security boundary.

### Minimal configuration

```yaml
- id: tool-skill-authoring
  name: '@deepseek-ai/dsh-tool-skill-authoring'
```

| Field | Default | Meaning |
|---|---|---|
| `directory` | `$DSH_HOME/agent-skills` | Absolute managed skill root. The provider scans only this root. |
| `maxSkillChars` | `100000` | Maximum characters in one `SKILL.md`, accepted from `1` to `200000`. |
| `maxSupportingFileChars` | `1048576` | Maximum characters in one supporting file, accepted from `1` to `2000000`. |
| `maxPendingProposals` | `64` | Maximum unresolved proposals retained, accepted from `1` to `256`. |
| `watch` | `true` | Watch the managed root for direct filesystem changes. Set `false` for tests or immutable hosts. |

The generated [configuration catalog](../../../docs/config-catalog.md) is the exhaustive source for accepted fields.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The plugin registers its own `FileSystemSkillProvider` for `$DSH_HOME/agent-skills` under the provider name `agent-skills`. The provider uses rank `700`, so an agent-authored skill never shadows a project, owner, or bundled skill with the same name. Discovery scans one directory level for skill bundles and flat Markdown skills; deprecated and removed names are filtered from the winner list. The hidden `.superagent-state` directory inside the root stores the lifecycle ledger, pending and decided proposals, and archived skill trees.

`skill_manage` supports `create`, `patch`, `write_file`, `remove_file`, `remove`, and `deprecate`. Staging validates the name, frontmatter, relative path, size limits, and the pattern threat scan before writing a proposal record. The model tool then requests `allowed-once` owner approval; only that outcome applies the proposal. Acceptance rechecks the proposal digest and the target file or tree fingerprint, applies filesystem changes atomically under one writer lock, and rolls back on a mid-commit state-write failure. `remove` moves the skill tree into the archive instead of deleting it; `deprecate` hides the skill without deleting its files. The source Session and linked Activity ids are recorded for each accepted change.

The curation tool reads the same ledger and reports lifecycle status, recorded load counts, last use, and source Session/Activity ids. Usage is recorded from `skill` tool calls and user slash invocations that reach the skill catalog. The package adds no prompt section, no autonomous review, and no model traffic of its own.

The plugin also provides `superagentSkillProposals` for orchestration and owner commands. `propose` records the same pending proposal without opening the owner approval prompt, `snapshot` returns the managed-skill and proposal ledger, and `pending` and `proposal` read staged records and their decisions. `accept` and `reject` resolve one stored proposal by id and use the same digest, fingerprint, conflict, and rollback paths as `skill_manage`; they do not create a new proposal. The Superagent Home `/curator` owner commands call these methods; they are not registered as model tools.

The threat scanner recognizes prompt-injection markers, control characters, destructive deletion, disk-formatting and fork-bomb commands, remote download execution, credential reads, and common persistence commands. It is intentionally pattern-based and cannot prove that a skill is safe.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Generated tool catalog](../../../docs/tool-catalog.md#deepseek-aidsh-tool-skill-authoring) — the exact `skill_manage` and `skill_curation` schemas.
- [Superagent Home optional bundle](../superagent-home/README.md) — the composition that includes this package.
- [dsh-skill](../../skill/skill/README.md) — provider precedence, invocation policy, and catalog freshness.
- [dsh-skill-filesystem](../../skill/skill-filesystem/README.md) — the local provider this package wraps.
- [dsh-tool-skill](../../skill/tool-skill/README.md) — the model-facing skill loader and session catalog.

-----

<a id="model-experience"></a>
## Model Experience

### Skill management tool

#### What the model sees

The model sees the generated `skill_manage` schema. It requires `action`, `name`, and `rationale`; `evidence`, `file_path`, `content`, `file_content`, `old_text`, `new_text`, and `replace_all` are optional with conditional requirements by action. The tool description states the isolated root, the approval requirement, and the absence of background model calls.

#### Token effect

One schema is sent on each request while the tool is visible. The schema is fixed by the package and the preset that mounts it.

#### KV Cache effect

Prefix-stable while tool visibility and the schema are unchanged. Enabling or disabling the optional bundle changes the request prefix once.

### Curation tool

#### What the model sees

The model sees the generated `skill_curation` schema with no required arguments. A call returns plain text listing managed skills, their lifecycle status, recorded load counts, last use, source Session/Activity ids, accepted-change count, and any archive path.

#### Token effect

The schema is small and fixed. The result is data-dependent and remains in logged tool history until compaction.

#### KV Cache effect

Append-only result text follows the reusable request prefix and does not invalidate earlier cache entries.

### Tool results

#### What the model sees

An accepted call returns a sentence naming the proposal, action, skill, status, and target file or archive path, and states that the skill catalog was invalidated. An owner refusal returns the approval outcome and states that no managed skill files were changed. Approval transport failures and commit failures return structured errors.

#### Token effect

Results are data-dependent and remain in logged tool history until compaction.

#### KV Cache effect

Results follow the reusable request prefix; only the next skill catalog publication changes when an accepted skill becomes active.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Experimental and opt-in** — the package is mounted only by the Superagent Home optional bundle; the owner must enable that bundle and select its preset.
- **Pattern-only scan** — the threat scanner is a static regex guard, not a sandbox. It cannot establish that a skill or its supporting scripts are safe.
- **Owner-review lifecycle** — the model-facing tool flow remains approval-only; the Superagent Home bundle adds owner-initiated `/curator pending`, `accept <id>`, and `reject <id>` commands over the same stored proposals. There is no separate restore or edit command; deprecation hides a skill, and removal archives it without a restore operation.
- **Isolated flat layout** — skills live directly under the managed root, supporting files under `references/`, `templates/`, `scripts/`, or `assets/`, and categories are not supported.
- **No background curation** — usage is recorded locally and no review model runs outside the Session's normal token and expenditure controls.
- **Single-host writers** — the writer lock serializes writers on one host; it is not a multi-host consensus store.

-----

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Maintainer context — click to expand</summary>

The package is experimental and is mounted by the `superagent-home` optional bundle. The lifecycle and proposal state live in `src/store.ts`, the isolated provider wrapper in `src/provider.ts`, the threat scanner in `src/security.ts`, and the model-facing tools in `src/tool.ts`. The provider rank `700`, approval requirement, isolated root, and absence of background model traffic are stable safety behavior; the configurable bounds are deployment-owned.

</details>
