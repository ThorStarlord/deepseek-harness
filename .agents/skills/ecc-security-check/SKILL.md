---
name: ecc-security-check
description: Focused security audit for path traversal, secret leakage, unsafe shell/subprocess execution, and input-boundary validation.
---

# ECC Security Check

Use this skill before shipping changes that touch filesystem paths, subprocesses, credentials, persistence, or cross-session boundaries.

## Checklist
1. **Path confinement**: Confirm user- or model-supplied paths cannot escape their workspace or home root (`resolve` + prefix check).
2. **Secret hygiene**: Verify tokens, API keys, and credentials are never logged, exported unredacted, or committed.
3. **Subprocess & shell safety**: Prefer argument arrays over shell string interpolation; validate inputs at process/wire boundaries.
4. **Authorization & scope**: Confirm cross-session or cross-workspace operations enforce archive, ownership, and permission checks.
