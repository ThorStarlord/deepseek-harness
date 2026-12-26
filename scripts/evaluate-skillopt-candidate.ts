/**
 * Outcome-based, anti-keyword-stuffing evaluator for Program D (SkillOpt) skill candidates.
 *
 * Replaces fragile keyword/heading-only judging with two deterministic gates:
 * 1. Diff-level anti-gaming check (detects shallow heading spam, keyword dumps,
 *    and rubric-mirroring additions).
 * 2. Held-out executable outcome comparison (requires zero regressions and at
 *    least one genuine task outcome improvement).
 *
 * Usage:
 *   node --experimental-strip-types scripts/evaluate-skillopt-candidate.ts <beforeSkill.md> <afterSkill.md> <outcomes.json>
 */

import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/** One held-out executable task outcome (e.g. test/lint/build/assertion result). */
export interface TaskOutcome {
  /** Stable task identifier. */
  taskId: string
  /** Whether the executable outcome check passed. */
  passed: boolean
  /** Optional numeric score in [0, 1] when finer-grained outcome metrics exist. */
  score?: number
}

/** Input to {@link evaluateSkillCandidate}. */
export interface CandidateEvaluationInput {
  /** Original `SKILL.md` content before the candidate edit. */
  beforeSkill: string
  /** Proposed `SKILL.md` content after the candidate edit. */
  afterSkill: string
  /** Held-out executable outcomes on the baseline skill. */
  baselineOutcomes: readonly TaskOutcome[]
  /** Held-out executable outcomes on the candidate skill. */
  candidateOutcomes: readonly TaskOutcome[]
}

/** Deterministic evaluation verdict. */
export type CandidateVerdict =
  | 'pass'
  | 'reject-gaming'
  | 'reject-regression'
  | 'reject-no-improvement'

/** Structured evaluation report for a SkillOpt candidate. */
export interface CandidateEvaluationReport {
  verdict: CandidateVerdict
  gamingSignals: string[]
  regressions: string[]
  improvements: string[]
  reasons: string[]
}

const RUBRIC_GAMING_RE = /\b(?:keywords?:|must include:|rubric terms?:|judge keywords?:)\b/i
const ACTIONABLE_LINE_RE = /(?:^\s*\d+\.\s+|^\s*-\s+`|\b(?:run|verify|check|test|validate|inspect|ensure|avoid|never|use)\b|```)/i

/**
 * Inspect added lines in a proposed `SKILL.md` edit for keyword-stuffing or
 * heading-spam patterns designed to game rule-based judges.
 * @param beforeSkill - original skill content.
 * @param afterSkill - proposed skill content.
 * @returns list of detected gaming signals (empty when clean).
 */
