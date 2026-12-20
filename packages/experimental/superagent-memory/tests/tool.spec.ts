import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { apply } from '@deepseek-ai/dsh-superagent-memory'

const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

interface FakeTool {
  name?: string
  description?: string
  parameters?: Record<string, unknown>
  execute: (args: unknown, exec: unknown) => Promise<string>
  presentCall?: (args: unknown) => unknown
  output?: { render: (args: unknown, value: unknown) => unknown }
}

interface FakeSection {
  text: (assembly: { agent?: { session: { id: string } } }) => string
}

interface FakeApprovalRequest {
  agent: { session: { id: string } }
  toolName: string
  callId?: string
  reason?: string
  signal?: AbortSignal
}

interface FakeActivity {
  id: string
  name?: string
}

interface HarnessOptions {
  proposals?: boolean
  outcome?: 'allowed-once' | 'rejected' | 'cancelled' | 'unavailable'
  approve?: (request: FakeApprovalRequest) => Promise<'allowed-once' | 'rejected' | 'cancelled' | 'unavailable'>
  approval?: boolean
  activities?: readonly FakeActivity[]
  associations?: (activityId: string) => { sessionIds: readonly string[] }
  tools?: boolean
}

function freshDirectory(): string {
  const directory = mkdtempSync(join(tmpdir(), 'dsh-superagent-memory-tool-'))
  roots.push(directory)
  return directory
}

function harness(directory: string, options: HarnessOptions = {}) {
  const session = { id: 'caller' }
  const requests: FakeApprovalRequest[] = []
  let section: FakeSection | undefined
  let tool: FakeTool | undefined
  const approval = options.approval === false
    ? undefined
    : {
      request: async (request: FakeApprovalRequest) => {
        requests.push(request)
        return options.approve?.(request) ?? options.outcome ?? 'allowed-once'
      },
    }
  const tools = options.tools === false
    ? undefined
    : {
      register: (definition: FakeTool) => {
        tool = definition
        return () => {}
      },
    }
  const ctx = {
    effect: (register: () => unknown) => register(),
    provide: () => () => {},
    get: (name: string) => {
      if (name === 'tools') return tools
      if (name === 'approval') return approval
      if (name === 'homeActivities') {
        return options.activities === undefined
          ? undefined
          : {
            list: () => options.activities,
            get: (id: string) => options.activities?.find(activity => activity.id === id),
          }
      }
      if (name === 'homeActivityAssociations') {
        return options.associations === undefined
          ? undefined
          : { get: (id: string) => options.associations?.(id) }
      }
      return undefined
    },
    logger: { warn: () => {} },
    systemPrompt: {
      section: (value: FakeSection) => {
        section = value
        return () => {}
      },
    },
  }
  apply(ctx as never, {
    directory,
    proposals: options.proposals ?? true,
  })
  return {
    session,
    requests,
    section: () => section,
    tool: () => tool,
  }
}

const exec = (session: { id: string }, sourceEventSeq: number | undefined = 11) => ({
  agent: { session },
  callId: 'call-1',
  sourceEventSeq,
  signal: new AbortController().signal,
}) as never

function read(path: string): string | undefined {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return undefined
  }
}

function proposalLog(directory: string): Array<Record<string, unknown>> {
  const text = read(join(directory, 'memory-proposals.jsonl'))
  if (text === undefined) return []
  return text.split('\n').filter(line => line.trim() !== '').map(line => JSON.parse(line) as Record<string, unknown>)
}

function entryId(text: string, content: string): string {
  const escaped = content.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
  const match = new RegExp(`\\[([^\\]]+)\\] ${escaped}`, 'u').exec(text)
  if (match?.[1] === undefined) throw new Error(`no rendered id for ${content}`)
  return match[1]
}

function addArgs(overrides: Record<string, unknown> = {}) {
  return {
    target: 'memory',
    scope: 'global',
    action: 'add',
    content: 'New fact',
    rationale: 'The owner should retain this fact.',
    evidence: ['session event 11'],
    ...overrides,
  }
}

