---
name: ecc-systematic-debug
description: Repro-first root-cause debugging workflow: isolate a minimal reproduction, test a falsifiable hypothesis, apply a minimal fix, and add a regression test.
---

# ECC Systematic Debug

Use this skill when investigating a bug, failing test, or unexpected runtime behavior.

## Workflow
1. **Reproduce first**: Run the exact failing command or test and capture the full error/stack trace before editing any code.
2. **Isolate the boundary**: Narrow down whether the failure is in input validation, state/lifecycle, async ordering, or external I/O.
3. **Falsifiable hypothesis**: State the exact root cause you expect and what observation would disprove it.
4. **Minimal fix + regression test**: Fix the root cause with the smallest coherent change, add a deterministic test that fails without the fix, and re-run the suite to confirm.
