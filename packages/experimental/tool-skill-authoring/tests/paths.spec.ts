import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  SkillStore,
  resolveSkillAuthoringOptions,
  skillProposalDigest,
  type SkillProposalInput,
} from '../src/store.ts'

const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function document(name: string): string {
  return `---\nname: ${name}\ndescription: Useful skill.\n---\n\nFollow these steps.\n`
}

function input(overrides: Partial<SkillProposalInput> = {}): SkillProposalInput {
  const action = overrides.action ?? 'create'
  const name = overrides.name ?? 'alpha'
  return {
    action,
    name,
    ...action === 'create' ? { content: document(name) } : {},
    rationale: 'The Session needed this procedure.',
    sourceSessionId: 'session-1',
    activityIds: ['activity-1'],
    ...overrides,
  }
}

function createStore() {
  const directory = mkdtempSync(join(tmpdir(), 'dsh-skill-authoring-paths-'))
  roots.push(directory)
  return { directory, store: new SkillStore(resolveSkillAuthoringOptions({ directory, watch: false })) }
}

async function acceptedCreate(store: SkillStore): Promise<void> {
  await store.accept(await store.propose(input()))
}

function symlinkDirectory(target: string, link: string): void {
  symlinkSync(target, link, process.platform === 'win32' ? 'junction' : 'dir')
}

describe('isolated managed skill paths', () => {
  it('rejects symlinked parents and symlinked trees', async () => {
    const { directory, store } = createStore()
    await acceptedCreate(store)
    mkdirSync(join(directory, 'alpha', 'references'), { recursive: true })
    mkdirSync(join(directory, 'outside'), { recursive: true })
    symlinkDirectory(join(directory, 'outside'), join(directory, 'alpha', 'references', 'link'))
    await expect(store.propose(input({
      action: 'write_file',
      content: undefined,
      filePath: 'references/link/file.md',
      fileContent: 'x',
    }))).rejects.toMatchObject({ code: 'SKILL_UNSAFE_PATH' })
    await expect(store.propose(input({ action: 'remove', content: undefined }))).rejects.toMatchObject({ code: 'SKILL_UNSAFE_PATH' })
  })

  it('rejects a directory target and a non-directory parent', async () => {
    const { directory, store } = createStore()
    await acceptedCreate(store)
    mkdirSync(join(directory, 'alpha', 'references', 'dir'), { recursive: true })
    await expect(store.propose(input({
      action: 'write_file',
      content: undefined,
      filePath: 'references/dir',
      fileContent: 'x',
    }))).rejects.toMatchObject({ code: 'SKILL_UNSAFE_PATH' })
    writeFileSync(join(directory, 'alpha', 'references', 'not-directory'), 'x', 'utf8')
    await expect(store.propose(input({
      action: 'write_file',
      content: undefined,
      filePath: 'references/not-directory/file.md',
      fileContent: 'x',
    }))).rejects.toMatchObject({ code: 'SKILL_UNSAFE_PATH' })
  })

  it('rejects a skill path replaced by a file', async () => {
    const { directory, store } = createStore()
    await acceptedCreate(store)
    rmSync(join(directory, 'alpha'), { recursive: true, force: true })
    writeFileSync(join(directory, 'alpha'), 'not a directory', 'utf8')
    await expect(store.propose(input({
      action: 'patch',
      content: undefined,
      oldText: 'Follow these steps.',
      newText: 'Run.',
    }))).rejects.toMatchObject({ code: 'SKILL_UNSAFE_PATH' })
  })

  it('rejects tampered proposals with missing target or content fields', async () => {
    const { directory, store } = createStore()
    await acceptedCreate(store)
    const statePath = join(directory, '.superagent-state', 'state.json')
    const tamper = async (
      proposalId: string,
      mutate: (stored: Record<string, unknown>) => void,
    ) => {
      const state = JSON.parse(readFileSync(statePath, 'utf8')) as {
        proposals: Record<string, Record<string, unknown>>
      }
      const stored = state.proposals[proposalId]
      if (stored === undefined) throw new Error('expected stored proposal')
      mutate(stored)
      stored.digest = skillProposalDigest(stored as never)
      writeFileSync(statePath, JSON.stringify(state), 'utf8')
      await expect(store.accept(stored as never)).rejects.toMatchObject({ code: 'SKILL_FILE_CONFLICT' })
    }

    const patch = await store.propose(input({
      action: 'patch',
      content: undefined,
      oldText: 'Follow these steps.',
      newText: 'Run.',
    }))
    await tamper(patch.proposalId, (stored) => { delete stored.filePath })

    const noContent = await store.propose(input({
      action: 'patch',
      content: undefined,
      oldText: 'Follow these steps.',
      newText: 'Run.',
    }))
    await tamper(noContent.proposalId, (stored) => { delete stored.content })

    const create = await store.propose(input({ name: 'beta' }))
    await tamper(create.proposalId, (stored) => { delete stored.content })
  })

  it('rejects a tampered proposal whose target escapes the root', async () => {
    const { directory, store } = createStore()
    await acceptedCreate(store)
    const staged = await store.propose(input({
      action: 'patch',
      content: undefined,
      oldText: 'Follow these steps.',
      newText: 'Run.',
    }))
    const statePath = join(directory, '.superagent-state', 'state.json')
    const state = JSON.parse(readFileSync(statePath, 'utf8')) as {
      proposals: Record<string, Record<string, unknown>>
    }
    const stored = state.proposals[staged.proposalId]
    if (stored === undefined) throw new Error('expected stored proposal')
    stored.filePath = '../../escape'
    stored.digest = skillProposalDigest(stored as never)
    writeFileSync(statePath, JSON.stringify(state), 'utf8')
    await expect(store.accept(stored as never)).rejects.toMatchObject({ code: 'SKILL_UNSAFE_PATH' })
  })
})
