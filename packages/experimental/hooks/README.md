---
description: "Declarative lifecycle hook engine that triggers skill injections and continuous-docs capture from .agents/hooks.yml."
kind: "package-reference"
---

# @deepseek-ai/dsh-hooks

## Summary

Loads declarative hook rules from `.agents/hooks.yml` and evaluates them on `agent/pre-step`, `tools/post-execute`, and `agent/turn-stopping`. Matching rules can inject a skill from `ctx.skills` via `agent.inject()` or trigger `ctx.continuousDocs` capture, with per-turn/per-session deduplication and cooldown guards.

## Mount and configure

Mount the plugin in a profile's `cordis.patch.yml`:

```yaml
- insert:
    - id: hooks
      name: '@deepseek-ai/dsh-hooks'
      config:
        hooksFile: .agents/hooks.yml
        maxHooksPerTurn: 5
        enabled: true
```

Use `/hooks list` to inspect loaded rules and `/hooks reload` to re-read `.agents/hooks.yml`.
