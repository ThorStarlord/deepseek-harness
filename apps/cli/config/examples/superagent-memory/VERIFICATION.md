# Superagent developmental memory — verification record

Date: 2026-12-18.

## Scope

This record covers the opt-in example pack only. It does not claim a shipped
Superagent/Home preset, an Activity-scoped recall surface, or any source
package change.

## Plugin checks

```text
node --check memory-files.mjs
node --test tests/memory-files.test.mjs
```

The Node suite passed 5 tests: bounded rendering of both files, threat-entry
omission with safe-entry retention, character cap, per-Agent freezing with a
new snapshot for a new Agent, and an absent memory directory returning no
section.

## Composition check

The overlay was loaded with the Web profile and `--dump-config`. The composed
tree contained the local plugin row:

```text
- id: superagent-memory
  name: file:///H:/GithubRepositories/deepseek-harness/.worktrees/superagent-dev-working-20261202/apps/cli/config/examples/superagent-memory/memory-files.mjs
  config:
    maxChars: 4000
```

This establishes that the example patch resolves its local plugin. It does
not establish a live model using the memory section, a paid Agent run, or a
shipped preset.

## Limits

- The plugin injects context only; it does not provide a memory write tool,
  search, vector recall, Activity recall or source verification.
- The threat scan is a small pattern guard, not a security boundary.
- The plugin freezes a snapshot per Agent at first prompt assembly. A resumed
  Agent is a new Agent object and reads the current files.
- The template entries are examples and are not authoritative product facts.
