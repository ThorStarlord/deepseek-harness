---
description: "Experimental continuous-documentation plugin that stages AGENTS.md rules and skills from user corrections into .agents/inbox/."
kind: "package-reference"
---

# @deepseek-ai/dsh-experimental-continuous-docs

## Summary

Observes `agent/turn-stopping` for user corrections, drafts structured `AGENTS.md` rule updates or `.agents/skills/<name>/SKILL.md` workflows via `ctx.llm`, and stages them in `.agents/inbox/` for review. Use `/inbox list`, `/inbox apply <id>`, `/inbox dismiss <id>`, or `/inbox capture` to manage staged proposals.

## Mount and configure

Mount the plugin in a profile's `cordis.patch.yml`:

```yaml
- id: experimental-continuous-docs
  name: '@deepseek-ai/dsh-experimental-continuous-docs'
  config:
    inboxDir: .agents/inbox
    autoCapture: true
```
