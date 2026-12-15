---
kind: upgrade-guide
description: "An explicit user rename ends a Session's provisional blank state and makes the named row an ordinary Session."
---

# Named blank Sessions become ordinary Sessions

English | [中文](guide.zh.md)

## Change

An explicit `session.rename` on an otherwise blank Session now pins the user title and ends the provisional blank state. The `sessionListMetadata.blank` value becomes false, the named Session appears as an ordinary list row and search entry, and `session.create` no longer reuses it as a blank draft. Automatic, fallback, and provider-generated titles do not change blankness.

## Migration

1. Clients that rely on renaming a blank draft and then reusing it as the New Session placeholder should stop naming drafts; create a new blank Session instead.
2. Consumers that inspect `sessionListMetadata.blank` after a user-sourced `session/title` should expect false and handle the Session as named history.
3. No persisted Session data changes; existing blank Sessions remain blank until a turn starts or a user renames them.
