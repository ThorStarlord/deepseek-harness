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

## Local Verification Workflows

### Fast Unit & Bundle Gate

```powershell
pnpm exec tsc -b packages/experimental/client-ui-superagent
pnpm --filter @deepseek-ai/dsh-client-ui-superagent run bundle
pnpm vitest run packages/experimental/continuous-docs/tests/continuous-docs.spec.ts packages/session/tool-session-control/tests/tool-session-control.spec.ts packages/experimental/client-ui-superagent/tests/superagent.spec.ts scripts/export-dsh-sessions-for-skillopt.spec.ts
```

### Option 1 — Managed Web UI Daemon + Browser Verification

Launch the Web host under the dev restart supervisor (port `3080`):

```powershell
node scripts/dev-web-loop.mjs
```

Checklist at `http://127.0.0.1:3080`:
- Open **Superagent** from the right-Sidebar `Start` page (or `/superagent`) and confirm it uses its own persistent session separate from the main pane.
- Verify `session_list_active`, `session_read_recent`, and `session_send_message`.
- Verify `/user-profile`, `/user-profile auto on|off`, `/dream`, `/dream diary`, and `/restart`.

### Option 2 — Headless CLI Verification

Run a one-shot Host check without starting the Web server (requires `DEEPSEEK_API_KEY`):

```powershell
pnpm dsh --profile headless "Reply with exactly: HEADLESS_OK"
```
