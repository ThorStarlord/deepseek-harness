# Superagent developmental memory and Home preset — verification record

Date: 2026-12-18.

## Scope

This record covers the opt-in example pack only. It does not claim a shipped
Superagent/Home preset, a standard-preset change, or a source package change.
It records the hardened memory plugin, the explicit `superagent-home` preset,
and the Activity-scoped recall tool.

## Plugin checks

```text
node --check apps/cli/config/examples/superagent-memory/memory-files.mjs
node --check apps/cli/config/examples/superagent-memory/activity-recall.mjs
node --test apps/cli/config/examples/superagent-memory/tests/memory-files.test.mjs apps/cli/config/examples/superagent-memory/tests/activity-recall.test.mjs
```

The Node suite passed 13 tests. The eight memory tests cover bounded
non-authoritative rendering of both files, threat-entry omission with a visible
notice and a warning log, total size capping, reserved quotas for both files,
Session-lifetime freezing across Agent recreation, a new snapshot when an Agent
points at another Session, and an absent directory returning no section. The
five Activity tests cover exact cwd roots from every linked Workspace, required
explicit `activity_id`, rejection of an unlinked caller, rejection of the whole
scope when any linked Workspace does not resolve, and failure when the Activity
services are unavailable.

## Composition checks

Both overlays were composed over the Web profile with `--dump-config` and
exited 0.

```text
node --import tsx/esm apps/cli/src/bin.ts --profile web --patch apps/cli/config/examples/superagent-memory/superagent-memory.patch.yml --dump-config
node --import tsx/esm apps/cli/src/bin.ts --profile web --patch apps/cli/config/examples/superagent-memory/superagent-home.patch.yml --dump-config
```

The memory overlay produced its `superagent-memory` row with `maxChars: 4000`
and `memoryShare: 0.65`. The preset overlay produced a
`preset-superagent-home` row with `id: superagent-home`, `name: Superagent
Home`, `order: 20`, and these child rows:

- `superagent-memory` with `maxChars: 4000` and `memoryShare: 0.65`;
- a `superagent-recall` `cordis:group` with `isolate.sessionQuery: true`;
- inside that group, `session-query-sqlite` with `openAt: first-search` and the
  durable path `$DSH_HOME/storages/session-query-superagent.sqlite`;
- inside that group, `tool-session-query` with `maxSearchResults: 100`;
- inside that group, `activity-recall` with `maxResults: 20`.

The shipped standard presets were not modified, and no shipped preset gained
`tool-session-query` or the preset-local index.

## Runtime activation check

A one-off Web profile boot used a temporary `DSH_HOME`, an ephemeral
`127.0.0.1:0` listener, `--no-open`, and a temporary `MEMORY.md`. The check
observed:

```text
agentPresets.list: {"id":"superagent-home","name":"Superagent Home","description":"Developmental supervision with non-authoritative memory and Activity-scoped recall.","order":20}
tools: {"sessionSearch":true,"activitySessionSearch":true,"read":true,"skill":true}
systemPrompt: {"memorySection":true,"memoryText":true}
```

The preset activated without a `broken` diagnostic. An Agent mounted with it
saw `session_search`, `activity_session_search`, and the standard read and skill
tools. Its agent-scoped system prompt contained the
`superagent:developmental-memory` section and the test memory text. This was a
keyless activation check, not a paid model turn.

## Limits

- Memory remains read-only and owner-edited. There is no write, proposal,
  acceptance or curation lifecycle in this increment.
- The preset copies the shipped standard roster. It must be re-synced when that
  roster changes; no drift guard is present.
- The preset's local plugin names are absolute file URLs because agent-preset
  child plugin names resolve against the profile directory, not the example
  patch file. If the checkout moves, those two URLs must be updated. A packaged
  deployment should package the plugins or copy them into the profile directory.
- The threat scan is a small pattern guard, not a security boundary.
- The memory snapshot freezes per Session at first prompt assembly. A resumed
  Session with a new Session object reads the current files; Agent recreation
  for the same Session object does not re-read them.
- Activity recall requires an explicit saved Activity, a caller Session link,
  and resolvable links for every Workspace. It does not select an Activity,
  create root Sessions, search multiple Activities, or widen ordinary
  `session_search`.
- The template entries are examples and are not authoritative product facts.
