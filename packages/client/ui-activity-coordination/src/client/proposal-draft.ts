/** Decode an optional advisory draft from an explicitly selected assistant message. */
import type { ActivityResponsibilityDraft } from './surface.ts'

const MAX_SOURCE_LENGTH = 4_000
const PROPOSAL_FIELDS = ['task', 'inScope', 'outOfScope', 'expectedOutcome', 'prerequisites', 'conflictingWork'] as const

/** Parse one tagged JSON block as editable fields, never as target identity or execution authority.
 * @param text - Selected assistant message text.
 * @param truncated - Whether the source preview omitted any text.
 * @returns Bounded advisory fields, or undefined for incomplete, ambiguous, or invalid input.
 */
export function structuredResponsibilityDraft(
  text: string,
  truncated: boolean,
): Omit<ActivityResponsibilityDraft, 'targetKey'> | undefined {
  if (truncated || text.length > MAX_SOURCE_LENGTH) return undefined
  const openings = [...text.matchAll(/^```dsh-responsibility[ \t]*\r?$/gmu)]
  const opening = openings[0]
  if (openings.length !== 1 || opening?.index === undefined) return undefined
  const rest = text.slice(opening.index + opening[0].length)
  const closing = /^```[ \t]*\r?$/mu.exec(rest)
  if (closing === null) return undefined
  const json = rest.slice(0, closing.index)
  let value: unknown
  try {
    value = JSON.parse(json)
  } catch {
    return undefined
  }
  // JSON.parse accepts duplicate keys; count property tokens before trusting the decoded shape.
  const propertyCount = [...json.matchAll(/"(?:\\[\s\S]|[^"\\])*"/gu)]
    .filter(token => json.slice(token.index + token[0].length).trimStart().startsWith(':')).length
  if (propertyCount !== PROPOSAL_FIELDS.length || !isRecord(value) || Object.keys(value).length !== PROPOSAL_FIELDS.length
    || !PROPOSAL_FIELDS.every(key => Object.hasOwn(value, key))) return undefined
  const task = singleLine(value.task, 4_000)
  const expectedOutcome = singleLine(value.expectedOutcome, 2_000)
  const inScope = lineList(value.inScope)
  const outOfScope = lineList(value.outOfScope)
  const prerequisites = lineList(value.prerequisites)
  const conflictingWork = lineList(value.conflictingWork)
  if (task === undefined || expectedOutcome === undefined || inScope === undefined || inScope.length === 0
    || outOfScope === undefined || prerequisites === undefined || conflictingWork === undefined) return undefined
  return {
    task,
    expectedOutcome,
    inScopeText: inScope.join('\n'),
    outOfScopeText: outOfScope.join('\n'),
    prerequisitesText: prerequisites.join('\n'),
    conflictingWorkText: conflictingWork.join('\n'),
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function singleLine(value: unknown, maxLength: number): string | undefined {
  if (typeof value !== 'string' || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value)) return undefined
  const trimmed = value.trim()
  return trimmed.length > 0 && trimmed.length <= maxLength ? trimmed : undefined
}

function lineList(value: unknown): string[] | undefined {
  if (!Array.isArray(value) || value.length > 32) return undefined
  const result: string[] = []
  for (const entry of value) {
    const line = singleLine(entry, 1_000)
    if (line === undefined) return undefined
    result.push(line)
  }
  return result
}
