---
kind: upgrade-guide
description: "An unavailable `/activity` command on the SDK query route is refused instead of becoming a model prompt."
---

# Unavailable Activity commands are refused

English | [中文](guide.zh.md)

## Change

`session/query` now rejects a text input beginning with `/activity` when the Home Activity command is not registered in the receiving profile. Previously the input fell through to the ordinary prompt queue and could start a model turn. A registered `/activity` command and ordinary prompts are unchanged. The low-level `session/prompt` route still accepts raw text and performs no slash-command routing.

## Migration

1. Clients that send `/activity` through `session/query` must ensure the profile mounts `@deepseek-ai/dsh-command-home-activity` when they expect an administrative command.
2. If an unavailable `/activity` input was intentionally used as ordinary prompt text, send it through a non-command input or use different text; administrative prefixes are reserved.
3. No persisted data changes.
