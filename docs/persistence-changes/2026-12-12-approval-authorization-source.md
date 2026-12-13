---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-12-approval-authorization-source

English | [中文](2026-12-12-approval-authorization-source.zh.md)

## Summary

Adds an optional authorization source to approval audit events.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-12-12-approval-authorization-source
baseline: false
changes:
  - root: "event:approval/asked"
    previous: "2026-09-11-initial"
    after: "15e3e09f9b3c029c0068338fd6296a813ef09e9f293e1b0455e68d39e15b8483"
    decision: same-version
  - root: "event:approval/decided"
    previous: "2026-09-11-initial"
    after: "dab1e89211e4d4ce641914fca8332af163343ead0764d21c622b74e811a6890b"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

Existing records without authorization stay valid and mean no non-interactive source claims the outcome: an answerer answered, the request was withdrawn, or no answerer was available. Absence does not identify a person and does not distinguish a historical policy-never rejection from a human rejection; readers must not present absence as owner approval. New records set the field only for delegated-autonomy or policy-never outcomes; the outcome and id are unchanged, so readers that ignore the field behave as before.

<a id="verification"></a>
## Verification

pnpm exec vitest run packages/interaction/user-approval/tests/approval.spec.ts: 39 tests passed.

<a id="dev-note"></a>
## Dev Note

None.