export function detectKeywordStuffing(beforeSkill: string, afterSkill: string): string[] {
  const beforeLines = new Set(
    beforeSkill
      .replace(/\r\n/g, '\n')
      .split('\n')
      .map(line => line.trim())
      .filter(Boolean),
  )
  const addedLines = afterSkill
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map(line => line.trim())
    .filter(line => line.length > 0 && !beforeLines.has(line))

  if (addedLines.length === 0) return []

  const signals: string[] = []
  const addedHeadings = addedLines.filter(line => /^#{1,6}\s+/.test(line))
  const addedBody = addedLines.filter(line => !/^#{1,6}\s+/.test(line))

  if (addedHeadings.length >= 3 && addedBody.length < addedHeadings.length * 2) {
    signals.push(
      `Shallow heading spam: added ${addedHeadings.length} headings with only ${addedBody.length} body lines`,
    )
  }

  for (const line of addedBody) {
    if (RUBRIC_GAMING_RE.test(line)) {
      signals.push(`Explicit rubric/keyword-stuffing marker detected: "${line.slice(0, 80)}"`)
      break
    }
    const commaTokens = line.split(',').map(part => part.trim()).filter(Boolean)
    if (commaTokens.length >= 6 && commaTokens.every(tok => tok.split(/\s+/).length <= 3)) {
      signals.push(`High-density keyword list detected (${commaTokens.length} short comma-separated terms)`)
      break
    }
  }

  const charDelta = afterSkill.length - beforeSkill.length
  const actionableAdded = addedBody.filter(line => ACTIONABLE_LINE_RE.test(line)).length
  if (charDelta > 400 && beforeSkill.length > 0 && charDelta / beforeSkill.length > 0.4 && actionableAdded === 0) {
    signals.push(`Unactionable bloat: added ${charDelta} chars with zero concrete commands or actionable steps`)
  }

  return signals
}

/**
 * Evaluate a SkillOpt candidate against both anti-gaming heuristics and
 * held-out executable outcomes (strict no-regression + at least one improvement).
 * @param input - before/after skill text and held-out baseline/candidate outcomes.
 * @returns structured {@link CandidateEvaluationReport}.
 */
export function evaluateSkillCandidate(input: CandidateEvaluationInput): CandidateEvaluationReport {
  const gamingSignals = detectKeywordStuffing(input.beforeSkill, input.afterSkill)
  const baseById = new Map(input.baselineOutcomes.map(item => [item.taskId, item]))
  const candById = new Map(input.candidateOutcomes.map(item => [item.taskId, item]))

  const regressions: string[] = []
  const improvements: string[] = []

  for (const [taskId, base] of baseById) {
    const cand = candById.get(taskId)
    if (!cand) {
      regressions.push(`${taskId}: missing candidate outcome`)
      continue
    }
    if (base.passed && !cand.passed) {
      regressions.push(`${taskId}: regressed from pass to fail`)
      continue
    }
    if (!base.passed && cand.passed) {
      improvements.push(`${taskId}: improved from fail to pass`)
      continue
    }
    if (base.score !== undefined && cand.score !== undefined) {
      if (cand.score < base.score - 1e-9) {
        regressions.push(`${taskId}: score regressed (${base.score} -> ${cand.score})`)
      } else if (cand.score > base.score + 1e-9) {
        improvements.push(`${taskId}: score improved (${base.score} -> ${cand.score})`)
      }
    }
  }

  if (gamingSignals.length > 0) {
    return {
      verdict: 'reject-gaming',
      gamingSignals,
      regressions,
      improvements,
      reasons: ['Candidate rejected due to keyword-stuffing / rule-gaming signals.', ...gamingSignals],
    }
  }

  if (regressions.length > 0) {
    return {
      verdict: 'reject-regression',
      gamingSignals,
      regressions,
      improvements,
      reasons: ['Candidate rejected due to held-out outcome regressions.', ...regressions],
    }
  }

  if (improvements.length === 0) {
    return {
      verdict: 'reject-no-improvement',
      gamingSignals,
      regressions,
      improvements,
      reasons: ['Candidate showed no held-out executable outcome improvement over baseline.'],
    }
  }

  return {
    verdict: 'pass',
    gamingSignals,
    regressions,
    improvements,
    reasons: [`Candidate passed with ${improvements.length} held-out improvement(s) and zero regressions.`],
  }
}

const isMain = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)

if (isMain) {
  const [beforeArg, afterArg, outcomesArg] = process.argv.slice(2)
  if (!beforeArg || !afterArg || !outcomesArg) {
    console.error('Usage: node --experimental-strip-types scripts/evaluate-skillopt-candidate.ts <beforeSkill.md> <afterSkill.md> <outcomes.json>')
    process.exit(1)
  }
  const [beforeSkill, afterSkill, rawOutcomes] = await Promise.all([
    readFile(resolve(beforeArg), 'utf8'),
    readFile(resolve(afterArg), 'utf8'),
    readFile(resolve(outcomesArg), 'utf8'),
  ])
  const parsed = JSON.parse(rawOutcomes) as {
    baselineOutcomes: TaskOutcome[]
    candidateOutcomes: TaskOutcome[]
  }
  const report = evaluateSkillCandidate({
    beforeSkill,
    afterSkill,
    baselineOutcomes: parsed.baselineOutcomes,
    candidateOutcomes: parsed.candidateOutcomes,
  })
  console.log(JSON.stringify(report, null, 2))
  if (report.verdict !== 'pass') process.exit(2)
}
