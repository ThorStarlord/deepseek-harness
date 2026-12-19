---
description: "Offer the optional Superagent Home preset with developmental memory, owner-approved memory and skill proposals, and Activity-scoped session recall."
kind: "package-bundle"
---

# @deepseek-ai/dsh-superagent-home

English | [中文](README.zh.md)

## Summary

Offer one optional Superagent Home preset for explicit developmental supervision. The preset starts from the shipped standard roster, adds a frozen memory brief, an owner-approved memory proposal tool, and owner-approved skill authoring and curation tools, and adds an isolated Activity-scoped recall group beside the general session-query tools. The bundle ships switched off; the owner adds it and then selects the preset. Its memory, skill, recall scope, and owner-approval boundaries remain visible in the packaged preset.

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

In **Plugins → Add plugin**, enter `@deepseek-ai/dsh-superagent-home`, choose **Install**, then **Enable now**. DSH uses the shipped copy without downloading another one. Alternatively, add the name to `dsh.profile.bundles` in the target [profile](../../boot/app-boot/README.md#profiles)'s `package.json`. The enabled bundle adds the `Superagent Home` preset to the preset roster; select that preset for a Session that should use it.

The preset includes the standard tools and prompts plus the memory section, the owner-approved memory proposal tool, the owner-approved skill authoring tools, and Activity-scoped recall. The memory files live in `$DSH_HOME/memories`; seed them or use the proposal tool before starting the Session that should use them. Agent-authored skills live under `$DSH_HOME/agent-skills`; every create, patch, removal, or deprecation requires owner approval. The recall index opens at `$DSH_HOME/storages/session-query-superagent.sqlite` on first search.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation details — click to expand</summary>

[`presets/superagent-home.patch.yml`](presets/superagent-home.patch.yml) is generated from the shipped `standard` preset by [`scripts/render-preset.mjs`](scripts/render-preset.mjs). It inserts one agent-preset row with the complete standard roster, the memory plugin configured with `proposals: true`, the owner-approved skill authoring plugin, and an isolated `superagent-recall` group containing the local session-query provider, the general session-query tool package, and the Activity-scoped recall tool. Later profile patches can override its rows by id.

The recall group isolates its own `sessionQuery` service and keeps the local full-text index separate from the host's metadata service. The preset is not added to any shipped profile template, so the bundle stays switched off until the owner enables it.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [dsh-superagent-memory](../superagent-memory/README.md) — the frozen, non-authoritative memory brief and owner-approved proposal tool.
- [dsh-tool-skill-authoring](../tool-skill-authoring/README.md) — the owner-approved, isolated agent-managed skill authoring and curation tools.
- [dsh-tool-activity-recall](../tool-activity-recall/README.md) — the explicit Activity-scoped recall tool.
- [dsh-tool-session-query](../tool-session-query/README.md) — the general same-workspace session-query tools in the preset.
- [dsh-session-query-sqlite](../../session-query/session-query-sqlite/README.md) — the lazy full-text backend.
- [Home Activity subsystem](../../../docs/subsystems/home-activity.md) — the Activity and association vocabulary.

-----

<a id="model-experience"></a>
## Model Experience

Indirectly, through the [memory](../superagent-memory/README.md), [skill authoring](../tool-skill-authoring/README.md), and [recall](../tool-activity-recall/README.md) capabilities, which own the memory prompt section, the proposal tool schemas and results, and the recall tool schema and results.

#### KV Cache effect

The layer adds no request content directly; the capability implementations own cache effects from the prompt section, tool schema, and results. Enabling or disabling the bundle changes the preset roster and tool list of live Sessions, which invalidates their cached request prefix once.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Experimental and opt-in** — the bundle is switched off by default and does not change the shipped profile templates; the owner must enable it and select the preset.
- **Generated roster drift** — the preset is a generated copy of the shipped standard roster; rerun `scripts/render-preset.mjs` when that roster changes.
- **Frozen memory and exact scope** — accepted memory refreshes only for a new Session, proposals require owner approval through the approval seam, and recall accepts only exact `cwd` roots of the linked Activity Workspaces.
- **Owner-approved skill authoring** — agent-authored skills live only under `$DSH_HOME/agent-skills`; every create, patch, file change, removal, or deprecation requires owner approval, and the provider never shadows owner, project, or bundled skills.
- **Local index only** — recall uses the preset's local SQLite index, not the host's metadata session-query service.

-----

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Maintainer context — click to expand</summary>

The package is experimental and delegates all model-visible behavior to its three capability packages. The preset file is generated; edit the generator or the standard source, not the generated roster.

</details>
