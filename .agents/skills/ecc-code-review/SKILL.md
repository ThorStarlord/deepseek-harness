---
name: ecc-code-review
description: Defect-first code review checklist covering correctness, edge cases, lifecycle cleanup, security, and test coverage.
---

# ECC Code Review

Use this skill when reviewing a diff, pull request, or newly implemented change.

## Review Order
1. **Correctness & contracts**: Verify preconditions, postconditions, error handling, and boundary validation. Look for silent fallbacks or swallowed errors.
2. **Lifecycle & resources**: Check that every listener, timer, file handle, or Cordis effect is disposed cleanly on error and unload.
3. **Security & isolation**: Check path traversal, secret redaction, shell/subprocess quoting, and cross-session/cross-workspace boundaries.
4. **Tests & evidence**: Confirm changed acceptance paths have deterministic tests and invalid inputs are rejected.

## Output Format
- Lead with concrete defects ordered by severity (`P0` blocking, `P1` important, `P2` minor) with exact file/line references.
- Omit style nitpicks already enforced by linters.
- State explicitly if no blocking defects were found and list any untested assumptions.
