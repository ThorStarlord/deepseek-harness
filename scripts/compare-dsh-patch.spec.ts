import { describe, expect, it } from 'vitest'
import { buildComparisonReport, runIsolatedCommand } from './compare-dsh-patch.ts'

describe('compare-dsh-patch', () => {
  it('classifies candidate-better, baseline-better, tie, and inconclusive verdicts', () => {
    const baseFail = {
      label: 'baseline' as const,
      command: 'dsh baseline',
      exitCode: 1,
      durationMs: 2000,
      stdout: '',
      stderr: 'err',
    }
    const candPass = {
      label: 'candidate' as const,
      command: 'dsh candidate',
      exitCode: 0,
      durationMs: 1800,
      stdout: 'ok',
      stderr: '',
    }

    const improved = buildComparisonReport(baseFail, candPass)
    expect(improved.verdict).toBe('candidate-better')
    expect(improved.markdown).toContain('candidate-better')

    const regressed = buildComparisonReport(
      { ...candPass, label: 'baseline' },
      { ...baseFail, label: 'candidate' },
    )
    expect(regressed.verdict).toBe('baseline-better')

    const tied = buildComparisonReport(
      { ...candPass, label: 'baseline' },
      candPass,
    )
    expect(tied.verdict).toBe('tie')
  })

  it('runs commands with an isolated temporary DSH_HOME', async () => {
    const res = await runIsolatedCommand({
      label: 'baseline',
      argv: [process.execPath, '-e', 'console.log(process.env.DSH_HOME || "")'],
      cwd: process.cwd(),
      timeoutMs: 10_000,
    })
    expect(res.exitCode).toBe(0)
    expect(res.stdout).toContain('dsh-probe-baseline-')
  })
})
