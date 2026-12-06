import { describe, expect, it } from 'vitest'
import { structuredResponsibilityDraft } from '../src/client/proposal-draft.ts'

const proposal = { task: 'Inspect', inScope: ['Read'], outOfScope: ['No writes'], expectedOutcome: 'Report', prerequisites: [], conflictingWork: [] }
const block = (value: unknown): string => '```dsh-responsibility\n' + JSON.stringify(value) + '\n```'

describe('structuredResponsibilityDraft', () => {
  it('returns only editable advisory fields', () => {
    expect(structuredResponsibilityDraft('Suggestion\n\n' + block(proposal), false)).toEqual({
      task: 'Inspect', inScopeText: 'Read', outOfScopeText: 'No writes', expectedOutcome: 'Report', prerequisitesText: '', conflictingWorkText: '',
    })
  })

  it('rejects malformed, ambiguous, truncated and unbounded data', () => {
    const invalid = [
      JSON.stringify(proposal), block(proposal) + '\n' + block(proposal), block(proposal) + '\n```dsh-responsibility\n',
      block(proposal).slice(0, -3), '```dsh-responsibility\n{\n```',
      block({ ...proposal, target: 'untrusted' }), block({ ...proposal, inScope: [] }),
      block({ ...proposal, prerequisites: 'bad' }), block({ ...proposal, inScope: ['Read\nWrite'] }),
      block({ ...proposal, task: 'Read\u202e' }), 'x'.repeat(4_001) + '\n' + block(proposal),
      block({ ...proposal, inScope: ['x'.repeat(1_001)] }), block({ ...proposal, inScope: Array(33).fill('x') }),
      block({ ...proposal, conflictingWork: undefined }), block({ ...proposal, expectedOutcome: '  ' }),
      block(null), block([proposal]), block(proposal).replace('"task":"Inspect"', '"task":"First","task":"Second"'),
    ]
    for (const text of invalid) expect(structuredResponsibilityDraft(text, false)).toBeUndefined()
    expect(structuredResponsibilityDraft(block(proposal), true)).toBeUndefined()
  })

  it('recognizes escaped quotes and colons within field values', () => {
    expect(structuredResponsibilityDraft(block({ ...proposal, task: 'Read the string "scope": value' }), false)?.task)
      .toBe('Read the string "scope": value')
  })
})
