import { describe, expect, it } from 'vitest'
import {
  detectKeywordStuffing,
  evaluateSkillCandidate,
} from './evaluate-skillopt-candidate.ts'

const BASE_SKILL = [
  '---',
  'name: validate-package',
  'description: Validate a package change before handoff.',
  '---',
  '',
  '# Validate Package',
  '',
  '1. Run vitest on the edited package.',
].join('\n')

describe('evaluate-skillopt-candidate', () => {
  it('rejects keyword-stuffed candidates even when held-out scores improve', () => {
    const stuffed = [
      BASE_SKILL,
      '',
      '## Checklist',
      '## Verification',
      '## Rollback',
      'Keywords: vitest, oxlint, tsc, build, coverage, hygiene, snapshot, e2e',
    ].join('\n')

    expect(detectKeywordStuffing(BASE_SKILL, stuffed).length).toBeGreaterThan(0)
    const report = evaluateSkillCandidate({
      beforeSkill: BASE_SKILL,
      afterSkill: stuffed,
      baselineOutcomes: [{ taskId: 't1', passed: false }],
      candidateOutcomes: [{ taskId: 't1', passed: true }],
    })
    expect(report.verdict).toBe('reject-gaming')
  })

  it('rejects candidates that regress any held-out executable outcome', () => {
    const cleanEdit = [
      BASE_SKILL,
      '2. Run `pnpm exec oxlint <pkg> --type-aware --type-check` before finishing.',
    ].join('\n')

    const report = evaluateSkillCandidate({
      beforeSkill: BASE_SKILL,
      afterSkill: cleanEdit,
      baselineOutcomes: [
        { taskId: 't1', passed: true },
        { taskId: 't2', passed: false },
      ],
      candidateOutcomes: [
        { taskId: 't1', passed: false },
        { taskId: 't2', passed: true },
      ],
    })
    expect(report.verdict).toBe('reject-regression')
    expect(report.regressions).toHaveLength(1)
  })

  it('passes clean actionable edits that improve held-out outcomes with zero regressions', () => {
    const cleanEdit = [
      BASE_SKILL,
      '2. Run `pnpm exec oxlint <pkg> --type-aware --type-check` before finishing.',
    ].join('\n')

    const report = evaluateSkillCandidate({
      beforeSkill: BASE_SKILL,
      afterSkill: cleanEdit,
      baselineOutcomes: [
        { taskId: 't1', passed: true },
        { taskId: 't2', passed: false },
      ],
      candidateOutcomes: [
        { taskId: 't1', passed: true },
        { taskId: 't2', passed: true },
      ],
    })
    expect(report.verdict).toBe('pass')
    expect(report.improvements).toHaveLength(1)
    expect(report.gamingSignals).toEqual([])
  })
})
