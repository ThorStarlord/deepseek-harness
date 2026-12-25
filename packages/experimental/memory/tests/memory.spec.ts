import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  forgetEntry,
  formatPrefetchBlock,
  isTrivialPrompt,
  listEntries,
  parseMemoryFile,
  resolveWithinWorkspace,
  sanitizeMemoryId,
  searchEntries,
  serializeMemoryFile,
  upsertEntry,
} from '../src/index.ts'

describe('memory store & Hermes trivial-prompt gate', () => {
  let workspaceRoot: string

  beforeEach(async () => {
    workspaceRoot = await mkdtemp(join(tmpdir(), 'dsh-memory-'))
  })

  afterEach(async () => {
    await rm(workspaceRoot, { recursive: true, force: true })
  })

  it('filters trivial prompts and slash commands while admitting real queries', () => {
    expect(isTrivialPrompt('')).toBe(true)
    expect(isTrivialPrompt('yes!')).toBe(true)
    expect(isTrivialPrompt('Thanks :)')).toBe(true)
    expect(isTrivialPrompt('/memory list')).toBe(true)
    expect(isTrivialPrompt('go')).toBe(true)
    expect(isTrivialPrompt('Fix the Windows symlink error in continuous-docs')).toBe(false)
  })

  it('rejects paths escaping the workspace root', () => {
    expect(() => resolveWithinWorkspace(workspaceRoot, '../memory.md')).toThrow(/escapes workspace root/)
    expect(() => resolveWithinWorkspace(workspaceRoot, '/etc/memory.md')).toThrow(/workspace-relative/)
  })

  it('upserts, round-trips, searches lexically, and forgets entries cleanly', async () => {
    expect(sanitizeMemoryId('Windows Hook 0xC0000022!')).toBe('windows-hook-0xc0000022')
    expect(await listEntries(workspaceRoot, '.agents/memory.md')).toEqual([])

    const e1 = await upsertEntry(
      workspaceRoot,
      '.agents/memory.md',
      {
        id: 'windows-git-hook-msys',
        tags: ['windows', 'git'],
        sessionId: 'sess-1',
        content: 'Git hooks fail on Windows with 0xC0000022; run pre-commit checks directly.',
      },
      10,
    )
    await upsertEntry(
      workspaceRoot,
      '.agents/memory.md',
      {
        id: 'main-checkout-branch',
        tags: ['git', 'worktree'],
        content: 'Main checkout is parked on claude/superagent-supervision-fixes.',
      },
      10,
    )

    const loaded = await listEntries(workspaceRoot, '.agents/memory.md')
    expect(loaded).toHaveLength(2)
    expect(parseMemoryFile(serializeMemoryFile(loaded))).toEqual(loaded)

    const matches = searchEntries(loaded, 'Why did git fail on windows with 0xC0000022?', 5)
    expect(matches[0]?.entry.id).toBe(e1.id)

    const block = formatPrefetchBlock(matches, 1_000)
    expect(block).toContain('[Memory recall:')
    expect(block).toContain('windows-git-hook-msys')

    expect(await forgetEntry(workspaceRoot, '.agents/memory.md', e1.id)).toBe(true)
    expect(await forgetEntry(workspaceRoot, '.agents/memory.md', e1.id)).toBe(false)
    expect((await listEntries(workspaceRoot, '.agents/memory.md')).map(e => e.id)).toEqual([
      'main-checkout-branch',
    ])
  })
})
