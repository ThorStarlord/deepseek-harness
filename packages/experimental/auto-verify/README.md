---
description: "Automatic scoped typecheck and lint verification gate on turn completion with bounded self-healing retries."
kind: "package-reference"
---

# @deepseek-ai/dsh-auto-verify

## Summary

Tracks edited TypeScript files during a turn via `tools/post-execute`, resolves their owning workspace packages, and runs scoped `tsc --noEmit` and `oxlint` checks on `agent/turn-stopping`. When a check fails and the retry budget allows, the diagnostics are injected back into the agent (`source.kind: 'auto-verify'`) so the agent fixes its own breakage before finishing.

## Mount and configure

Mount the plugin in a profile's `cordis.patch.yml`:

```yaml
- insert:
    - id: auto-verify
      name: '@deepseek-ai/dsh-auto-verify'
      config:
        enabled: true
        runTypecheck: true
        runLint: true
        maxRetriesPerTurn: 2
        maxPackagesPerTurn: 3
        timeoutMs: 30000
        maxOutputChars: 4000
```

Use `/verify status` to inspect settings and `/verify run` to run scoped checks manually on recently edited packages.