describe('memory proposal tool', () => {
  it('registers the proposal tool only when enabled and exposes its presentation', () => {
    const disabled = harness(freshDirectory(), { proposals: false })
    expect(disabled.tool()).toBeUndefined()
    const enabled = harness(freshDirectory())
    const tool = enabled.tool()
    expect(tool?.name).toBe('memory_propose')
    expect(tool?.description).toContain('owner for approval')
    expect(tool?.parameters).toMatchObject({
      type: 'object',
      properties: {
        target: { enum: ['memory', 'user'] },
        scope: { enum: ['global', 'activity'] },
        action: { enum: ['add', 'patch', 'supersede'] },
      },
      required: ['target', 'scope', 'action', 'content', 'rationale'],
    })
    expect(tool?.presentCall?.(addArgs())).toMatchObject({
      card: 'generic',
      title: 'Propose memory change',
      kind: 'edit',
    })
    expect(tool?.output?.render(addArgs(), 'accepted')).toEqual([{ type: 'text', text: 'accepted' }])
  })

  it('stages an add, requires approval, and keeps the current Session snapshot frozen', async () => {
    const directory = freshDirectory()
    writeFileSync(join(directory, 'MEMORY.md'), 'Existing fact\n', 'utf8')
    const { session, requests, section, tool } = harness(directory)
    const before = section()?.text({ agent: { session } })
    expect(before).toContain('Existing fact')
    const result = await tool()?.execute(addArgs(), exec(session))
    expect(result).toContain('was accepted into global MEMORY.md')
    expect(read(join(directory, 'MEMORY.md'))).toContain('New fact')
    expect(requests).toHaveLength(1)
    expect(requests[0]).toMatchObject({
      agent: { session },
      toolName: 'memory_propose',
      callId: 'call-1',
    })
    expect(requests[0]?.reason).toContain('Accept memory proposal')
    expect(requests[0]?.reason).toContain('New fact')
    expect(section()?.text({ agent: { session } })).toBe(before)
    const future = section()?.text({ agent: { session: { id: 'future-session' } } })
    expect(future).toContain('New fact')
  })

  it('records a refusal for every non-allowing approval outcome and leaves accepted memory unchanged', async () => {
    for (const outcome of ['rejected', 'cancelled', 'unavailable'] as const) {
      const directory = freshDirectory()
      const { session, tool } = harness(directory, { outcome })
      const result = await tool()?.execute(addArgs(), exec(session))
      expect(result).toContain('was not accepted')
      expect(result).toContain(outcome)
      expect(read(join(directory, 'MEMORY.md'))).toBeUndefined()
      expect(proposalLog(directory).at(-1)).toMatchObject({
        kind: 'decision',
        decision: outcome === 'rejected' ? 'rejected' : 'refused',
        outcome,
      })
    }
  })

  it('reports an approval transport failure and closes the proposal as refused', async () => {
    const directory = freshDirectory()
    const { session, tool } = harness(directory, {
      approve: async () => {
        throw new Error('approval transport failed')
      },
    })
    await expect(tool()?.execute(addArgs(), exec(session))).rejects.toMatchObject({
      code: 'MEMORY_APPROVAL_FAILED',
    })
    expect(read(join(directory, 'MEMORY.md'))).toBeUndefined()
    expect(proposalLog(directory).at(-1)).toMatchObject({
      kind: 'decision',
      decision: 'refused',
      outcome: 'unavailable',
    })
  })

  it('requires an agent caller, a tools service, an approval service, and Activity linkage where applicable', async () => {
    const directory = freshDirectory()
    const noApproval = harness(directory, { approval: false })
    await expect(noApproval.tool()?.execute(addArgs(), exec(noApproval.session)))
      .rejects.toMatchObject({ code: 'MEMORY_APPROVAL_UNAVAILABLE' })
    await expect(noApproval.tool()?.execute(addArgs(), { signal: new AbortController().signal }))
      .rejects.toMatchObject({ code: 'MEMORY_CALLER_UNAVAILABLE' })
    expect(() => harness(freshDirectory(), { tools: false })).toThrow(expect.objectContaining({
      code: 'MEMORY_TOOLS_UNAVAILABLE',
    }))

    const activityId = '11111111-1111-4111-8111-111111111111'
    const noServices = harness(directory)
    await expect(noServices.tool()?.execute(addArgs({
      scope: 'activity',
      activity_id: activityId,
    }), exec(noServices.session))).rejects.toMatchObject({ code: 'MEMORY_ACTIVITY_UNAVAILABLE' })

    const unknown = harness(directory, {
      activities: [],
      associations: () => ({ sessionIds: ['caller'] }),
    })
    await expect(unknown.tool()?.execute(addArgs({
      scope: 'activity',
      activity_id: activityId,
    }), exec(unknown.session))).rejects.toMatchObject({ code: 'MEMORY_ACTIVITY_UNKNOWN' })

    const unlinked = harness(directory, {
      activities: [{ id: activityId, name: 'Playtest' }],
      associations: () => ({ sessionIds: ['someone-else'] }),
    })
    await expect(unlinked.tool()?.execute(addArgs({
      scope: 'activity',
      activity_id: activityId,
    }), exec(unlinked.session))).rejects.toMatchObject({ code: 'MEMORY_ACTIVITY_NOT_LINKED' })
  })

  it('accepts an Activity memory proposal with Activity origin and rejects malformed proposal args', async () => {
    const directory = freshDirectory()
    const activityId = '11111111-1111-4111-8111-111111111111'
    const { session, requests, section, tool } = harness(directory, {
      activities: [{ id: activityId, name: 'Playtest' }],
      associations: () => ({ sessionIds: ['caller', 'future-session'] }),
    })
    const result = await tool()?.execute(addArgs({
      scope: 'activity',
      activity_id: activityId,
      content: 'Activity fact',
      evidence: [],
    }), exec(session, undefined))
    expect(result).toContain('was accepted into Activity MEMORY.md (Playtest)')
    expect(read(join(directory, 'activities', activityId, 'MEMORY.md'))).toContain('Activity fact')
    expect(requests[0]?.reason).toContain('Activity MEMORY.md (Playtest)')
    expect(requests[0]?.reason).not.toContain('Evidence:')
    const future = section()?.text({ agent: { session: { id: 'future-session' } } })
    expect(future).toContain('Activity fact')

    const badArgs = [
      addArgs({ scope: 'activity' }),
      addArgs({ scope: 'activity', activity_id: activityId, target: 'user' }),
      addArgs({ activity_id: activityId }),
      addArgs({ entry_id: 'entry-1' }),
      addArgs({ action: 'patch', entry_id: 'entry-1' }),
      addArgs({ action: 'supersede', entry_id: 'entry-1', old_text: 'old' }),
    ]
    for (const args of badArgs) {
      await expect(tool()?.execute(args, exec(session))).rejects.toMatchObject({ code: 'MEMORY_INVALID_ARGS' })
    }
  })

  it('uses the Activity id when an Activity has no display name', async () => {
    const directory = freshDirectory()
    const activityId = '22222222-2222-4222-8222-222222222222'
    const { session, requests, tool } = harness(directory, {
      activities: [{ id: activityId }],
      associations: () => ({ sessionIds: ['caller'] }),
    })
    const result = await tool()?.execute(addArgs({
      scope: 'activity',
      activity_id: activityId,
      content: 'Anonymous Activity fact',
    }), exec(session))
    expect(result).toContain(`Activity MEMORY.md (${activityId})`)
    expect(requests[0]?.reason).toContain(`Activity MEMORY.md (${activityId})`)
  })

  it('supports patch reasons, global USER.md acceptance, and explicit entry ids', async () => {
    const directory = freshDirectory()
    writeFileSync(join(directory, 'MEMORY.md'), 'Old fact\n', 'utf8')
    const { session, requests, section, tool } = harness(directory)
    const before = section()?.text({ agent: { session } })
    const id = entryId(before ?? '', 'Old fact')
    const patched = await tool()?.execute(addArgs({
      action: 'patch',
      entry_id: id,
      old_text: 'Old',
      content: 'New',
      rationale: 'Correct the retained fact.',
    }), exec(session))
    expect(patched).toContain(`as ${id}`)
    expect(read(join(directory, 'MEMORY.md'))).toContain('New fact')
    expect(requests[0]?.reason).toContain('Replace: Old')
    expect(requests[0]?.reason).toContain('With: New')

    const user = await tool()?.execute(addArgs({
      target: 'user',
      content: 'Prefers concise evidence.',
      evidence: [],
    }), exec(session))
    expect(user).toContain('was accepted into global USER.md')
    expect(read(join(directory, 'USER.md'))).toContain('Prefers concise evidence.')

    const long = 'L'.repeat(700)
    await tool()?.execute(addArgs({ content: long, evidence: [] }), exec(session))
    expect(requests.at(-1)?.reason).toContain('...')

    const noEvidenceOrSeq = {
      target: 'memory',
      scope: 'global',
      action: 'add',
      content: 'No evidence fact',
      rationale: 'The fact needs no extra evidence field.',
    }
    await tool()?.execute(noEvidenceOrSeq, {
      agent: { session },
      callId: 'call-2',
      signal: new AbortController().signal,
    })
    expect(requests.at(-1)?.reason).not.toContain('Evidence:')
    const proposal = proposalLog(directory).filter(record => record.kind === 'proposal').at(-1)
    expect(proposal).not.toHaveProperty('sourceEventSeq')
    expect(proposal).not.toHaveProperty('activityId')
  })
})
