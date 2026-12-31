---
description: "Docked right-Sidebar Superagent chat with cross-session awareness, inspection, and messaging."
kind: "package-bundle"
---

# @deepseek-ai/dsh-client-ui-superagent

## Summary

Mounts a docked right-Sidebar Superagent chat tab backed by DSH's native `conversation.content`, enables `tool-session-control` (`session_list_active`, `session_read_recent`, `session_send_message`), and registers a Host coordinator prompt section.

## Use this package

Apply `cordis.patch.yml` to a Web profile to enable `tool-session-control` and mount `@deepseek-ai/dsh-client-ui-superagent`, then run `/superagent` in the Web UI to open the right-Sidebar tab.

## Model Experience

When `session_list_active` is registered, the Host appends the `superagent:coordinator` system-prompt section instructing the model to inspect active sessions, read bounded recent messages, and confirm with the user before sending high-impact instructions to another session.

## Known Limitations and Deferred Work

- **Web compositions only** — depends on the Web right-Sidebar slots and `tool-session-control`.
- **Single-session address** — currently opens the invoking Session in the docked tab until a dedicated persistent Superagent Session ID store is wired.
