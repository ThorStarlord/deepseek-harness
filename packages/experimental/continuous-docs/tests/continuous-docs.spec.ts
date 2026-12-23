import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { SessionId } from '@deepseek-ai/dsh-session'
import {
  applyProposal,
  buildProposalId,
  dismissProposal,
  getProposal,
  hasUserCorrectionCandidate,
  listProposals,
  parseExtractionResponse,
  parseProposal,
  resolveWithinWorkspace,
  sanitizeSlug,
  serializeProposal,
  writeProposal,
} from '../src/index.ts'
import type { DocProposal } from '../src/types.ts'

describe('continuous-docs inbox store', () => {
  let workspaceRoot: string

  beforeEach(async () => {
    workspaceRoot = await mkdtemp(join(tmpdir(), 'dsh-continuous-docs-'))
  })

  afterEach(async () => {
    await rm(workspaceRoot, { recursive: true, force: true })
  })

  it('rejects paths that escape the workspace root', () => {
    expect(() => resolveWithinWorkspace(workspaceRoot, '../outside.md')).toThrow(/escapes workspace root/)
    expect(() => resolveWithinWorkspace(workspaceRoot, '/etc/passwd')).toThrow(/workspace-relative/)
    expect(resolveWithinWorkspace(workspaceRoot, 'AGENTS.md')).toBe(join(workspaceRoot, 'AGENTS.md'))
  })

  it('sanitizes slugs and builds dated proposal ids', () => {
    expect(sanitizeSlug('Use pnpm build:artifacts!')).toBe('use-pnpm-build-artifacts')
    expect(sanitizeSlug('   ')).toBe('proposal')
    expect(buildProposalId('Test Rule', new Date('2026-12-23T12:00:00Z'))).toBe('2026-12-23-test-rule')
  })

  it('round-trips proposals through Markdown serialization and disambiguates id collisions', async () => {
    const base: DocProposal = {
      id: '2026-12-23-use-build-artifacts',
      kind: 'doc-rule',
      target: 'AGENTS.md',
      sessionId: 'sess-1' as SessionId,
      trigger: 'user-correction',
      status: 'pending',
      rationale: 'User corrected the agent to use build:artifacts during iteration.',
      content: '- Use `pnpm run build:artifacts` during active development.',
    }

    const serialized = serializeProposal(base)
    expect(parseProposal(serialized)).toEqual(base)

    const first = await writeProposal(workspaceRoot, '.agents/inbox', base)
    const second = await writeProposal(workspaceRoot, '.agents/inbox', base)
    expect(first.proposal.id).toBe('2026-12-23-use-build-artifacts')
    expect(second.proposal.id).toBe('2026-12-23-use-build-artifacts-2')

    const listed = await listProposals(workspaceRoot, '.agents/inbox')
    expect(listed.map((p) => p.id)).toEqual([
      '2026-12-23-use-build-artifacts',
      '2026-12-23-use-build-artifacts-2',
    ])
  })

  it('applies doc-rule proposals by appending to AGENTS.md and removes the inbox file', async () => {
    await writeFile(join(workspaceRoot, 'AGENTS.md'), '# AGENTS.md\n\nExisting rule.\n', 'utf8')
    const proposal: DocProposal = {
      id: '2026-12-23-new-rule',
      kind: 'doc-rule',
      target: 'AGENTS.md',
      sessionId: 'sess-2' as SessionId,
      trigger: 'user-correction',
      status: 'pending',
      rationale: 'Keep build fast.',
      content: '- Run `pnpm run build:artifacts` first.',
    }
    await writeProposal(workspaceRoot, '.agents/inbox', proposal)

    const applied = await applyProposal(workspaceRoot, '.agents/inbox', proposal.id)
    expect(applied?.proposal.id).toBe(proposal.id)

    const updated = await readFile(join(workspaceRoot, 'AGENTS.md'), 'utf8')
    expect(updated).toContain('Existing rule.\n\n- Run `pnpm run build:artifacts` first.\n')
    expect(await getProposal(workspaceRoot, '.agents/inbox', proposal.id)).toBeUndefined()
  })

  it('applies skill proposals by creating .agents/skills/<name>/SKILL.md and supports dismiss', async () => {
    const skillProposal: DocProposal = {
      id: '2026-12-23-release-check',
      kind: 'skill',
      target: '.agents/skills/release-check/SKILL.md',
      sessionId: 'sess-3' as SessionId,
      trigger: 'manual',
      status: 'pending',
      rationale: 'Reusable release checklist.',
      content: '---\nname: release-check\ndescription: Run release checks\n---\n\n1. Run lint\n2. Run tests',
    }
    await writeProposal(workspaceRoot, '.agents/inbox', skillProposal)

    const applied = await applyProposal(workspaceRoot, '.agents/inbox', skillProposal.id)
    expect(applied?.targetPath).toBe(join(workspaceRoot, '.agents/skills/release-check/SKILL.md'))
    const skillContent = await readFile(join(workspaceRoot, '.agents/skills/release-check/SKILL.md'), 'utf8')
    expect(skillContent).toContain('name: release-check')

    const dismissTarget: DocProposal = { ...skillProposal, id: '2026-12-23-dismiss-me' }
    await writeProposal(workspaceRoot, '.agents/inbox', dismissTarget)
    expect(await dismissProposal(workspaceRoot, '.agents/inbox', dismissTarget.id)).toBe(true)
    expect(await dismissProposal(workspaceRoot, '.agents/inbox', dismissTarget.id)).toBe(false)
  })
})

describe('continuous-docs extractor', () => {
  it('detects user correction candidates only after an assistant turn', () => {
    expect(hasUserCorrectionCandidate([{ role: 'user', text: 'No, do not do that' }])).toBe(false)
    expect(hasUserCorrectionCandidate([
      { role: 'user', text: 'Build the project' },
      { role: 'assistant', text: 'Running pnpm run build...' },
      { role: 'user', text: 'Thanks, looks good!' },
    ])).toBe(false)
    expect(hasUserCorrectionCandidate([
      { role: 'user', text: 'Build the project' },
      { role: 'assistant', text: 'Running pnpm run build...' },
      { role: 'user', text: 'No, always use pnpm run build:artifacts instead.' },
    ])).toBe(true)
  })

  it('parses valid and fenced extraction responses and rejects invalid JSON safely', () => {
    expect(parseExtractionResponse('not json')).toEqual({ shouldSuggest: false })
    expect(parseExtractionResponse('{"shouldSuggest": false}')).toEqual({ shouldSuggest: false })

    const valid = parseExtractionResponse(
      '```json\n{"shouldSuggest":true,"kind":"doc-rule","target":"AGENTS.md","slug":"Use Build Artifacts","rationale":"Faster builds.","content":"- Use build:artifacts"}\n```',
    )
    expect(valid).toEqual({
      shouldSuggest: true,
      kind: 'doc-rule',
      target: 'AGENTS.md',
      slug: 'use-build-artifacts',
      rationale: 'Faster builds.',
      content: '- Use build:artifacts',
    })
  })
})
