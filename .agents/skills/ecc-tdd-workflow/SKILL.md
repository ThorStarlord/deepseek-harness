---
name: ecc-tdd-workflow
description: Red-Green-Refactor test-driven development workflow with minimal diffs and explicit boundary tests.
---

# ECC TDD Workflow

Use this skill when implementing a new feature or bug fix with clear behavioral requirements.

## Cycle
1. **Red**: Write the smallest failing test that specifies the desired behavior and key edge/error cases. Run it and confirm it fails for the expected reason.
2. **Green**: Write the minimal implementation needed to make the test pass without speculative abstractions.
3. **Refactor**: Clean up duplication, tighten types, and re-run the focused tests to confirm behavior is preserved.
