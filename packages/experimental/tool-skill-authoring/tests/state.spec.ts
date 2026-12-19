import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  SkillStore,
  resolveSkillAuthoringOptions,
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

type State = {
  version: unknown
  skills: Record<string, Record<string, unknown>>
  proposals: Record<string, Record<string, unknown>>
}

function skillOf(state: State): Record<string, unknown> {
  const skill = state.skills.alpha
  if (skill === undefined) throw new Error('expected alpha skill')
  return skill
}

function proposalOf(state: State, id: string): Record<string, unknown> {
  const proposal = state.proposals[id]
  if (proposal === undefined) throw new Error('expected proposal')
  return proposal
}

describe('skill authoring options and stored state', () => {
  it('uses DSH_HOME or the home directory for the default root', () => {
    const previous = process.env.DSH_HOME
    try {
      process.env.DSH_HOME = join(tmpdir(), 'dsh-default-root')
      expect(resolveSkillAuthoringOptions({}).directory).toBe(join(process.env.DSH_HOME, 'agent-skills'))
      delete process.env.DSH_HOME
      expect(resolveSkillAuthoringOptions({}).directory).toBe(join(homedir(), '.dsh', 'agent-skills'))
    } finally {
      if (previous === undefined) delete process.env.DSH_HOME
      else process.env.DSH_HOME = previous
    }
  })

  it('rejects corrupt skill and proposal records instead of trusting them', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'dsh-skill-authoring-state-'))
    roots.push(directory)
    const store = new SkillStore(resolveSkillAuthoringOptions({ directory, watch: false }))
    await store.accept(await store.propose(input()))
    await store.recordUsage('alpha', 'session-2')
    await store.propose(input({
      action: 'patch',
      content: undefined,
      oldText: 'Follow these steps.',
      newText: 'Run the checks.',
      replaceAll: true,
    }))
    const statePath = join(directory, '.superagent-state', 'state.json')
    const base = JSON.parse(readFileSync(statePath, 'utf8')) as State
    const proposalId = Object.keys(base.proposals).find(key => base.proposals[key]?.status === 'pending')
    if (proposalId === undefined) throw new Error('expected pending proposal')

    const cases: Array<[string, (state: State) => void]> = [
      ['root version', (state) => { state.version = 2 }],
      ['skills collection', (state) => { (state as { skills: unknown }).skills = [] }],
      ['proposals collection', (state) => { (state as { proposals: unknown }).proposals = [] }],
      ['skill record', (state) => { state.skills.alpha = null as never }],
      ['skill name mismatch', (state) => { skillOf(state).name = 'beta' }],
      ['skill status', (state) => { skillOf(state).status = 'paused' }],
      ['skill activity origin', (state) => { skillOf(state).createdByActivityIds = 'activity' }],
      ['skill usage count', (state) => { skillOf(state).usageCount = -1 }],
      ['skill required field', (state) => { delete skillOf(state).createdAt }],
      ['skill optional field', (state) => { skillOf(state).lastUsedAt = 7 }],
      ['history collection', (state) => { skillOf(state).history = {} }],
      ['history item', (state) => { (skillOf(state).history as unknown[])[0] = null }],
      ['history action', (state) => { ((skillOf(state).history as Array<Record<string, unknown>>)[0] as Record<string, unknown>).action = 'bogus' }],
      ['history activity origin', (state) => {
        ((skillOf(state).history as Array<Record<string, unknown>>)[0] as Record<string, unknown>).activityIds = 'activity'
      }],
      ['history required field', (state) => {
        delete ((skillOf(state).history as Array<Record<string, unknown>>)[0] as Record<string, unknown>).proposalId
      }],
      ['proposal record', (state) => { state.proposals[proposalId] = null as never }],
      ['proposal version', (state) => { proposalOf(state, proposalId).version = 2 }],
      ['proposal id mismatch', (state) => { proposalOf(state, proposalId).proposalId = 'other' }],
      ['proposal action', (state) => { proposalOf(state, proposalId).action = 'bogus' }],
      ['proposal status', (state) => { proposalOf(state, proposalId).status = 'paused' }],
      ['proposal evidence', (state) => { proposalOf(state, proposalId).evidence = 'event' }],
      ['proposal optional boolean', (state) => { proposalOf(state, proposalId).replaceAll = 'yes' }],
      ['proposal optional string', (state) => { proposalOf(state, proposalId).filePath = 5 }],
      ['proposal required field', (state) => { delete proposalOf(state, proposalId).rationale }],
    ]

    for (const [name, mutate] of cases) {
      const copy = structuredClone(base)
      mutate(copy)
      writeFileSync(statePath, JSON.stringify(copy), 'utf8')
      await expect(store.snapshot(), name).rejects.toMatchObject({ code: 'SKILL_STORE_CORRUPT' })
    }

    writeFileSync(statePath, JSON.stringify(base), 'utf8')
    rmSync(statePath)
    mkdirSync(statePath)
    await expect(store.snapshot()).rejects.toThrow()
  })

  it('handles skills without optional Activity origin', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'dsh-skill-authoring-state-'))
    roots.push(directory)
    const store = new SkillStore(resolveSkillAuthoringOptions({ directory, watch: false }))
    await store.accept(await store.propose({
      action: 'create',
      name: 'plain',
      content: document('plain'),
      rationale: 'reason',
      sourceSessionId: 'session-1',
    }))
    expect(await store.hiddenNames()).toEqual(new Set())
    expect(existsSync(join(directory, 'plain', 'SKILL.md'))).toBe(true)
  })
})
