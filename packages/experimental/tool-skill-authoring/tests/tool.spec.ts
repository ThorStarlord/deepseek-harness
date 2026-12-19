import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { SkillStore, resolveSkillAuthoringOptions, type SkillProposalInput } from '../src/store.ts'
import { registerSkillAuthoringTools } from '../src/tool.ts'

const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

interface FakeTool {
  name: string
  description?: string
  parameters?: Record<string, unknown>
  execute: (args: unknown, exec: unknown) => Promise<string>
  presentCall?: (args: unknown) => unknown
  output?: { render: (args: unknown, value: unknown) => unknown }
}

interface ApprovalRequest {
  agent: unknown
  toolName: string
  callId?: string
  reason: string
  signal?: AbortSignal
}

interface HarnessOptions {
  existingSkills?: Array<{ name: string; provider: string }>
  workingDirectory?: boolean
  approval?: 'allowed-once' | 'rejected' | 'cancelled' | 'unavailable' | 'throw' | 'missing'
  activities?: Array<{ id: string; name?: string }>
  associations?: (id: string) => { sessionIds: readonly string[] }
  tools?: boolean
}

function document(name: string, body = 'Follow these steps.'): string {
  return `---\nname: ${name}\ndescription: Useful skill.\n---\n\n${body}\n`
}

function input(overrides: Partial<SkillProposalInput> = {}): SkillProposalInput {
  const name = overrides.name ?? 'alpha'
  return {
    action: 'create',
    name,
    content: document(name),
    rationale: 'The Session needed this procedure.',
    evidence: ['session event 7'],
    sourceSessionId: 'session-1',
    activityIds: ['activity-1'],
    ...overrides,
  }
}

function freshDirectory(): string {
  const directory = mkdtempSync(join(tmpdir(), 'dsh-skill-authoring-tool-'))
  roots.push(directory)
  return directory
}

function harness(options: HarnessOptions = {}) {
  const directory = freshDirectory()
  const store = new SkillStore(resolveSkillAuthoringOptions({ directory, watch: false }))
  const requests: ApprovalRequest[] = []
  const toolList = new Map<string, FakeTool>()
  const listOptions: unknown[] = []
  const tools = options.tools === false
    ? undefined
    : {
      register: (tool: FakeTool) => {
        toolList.set(tool.name, tool)
        return () => {}
      },
    }
  const approval = options.approval === 'missing'
    ? undefined
    : {
      request: async (request: ApprovalRequest) => {
        requests.push(request)
        if (options.approval === 'throw') throw new Error('approval transport offline')
        return options.approval ?? 'allowed-once'
      },
    }
  const workingDirectory = options.workingDirectory === false
    ? undefined
    : { ensure: async () => '/workspace' }
  const ctx = {
    effect: (register: () => unknown) => register(),
    get: (name: string) => {
      if (name === 'tools') return tools
      if (name === 'approval') return approval
      if (name === 'workingDirectory') return workingDirectory
      if (name === 'homeActivities') {
        return options.activities === undefined ? undefined : { list: () => options.activities }
      }
      if (name === 'homeActivityAssociations') {
        return options.associations === undefined ? undefined : { get: (id: string) => options.associations?.(id) }
      }
      return undefined
    },
    skills: {
      list: async (value: unknown) => {
        listOptions.push(value)
        return options.existingSkills ?? []
      },
    },
    logger: { warn: () => {} },
  }
  if (options.tools !== false) registerSkillAuthoringTools(ctx as never, store)
  return { directory, store, requests, toolList, listOptions, ctx }
}

const exec = (agent: unknown = { session: { id: 'caller' } }) => ({
  agent,
  callId: 'call-1',
  signal: new AbortController().signal,
})

function tool(harnessValue: ReturnType<typeof harness>, name: string): FakeTool {
  const found = harnessValue.toolList.get(name)
  if (found === undefined) throw new Error(`missing tool ${name}`)
  return found
}

