---
description: "Lightweight workspace-scoped memory with Hermes-style pre-step prefetch, trivial-prompt gating, and transparent .agents/memory.md storage."
kind: "package-reference"
---

# @deepseek-ai/dsh-memory

## Summary

Stores concise, human-readable workspace memories in `.agents/memory.md`, automatically prefetches relevant entries on `agent/pre-step` (gated by `isTrivialPrompt()` so short acknowledgements and `/commands` add zero overhead), and exposes `memory_remember`, `memory_recall`, `memory_forget` tools plus `/memory [list | search <query> | forget <id>]`.

## Mount and configure

Mount the plugin in a profile's `cordis.patch.yml`:

```yaml
- insert:
    - id: memory
      name: '@deepseek-ai/dsh-memory'
      config:
        memoryFile: .agents/memory.md
        prefetchEnabled: true
        maxPrefetchItems: 5
        maxPrefetchChars: 2000
        maxEntries: 200
```
