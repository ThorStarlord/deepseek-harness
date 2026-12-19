import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

const control = vi.hoisted(() => ({
  stateFailure: false,
  rollbackFailure: false,
  rollbackActive: false,
  skillWriteFailure: false,
}))

vi.mock('@deepseek-ai/dsh-atomic-write', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@deepseek-ai/dsh-atomic-write')>()
  return {
    ...actual,
    writeFileAtomic: async (...args: Parameters<typeof actual.writeFileAtomic>) => {
      const [path] = args
      if (control.stateFailure && path.endsWith('state.json')) {
        control.stateFailure = false
        control.rollbackActive = true
        throw new Error('injected state write failure')
      }
      if (control.rollbackActive && control.rollbackFailure && (path.endsWith('SKILL.md') || path.endsWith('.md'))) {
        throw new Error('injected rollback write failure')
      }
      if (control.skillWriteFailure && !control.rollbackActive && path.endsWith('SKILL.md')) {
        control.skillWriteFailure = false
        throw new Error('injected create write failure')
      }
      return actual.writeFileAtomic(...args)
    },
  }
})

const { SkillStore, resolveSkillAuthoringOptions } = await import('../src/store.ts')

const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
  control.stateFailure = false
  control.rollbackFailure = false
  control.rollbackActive = false
  control.skillWriteFailure = false
})

function createStore() {
  const directory = mkdtempSync(join(tmpdir(), 'dsh-skill-authoring-commit-'))
  roots.push(directory)
  return {
    directory,
    store: new SkillStore(resolveSkillAuthoringOptions({ directory, watch: false })),
  }
}

function document(name: string, body = 'Follow these steps.'): string {
  return `---\nname: ${name}\ndescription: Useful skill.\n---\n\n${body}\n`
}

function input(overrides: Record<string, unknown> = {}) {
  return {
    action: 'create',
    name: 'alpha',
    content: document('alpha'),
    rationale: 'A durable change.',
    sourceSessionId: 'session-1',
    ...overrides,
  }
}

async function createSkill(store: InstanceType<typeof SkillStore>): Promise<void> {
  await store.accept(await store.propose(input() as never))
}

describe('skill authoring commit rollback', () => {
  it('removes a newly created skill when the SKILL.md write fails', async () => {
    const { directory, store } = createStore()
    const proposal = await store.propose(input() as never)
    control.skillWriteFailure = true
    await expect(store.accept(proposal)).rejects.toMatchObject({ code: 'SKILL_COMMIT_FAILED' })
    expect(existsSync(join(directory, 'alpha'))).toBe(false)
  })

  it('removes a newly created skill when the state write fails', async () => {
    const { directory, store } = createStore()
    const proposal = await store.propose(input() as never)
    control.stateFailure = true
    await expect(store.accept(proposal)).rejects.toMatchObject({
      code: 'SKILL_COMMIT_FAILED',
      message: expect.stringContaining('rolled back') as string,
    })
    expect(existsSync(join(directory, 'alpha'))).toBe(false)
  })

  it('restores an existing SKILL.md when the state write fails', async () => {
    const { directory, store } = createStore()
    await createSkill(store)
    const proposal = await store.propose(input({
      action: 'patch',
      content: undefined,
      oldText: 'Follow these steps.',
      newText: 'Run the checks.',
    }) as never)
    control.stateFailure = true
    await expect(store.accept(proposal)).rejects.toMatchObject({ code: 'SKILL_COMMIT_FAILED' })
    expect(readFileSync(join(directory, 'alpha', 'SKILL.md'), 'utf8')).toBe(document('alpha'))
  })

  it('removes a new supporting file and restores an existing supporting file on state failure', async () => {
    const first = createStore()
    await createSkill(first.store)
    const add = await first.store.propose(input({
      action: 'write_file',
      content: undefined,
      filePath: 'references/a.md',
      fileContent: 'A\n',
    }) as never)
    control.stateFailure = true
    await expect(first.store.accept(add)).rejects.toMatchObject({ code: 'SKILL_COMMIT_FAILED' })
    expect(existsSync(join(first.directory, 'alpha', 'references', 'a.md'))).toBe(false)

    const second = createStore()
    await createSkill(second.store)
    await second.store.accept(await second.store.propose(input({
      action: 'write_file',
      content: undefined,
      filePath: 'references/a.md',
      fileContent: 'A\n',
    }) as never))
    const remove = await second.store.propose(input({
      action: 'remove_file',
      content: undefined,
      filePath: 'references/a.md',
    }) as never)
    control.stateFailure = true
    await expect(second.store.accept(remove)).rejects.toMatchObject({ code: 'SKILL_COMMIT_FAILED' })
    expect(readFileSync(join(second.directory, 'alpha', 'references', 'a.md'), 'utf8')).toBe('A\n')
  })

  it('restores an archived skill when the state write fails', async () => {
    const { directory, store } = createStore()
    await createSkill(store)
    const proposal = await store.propose(input({ action: 'remove', content: undefined }) as never)
    control.stateFailure = true
    await expect(store.accept(proposal)).rejects.toMatchObject({ code: 'SKILL_COMMIT_FAILED' })
    expect(existsSync(join(directory, 'alpha', 'SKILL.md'))).toBe(true)
  })

  it('contains a deprecation state failure without filesystem rollback', async () => {
    const { directory, store } = createStore()
    await createSkill(store)
    const proposal = await store.propose(input({ action: 'deprecate', content: undefined }) as never)
    control.stateFailure = true
    await expect(store.accept(proposal)).rejects.toMatchObject({ code: 'SKILL_COMMIT_FAILED' })
    expect(existsSync(join(directory, 'alpha', 'SKILL.md'))).toBe(true)
  })

  it('reports an unrecoverable rollback failure', async () => {
    const { directory, store } = createStore()
    await createSkill(store)
    const proposal = await store.propose(input({
      action: 'patch',
      content: undefined,
      oldText: 'Follow these steps.',
      newText: 'Run the checks.',
    }) as never)
    control.stateFailure = true
    control.rollbackFailure = true
    await expect(store.accept(proposal)).rejects.toMatchObject({
      code: 'SKILL_COMMIT_FAILED',
      message: expect.stringContaining('rollback also failed') as string,
    })
    expect(readFileSync(join(directory, 'alpha', 'SKILL.md'), 'utf8')).toContain('Run the checks.')
  })
})