async function createManaged(store: SkillStore, name = 'alpha'): Promise<void> {
  await store.accept(await store.propose(input({ name, content: document(name) })))
}

describe('skill authoring tools', () => {
  it('registers both tools with schemas and presenters', async () => {
    const h = harness()
    const manage = tool(h, 'skill_manage')
    const curation = tool(h, 'skill_curation')
    expect(manage.parameters).toMatchObject({
      type: 'object',
      required: ['action', 'name', 'rationale'],
      properties: { action: { type: 'string' } },
    })
    expect(manage.presentCall?.({ action: 'create', name: 'alpha', rationale: 'reason' })).toEqual({
      card: 'generic',
      title: 'Propose skill create',
      kind: 'edit',
      rawInput: { action: 'create', name: 'alpha', file_path: undefined },
    })
    expect(manage.output?.render({}, 'result')).toEqual([{ type: 'text', text: 'result' }])
    expect(curation.presentCall?.({})).toEqual({ card: 'generic', title: 'Inspect managed skill usage', kind: 'read' })
    expect(curation.output?.render({}, 'curation')).toEqual([{ type: 'text', text: 'curation' }])
  })

  it('requires tools, a caller, and the approval service before staging', async () => {
    expect(() => {
      registerSkillAuthoringTools({
        get: () => undefined,
      } as never, {} as never)
    }).toThrow(/tools service/)

    const noApproval = harness({ approval: 'missing' })
    await expect(tool(noApproval, 'skill_manage').execute({
      action: 'create',
      name: 'alpha',
      content: document('alpha'),
      rationale: 'reason',
    }, exec())).rejects.toMatchObject({ code: 'SKILL_APPROVAL_UNAVAILABLE' })

    const noAgent = harness()
    await expect(tool(noAgent, 'skill_manage').execute({
      action: 'create',
      name: 'alpha',
      content: document('alpha'),
      rationale: 'reason',
    }, { callId: 'call-1', signal: new AbortController().signal })).rejects.toMatchObject({ code: 'SKILL_CALLER_UNAVAILABLE' })
  })

  it('clips long approval previews and tolerates partial Activity services', async () => {
    const h = harness({
      approval: 'rejected',
      activities: [{ id: 'activity-1', name: 'Activity' }],
    })
    await tool(h, 'skill_manage').execute({
      action: 'create',
      name: 'alpha',
      content: document('alpha'),
      rationale: 'x'.repeat(600),
    }, exec())
    expect(h.requests[0]?.reason).toContain('x'.repeat(397) + '...')
    expect(h.requests[0]?.reason).not.toContain('Source Activities')
  })

  it('stages a create, asks the owner, and applies only allowed-once', async () => {
    const h = harness()
    const result = await tool(h, 'skill_manage').execute({
      action: 'create',
      name: 'alpha',
      content: document('alpha'),
      rationale: 'The Session learned a reusable procedure.',
      evidence: ['session event 7'],
    }, exec())
    expect(result).toContain('was accepted: create "alpha"')
    expect(result).toContain('The skill is active')
    expect(existsSync(join(h.directory, 'alpha', 'SKILL.md'))).toBe(true)
    expect(h.requests).toHaveLength(1)
    expect(h.requests[0]?.reason).toContain('Accept skill proposal')
    expect(h.requests[0]?.reason).toContain('Source Session: caller')
    expect(h.requests[0]?.reason).toContain('Evidence: session event 7')
    expect(h.requests[0]?.toolName).toBe('skill_manage')
  })

  it('records rejected, cancelled, unavailable, and failed approval outcomes', async () => {
    const rejected = harness({ approval: 'rejected' })
    const rejectedResult = await tool(rejected, 'skill_manage').execute({
      action: 'create',
      name: 'alpha',
      content: document('alpha'),
      rationale: 'reason',
    }, exec())
    expect(rejectedResult).toContain('was not accepted (owner approval outcome: rejected)')
    expect((await rejected.store.snapshot()).proposals).toMatchObject({
      [Object.keys((await rejected.store.snapshot()).proposals)[0] as string]: { status: 'rejected' },
    })

    for (const approval of ['cancelled', 'unavailable'] as const) {
      const h = harness({ approval })
      const result = await tool(h, 'skill_manage').execute({
        action: 'create',
        name: 'alpha',
        content: document('alpha'),
        rationale: 'reason',
      }, exec())
      expect(result).toContain(`owner approval outcome: ${approval}`)
      expect(Object.values((await h.store.snapshot()).proposals)[0]?.status).toBe('refused')
    }

    const failed = harness({ approval: 'throw' })
    await expect(tool(failed, 'skill_manage').execute({
      action: 'create',
      name: 'alpha',
      content: document('alpha'),
      rationale: 'reason',
    }, exec())).rejects.toMatchObject({ code: 'SKILL_APPROVAL_FAILED' })
    expect(Object.values((await failed.store.snapshot()).proposals)[0]?.status).toBe('refused')
  })

  it('preflights collisions and shadowed names before staging', async () => {
    const conflict = harness({ existingSkills: [{ name: 'alpha', provider: 'filesystem' }] })
    await expect(tool(conflict, 'skill_manage').execute({
      action: 'create',
      name: 'alpha',
      content: document('alpha'),
      rationale: 'reason',
    }, exec())).rejects.toMatchObject({ code: 'SKILL_NAME_CONFLICT' })
    expect((await conflict.store.snapshot()).proposals).toEqual({})

    const shadow = harness({ existingSkills: [{ name: 'alpha', provider: 'filesystem' }] })
    await createManaged(shadow.store)
    await expect(tool(shadow, 'skill_manage').execute({
      action: 'patch',
      name: 'alpha',
      file_path: 'SKILL.md',
      old_text: 'Follow these steps.',
      new_text: 'Use the checklist.',
      rationale: 'reason',
    }, exec())).rejects.toMatchObject({ code: 'SKILL_NAME_SHADOWED' })

    const remove = harness({ existingSkills: [{ name: 'alpha', provider: 'filesystem' }] })
    await createManaged(remove.store)
    await tool(remove, 'skill_manage').execute({
      action: 'remove',
      name: 'alpha',
      rationale: 'clean up the shadowed managed entry',
    }, exec())
    expect((await remove.store.snapshot()).skills.alpha?.status).toBe('removed')
  })

  it('tracks linked Activity origin and works without a working-directory service', async () => {
    const h = harness({
      workingDirectory: false,
      activities: [{ id: 'activity-1', name: 'Activity' }],
      associations: id => ({ sessionIds: id === 'activity-1' ? ['caller'] : [] }),
    })
    await tool(h, 'skill_manage').execute({
      action: 'create',
      name: 'alpha',
      content: document('alpha'),
      rationale: 'reason',
      evidence: ['source'],
    }, exec())
    expect((await h.store.snapshot()).skills.alpha?.createdByActivityIds).toEqual(['activity-1'])
    expect(h.requests[0]?.reason).toContain('Source Activities: activity-1')
    expect(h.listOptions[0]).not.toHaveProperty('cwd')
  })

  it('passes every supported action through approval and argument mapping', async () => {
    const h = harness()
    await createManaged(h.store)
    const manage = tool(h, 'skill_manage')

    await manage.execute({
      action: 'create',
      name: 'beta',
      content: document('beta'),
      rationale: 'new reusable skill',
      evidence: ['event'],
    }, exec())
    await manage.execute({
      action: 'patch',
      name: 'alpha',
      file_path: 'SKILL.md',
      old_text: 'Follow these steps.',
      new_text: 'Use the checklist.',
      replace_all: true,
      rationale: 'clarify the procedure',
    }, exec())
    await manage.execute({
      action: 'write_file',
      name: 'alpha',
      file_path: 'references/a.md',
      file_content: 'A\n',
      rationale: 'attach a reference',
    }, exec())
    await manage.execute({
      action: 'remove_file',
      name: 'alpha',
      file_path: 'references/a.md',
      rationale: 'remove the stale reference',
    }, exec())
    await manage.execute({
      action: 'deprecate',
      name: 'alpha',
      rationale: 'superseded by a newer procedure',
    }, exec())
    await manage.execute({
      action: 'remove',
      name: 'alpha',
      rationale: 'archive the deprecated skill',
    }, exec())

    expect(h.requests.map(request => request.reason)).toEqual(expect.arrayContaining([
      expect.stringContaining('Replace: Follow these steps.'),
      expect.stringContaining('Content: A'),
      expect.stringContaining('Target file: references/a.md'),
    ]))
    expect(h.requests.some(request => request.reason.includes('Evidence:'))).toBe(true)
    const state = await h.store.snapshot()
    expect(state.skills.alpha?.status).toBe('removed')
    expect(state.skills.beta?.status).toBe('active')
    expect(state.skills.beta?.history).toHaveLength(1)
    expect(readFileSync(join(h.directory, 'beta', 'SKILL.md'), 'utf8')).toContain('beta')
  })

  it('reports curated usage, origin, pending proposals, and unused skills', async () => {
    const h = harness({
      activities: [{ id: 'activity-1', name: 'Activity' }],
      associations: id => ({ sessionIds: id === 'activity-1' ? ['caller'] : [] }),
    })
    await createManaged(h.store, 'active')
    await h.store.recordUsage('active', 'session-2')
    await h.store.recordUsage('active', 'session-3')
    await createManaged(h.store, 'once')
    await h.store.recordUsage('once', 'session-2')
    await createManaged(h.store, 'unused')
    await createManaged(h.store, 'deprecated')
    await h.store.accept(await h.store.propose(input({ action: 'deprecate', content: undefined, name: 'deprecated' })))
    await createManaged(h.store, 'removed')
    await h.store.accept(await h.store.propose(input({ action: 'remove', content: undefined, name: 'removed' })))
    await h.store.propose(input({ name: 'pending-new', content: document('pending-new') }))

    const text = await tool(h, 'skill_curation').execute({}, exec())
    expect(text).toContain('Agent-managed skills in the isolated DSH root (5)')
    expect(text).toContain('- active [active]')
    expect(text).toContain('Usage: 2 loads, last used')
    expect(text).toContain('Usage: 1 load, last used')
    expect(text).toContain('Usage: never used')
    expect(text).toContain('- deprecated [deprecated]')
    expect(text).toContain('- removed [removed]')
    expect(text).toContain('Archived at:')
    expect(text).toContain('Pending proposals:')
    expect(text).toContain('Active skills with no recorded loads: unused')
    expect(text).toContain('Activities activity-1')

    const empty = harness()
    expect(await tool(empty, 'skill_curation').execute({}, exec())).toContain('No agent-managed skills')
  })

  it('formats synthetic snapshots with missing usage timestamps', async () => {
    const h = harness()
    const snapshot = {
      skills: {
        synthetic: {
          name: 'synthetic',
          status: 'active',
          createdAt: 't0',
          updatedAt: 't0',
          createdByProposalId: 'p0',
          createdBySessionId: 's0',
          createdByActivityIds: [],
          lastProposalId: 'p0',
          lastSessionId: 's0',
          lastActivityIds: [],
          usageCount: 1,
          history: [],
        },
      },
      proposals: {},
    }
    h.store.snapshot = async () => snapshot as never
    const text = await tool(h, 'skill_curation').execute({}, exec())
    expect(text).toContain('Usage: 1 load')
    expect(text).not.toContain('by s0')
  })
})
