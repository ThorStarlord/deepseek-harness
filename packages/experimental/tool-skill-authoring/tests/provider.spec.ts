import { describe, expect, it, vi } from 'vitest'
import type { FileSystemSkillProvider } from '@deepseek-ai/dsh-skill-filesystem'
import type { SkillStore } from '../src/store.ts'
import { ManagedSkillProvider } from '../src/provider.ts'

function candidate(name: string) {
  return { name, description: `${name} description`, source: 'custom', provider: 'agent-skills', rank: 300, locator: {} } as never
}

describe('managed skill provider', () => {
  it('filters hidden names and maps source and rank', async () => {
    const get = vi.fn(async () => ({ name: 'visible', content: 'body' }))
    const base = {
      name: 'agent-skills',
      list: vi.fn(async () => [candidate('visible'), candidate('hidden')]),
      get,
    } as never as FileSystemSkillProvider
    const store = { hiddenNames: vi.fn(async () => new Set(['hidden'])) } as never as SkillStore
    const provider = new ManagedSkillProvider(base, store)
    const listed = await provider.list({ cwd: '/workspace' })
    expect(listed).toEqual([
      expect.objectContaining({ name: 'visible', source: 'agent-managed', rank: 700 }),
    ])
    expect(await provider.get(candidate('visible'), { cwd: '/workspace' })).toEqual({ name: 'visible', content: 'body' })
    expect(get).toHaveBeenCalledWith(expect.objectContaining({ name: 'visible' }), { cwd: '/workspace' })
  })

  it('preserves incomplete observations', async () => {
    const observation = { candidates: [candidate('visible')], complete: false }
    const base = { name: 'agent-skills', list: vi.fn(async () => observation), get: vi.fn() } as never as FileSystemSkillProvider
    const store = { hiddenNames: vi.fn(async () => new Set()) } as never as SkillStore
    const provider = new ManagedSkillProvider(base, store)
    const listed = await provider.list({ cwd: '/workspace' })
    expect(listed).toEqual({ candidates: [expect.objectContaining({ name: 'visible', source: 'agent-managed' })], complete: false })
  })
})
