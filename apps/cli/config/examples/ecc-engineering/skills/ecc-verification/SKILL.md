---
name: ecc-verification
description: "Verify a bounded change using repository-prescribed checks, actual execution evidence and calibrated completion claims."
metadata:
  upstream: https://github.com/ThorStarlord/ECC/blob/4adeee6732a12d1540f49a4d50a38ce8c97f9a53/skills/verification-loop/SKILL.md
  upstream-license: MIT
---

# Evidence-based verification

Start with the intended accomplishment and the changed source. Establish which focused behavioral tests, types, lint, build, security checks and target-environment observations are relevant. Repository policy determines mandatory checks; do not invent a universal command list, coverage threshold or extra approval requirement.

- Run the necessary authorized checks through available tools. Capture the real exit status and relevant output; never substitute a successful pipeline tail, command suggestion or test source for a result.
- Check the actual diff and neighboring contracts. Identify tests that would fail if the intended behavior were absent. Separate old failures from introduced ones when evidence permits.
- Distinguish deterministic fixtures, real runtime behavior and target acceptance. Record the exact revision or working state, environment, commands, outcomes and limitations. If a required check cannot run, name the missing dependency and the affected claim.
- Report each material check as passed, failed, not run or not applicable, with evidence. A failed or unexecuted required check remains open; green checks do not independently authorize merge, release or expanded execution.

Keep verification proportional to the work and governing repository policy. Continue independently valuable authorized work when a blocked check does not affect it. Never claim acceptance from an agent self-report alone.
