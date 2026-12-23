import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

const control = vi.hoisted(() => ({
  stateFailure: false,
  rollbackFailure: false,
  rollbackActive: false,
}))

vi.mock('@deepseek-ai/dsh-atomic-write', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@deepseek-ai/dsh-atomic-write')>()
  return {
    ...actual,
    writeFileAtomic: async (...args: Parameters<typeof actual.writeFileAtomic>) => {
      const [path] = args
      if (control.stateFailure && path.endsWith('memory-state.json')) {
        control.stateFailure = false
        control.rollbackActive = true
        throw new Error('injected state write failure')
      }
      if (control.rollbackActive && control.rollbackFailure && path.endsWith('MEMORY.md')) {
        throw new Error('injected rollback write failure')
      }
      return actual.writeFileAtomic(...args)
    },
  }
})

const { MemoryStore, resolveMemoryStoreOptions } = await import('../src/store.ts')

const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
  control.stateFailure = false
  control.rollbackFailure = false
  control.rollbackActive = false
})

function createStore() {
  const directory = mkdtempSync(join(tmpdir(), 'dsh-superagent-memory-commit-'))
  roots.push(directory)
  return {
    directory,
    store: new MemoryStore(resolveMemoryStoreOptions({ directory, proposals: true })),
  }
}

function input() {
  return {
    target: 'memory' as const,
    scope: 'global' as const,
    action: 'add' as const,
    content: 'New note',
    rationale: 'The note should survive a failed commit.',
    sourceSessionId: 'session-1',
  }
}

function readIfPresent(path: string): string | undefined {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return undefined
  }
}

describe('superagent memory commit rollback', () => {
  it('removes a newly created target when a later commit write fails', async () => {
    const { directory, store } = createStore()
    const proposal = await store.propose(input())
    control.stateFailure = true
    await expect(store.accept(proposal)).rejects.toMatchObject({
      code: 'MEMORY_COMMIT_FAILED',
      message: expect.stringContaining('rolled back') as string,
    })
    expect(readIfPresent(join(directory, 'MEMORY.md'))).toBeUndefined()
    expect(readIfPresent(join(directory, 'memory-state.json'))).toBeUndefined()
  })

  it('restores a pre-existing target when a later commit write fails', async () => {
    const { directory, store } = createStore()
    writeFileSync(join(directory, 'MEMORY.md'), 'Existing owner note.\n', 'utf8')
    const proposal = await store.propose(input())
    control.stateFailure = true
    await expect(store.accept(proposal)).rejects.toMatchObject({ code: 'MEMORY_COMMIT_FAILED' })
    expect(readFileSync(join(directory, 'MEMORY.md'), 'utf8')).toBe('Existing owner note.\n')
  })

  it('reports an unrecoverable rollback failure and leaves the store for inspection', async () => {
    const { directory, store } = createStore()
    writeFileSync(join(directory, 'MEMORY.md'), 'Existing owner note.\n', 'utf8')
    const proposal = await store.propose(input())
    control.stateFailure = true
    control.rollbackFailure = true
    await expect(store.accept(proposal)).rejects.toMatchObject({
      code: 'MEMORY_COMMIT_FAILED',
      message: expect.stringContaining('rollback of') as string,
    })
    expect(readFileSync(join(directory, 'MEMORY.md'), 'utf8')).toContain('New note')
  })
})
