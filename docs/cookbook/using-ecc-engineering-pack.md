# Using the optional ECC engineering pack

English | [中文](using-ecc-engineering-pack.zh.md)

## Summary

The [optional pack](../../apps/cli/config/examples/ecc-engineering/engineering.patch.yml) adapts six ECC capabilities for the existing DSH Skill provider and restricted reviewer. It does not activate hooks, import upstream agent definitions verbatim, install another runtime, alter default Profiles or select a new model. The upstream revision is pinned in each Skill's attribution; the [MIT license](../../apps/cli/config/examples/ecc-engineering/LICENSE) accompanies the adapted material.

## Enable a local Web profile

Use a reviewed checkout of this DSH branch and a compatible local DSH installation. The source checkout is the trusted owner-selected Skill root; do not point the variable at an unreviewed or mutable third-party checkout. In PowerShell, from the checkout root, the candidate launch sequence is:

```powershell
$pack = Join-Path (Get-Location) "apps/cli/config/examples/ecc-engineering"
$env:DSH_ECC_ENGINEERING_SKILLS = (Resolve-Path (Join-Path $pack "skills")).Path
dsh --profile web --patch (Join-Path $pack "engineering.patch.yml") --dump-config
dsh --profile web --patch (Join-Path $pack "engineering.patch.yml")
```

Inspect the composed configuration and stderr for the unique `ecc-engineering-skills` entry and expected absolute path; a successful config dump is not a runtime test. Start the profile only after the configuration is correct. Open the intended repository in the Web workspace. Do not replace a running production Host merely to try this candidate.

## Use the selected capabilities

| Skill | Intended use |
| --- | --- |
| `ecc-regression-first` | Defect-sensitive regression test and focused RED/GREEN evidence. |
| `ecc-verification` | Repository-specific evidence and completion calibration. |
| `ecc-security-review` | Focused trust-boundary and authorization review. |
| `ecc-change-impact` | Pre-change impact mapping from executable evidence, explicit unknowns, and post-change diff reconciliation. |
| `ecc-harness-construction` | Agent tool space, observation, recovery and context-budget design. |
| `ecc-packet-review` | TypeScript or JavaScript specialist judgment over a captured change packet. |

The first five guide an ordinary coding objective when appropriate. To request the specialist from the existing Web review command, use `/review Load ecc-packet-review and review TypeScript defects`. The reviewer must retain the existing `code-reviewer` restriction to the Skill loader. Verify the loaded body, provider and returned finding; the presence of a catalog entry does not demonstrate its use. Existing project or preset Skill names may shadow global entries. The pack uses distinct names and does not overwrite them.

## Verify and disable

The production Loader fixture has a default-off and an opt-in case with an actual captured Git change packet. It is designed to check catalog visibility and pinned attribution for the ECC Skills, loading of the specialist, an attributed seeded finding, existing project and user Skills, stale-source detection and denial of shell, write, delegation and permission tools. The model is deterministic: this test can establish wiring and restrictions, not independent engineering judgment or live-model benefit. The candidate has not been exercised in the owner's installed Windows Host. Do not claim that qualification from the test source.

For a live utilization exercise, use a small authorized real code change and preserve the ordinary DSH baseline. Record the loaded Skill, actual defect or accomplishment, checks and interventions, then compare only when a decision needs it. Use the existing model and review policy. Remove the patch from the next launch to disable the pack; the configuration does not create new permissions, services or durable work state.

## Source and scope

The guidance is adapted from [ECC TDD](https://github.com/ThorStarlord/ECC/blob/4adeee6732a12d1540f49a4d50a38ce8c97f9a53/skills/tdd-workflow/SKILL.md), [verification](https://github.com/ThorStarlord/ECC/blob/4adeee6732a12d1540f49a4d50a38ce8c97f9a53/skills/verification-loop/SKILL.md), [security review](https://github.com/ThorStarlord/ECC/blob/4adeee6732a12d1540f49a4d50a38ce8c97f9a53/skills/security-review/SKILL.md), [change impact](https://github.com/ThorStarlord/ECC/blob/4adeee6732a12d1540f49a4d50a38ce8c97f9a53/skills/change-impact/SKILL.md), [harness construction](https://github.com/ThorStarlord/ECC/blob/4adeee6732a12d1540f49a4d50a38ce8c97f9a53/skills/agent-harness-construction/SKILL.md) and [TypeScript reviewer](https://github.com/ThorStarlord/ECC/blob/4adeee6732a12d1540f49a4d50a38ce8c97f9a53/agents/typescript-reviewer.md) rather than copied with Claude-specific tool names, automatic review gates or model settings. The native registry, project instructions, permissions, review command and Session history remain the owning mechanisms. The pack is an independently reversible successor to the [fork foundation](../fork-foundation.md), not a prerequisite for Superagent v1 or a full ECC2 control-plane integration.
