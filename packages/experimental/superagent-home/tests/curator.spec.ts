import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import type { Agent, AgentHandle } from '@deepseek-ai/dsh-agent'
import {
  provideWorkingDirectoryFixture,
  mountAgentLoopTestDependencies,
  mountAgentLoopTestHarness,
} from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { CommandDefinition } from '@deepseek-ai/dsh-commands'
import {
  LlmAdapter,
  createToolResultMessage,
  createUserMessage,
  type GenerateOptions,
  type StreamChunk,
  type ToolCallId,
} from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import SkillRegistry from '@deepseek-ai/dsh-skill'
import * as SuperagentMemory from '@deepseek-ai/dsh-superagent-memory'
import * as SkillAuthoring from '@deepseek-ai/dsh-tool-skill-authoring'
import { SkillStore, resolveSkillAuthoringOptions } from '@deepseek-ai/dsh-tool-skill-authoring/src/store.ts'
import type { MemoryProposalService } from '@deepseek-ai/dsh-superagent-memory'
import type { SkillProposalService } from '@deepseek-ai/dsh-tool-skill-authoring'
import * as Curator from '../src/curator.ts'

const roots: string[] = []
const contexts: Context[] = []

afterEach(async () => {
  vi.restoreAllMocks()
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function textResponse(text: string, inputTokens = 100, outputTokens = 20): StreamChunk[] {
  return [
    { type: 'block-start', index: 0, blockType: 'text' },
    { type: 'text-delta', index: 0, text },
    { type: 'block-end', index: 0, block: { type: 'text', text } },
    { type: 'usage', usage: { inputTokens, outputTokens } },
    { type: 'finish', reason: { kind: 'stop' } },
  ]
}

function reasoningTextResponse(text: string, inputTokens = 100, outputTokens = 20): StreamChunk[] {
  return [
    { type: 'block-start', index: 0, blockType: 'reasoning' },
    { type: 'reasoning-delta', index: 0, text: 'brief consideration' },
    { type: 'block-end', index: 0, block: { type: 'reasoning', text: 'brief consideration' } },
    { type: 'block-start', index: 1, blockType: 'text' },
    { type: 'text-delta', index: 1, text },
    { type: 'block-end', index: 1, block: { type: 'text', text } },
    { type: 'usage', usage: { inputTokens, outputTokens } },
    { type: 'finish', reason: { kind: 'stop' } },
  ]
}

function noUsageTextResponse(text: string): StreamChunk[] {
  return [
    { type: 'block-start', index: 0, blockType: 'text' },
    { type: 'text-delta', index: 0, text },
    { type: 'block-end', index: 0, block: { type: 'text', text } },
    { type: 'finish', reason: { kind: 'stop' } },
  ]
}

function toolResponse(calls: readonly { id: string; name: string; args: object }[], inputTokens = 100, outputTokens = 20): StreamChunk[] {
  const chunks: StreamChunk[] = []
  calls.forEach((call, index) => {
    const id = brandString<ToolCallId>(call.id)
    const json = JSON.stringify(call.args)
    chunks.push(
      { type: 'block-start', index, blockType: 'tool-call' },
      { type: 'tool-call-delta', index, id, name: call.name, argumentsDelta: json },
      { type: 'block-end', index, block: { type: 'tool-call', id, name: call.name, arguments: json } },
    )
  })
  chunks.push(
    { type: 'usage', usage: { inputTokens, outputTokens } },
    { type: 'finish', reason: { kind: 'tool-calls' } },
  )
  return chunks
}

class RecordingAdapter extends LlmAdapter {
  readonly requests: GenerateOptions[] = []

  constructor(private readonly script: StreamChunk[][]) {
    super()
  }

  override async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.requests.push(options)
    const response = this.script.shift()
    if (response === undefined) throw new Error('curator test adapter script exhausted')
    for (const chunk of response) yield chunk
  }
}

interface HarnessOptions {
  readonly script?: StreamChunk[][]
  readonly config?: Curator.Config
  readonly rawConfig?: Curator.Config
  readonly sourcePreset?: string
  readonly withStores?: boolean
  readonly withCurator?: boolean
  readonly withCommands?: boolean
  readonly sourceRoute?: { provider: string; model: string } | null
  readonly measureTokens?: number
  readonly seedMemory?: string | false
  readonly stubBudget?: {
    authorize: (sessionId: string, limitTokens: number) => Promise<unknown>
    status: (sessionId: string) => Promise<unknown>
    release: (sessionId: string) => void
  }
  readonly stubPorts?: {
    memory?: Partial<MemoryProposalService>
    skill?: Partial<SkillProposalService>
  }
}

interface Harness {
  readonly ctx: Context
  readonly adapter: RecordingAdapter
  readonly root: string
  readonly memories: string
  readonly skills: string
  readonly command: () => CommandDefinition | undefined
  readonly tables: Map<string, Map<string, unknown>>
  readonly source: AgentHandle
  readonly measureCalls: () => number
  readonly errors: unknown[]
  createSource(id: string, preset?: string): Promise<AgentHandle>
}

async function harness(options: HarnessOptions = {}): Promise<Harness> {
  const root = mkdtempSync(join(tmpdir(), 'dsh-superagent-curator-'))
  roots.push(root)
  const memories = join(root, 'memories')
  const skills = join(root, 'agent-skills')
  mkdirSync(memories, { recursive: true })
  mkdirSync(skills, { recursive: true })
  if (options.seedMemory !== false) writeFileSync(join(memories, 'MEMORY.md'), options.seedMemory ?? 'Seed memory.\n', 'utf8')
  const ctx = new Context()
  contexts.push(ctx)
  provideWorkingDirectoryFixture(ctx, root)
  await mountAgentLoopTestDependencies(ctx)
  await mountAgentLoopTestHarness(ctx)
  await ctx.plugin(SkillRegistry)
  const adapter = new RecordingAdapter(options.script ?? [])
  ctx.llm.registerAdapter(['fixture'], adapter)
  let measureCalls = 0
  const errors: unknown[] = []
  ctx.on('agent/error', ({ error }) => { errors.push(error) })
  const tables = new Map<string, Map<string, unknown>>()
  const tableFor = (name: string): Map<string, unknown> => {
    let table = tables.get(name)
    if (table === undefined) {
      table = new Map()
      tables.set(name, table)
    }
    return table
  }
  ctx.provide('tokenMeter', {
    measure: () => {
      measureCalls += 1
      return { totalTokens: options.measureTokens ?? 600 }
    },
  } as never)
  ctx.provide('storageDomain', {
    async open(domain: { name: string }) {
      const data = tableFor(domain.name)
      return {
        table: () => ({
          get: async (key: string) => data.get(key),
          put: async (key: string, value: unknown) => { data.set(key, value) },
          delete: async (key: string) => { data.delete(key) },
          entries: async () => [...data.entries()],
        }),
        close: async () => {},
      }
    },
  } as never)
  let command: CommandDefinition | undefined
  if (options.withCommands !== false) {
    ctx.provide('commands', {
      register: (definition: CommandDefinition) => {
        command = definition
        return () => {}
      },
    } as never)
  }
  if (options.withStores !== false) {
    await ctx.plugin(SuperagentMemory, { directory: memories, proposals: true })
    await ctx.plugin(SkillAuthoring, { directory: skills, watch: false })
  }
  if (options.stubPorts?.memory !== undefined || options.stubPorts?.skill !== undefined) {
    if (options.stubPorts.memory !== undefined) ctx.provide('superagentMemoryProposals', options.stubPorts.memory as never)
    if (options.stubPorts.skill !== undefined) ctx.provide('superagentSkillProposals', options.stubPorts.skill as never)
  }
  if (options.stubBudget !== undefined) ctx.provide('defaultSessionExpenditure', options.stubBudget as never)
  if (options.withCurator !== false) {
    await ctx.plugin(Curator, options.rawConfig ?? {
      ...{
        enabled: true,
        autoReview: false,
        settleMs: 0,
        perRunHardTokenEnvelope: 10_000,
        maxOutputTokens: 256,
        maxProposalsPerRun: 4,
        maxTranscriptChars: 4_000,
      },
      ...options.config,
    })
  }
  let sourceCounter = 0
  const createSource = async (id: string, preset = options.sourcePreset ?? 'superagent-home'): Promise<AgentHandle> =>
    await ctx.agents.create({
      sessionId: brandString<SessionId>(id),
      meta: { agentPreset: preset, cwd: root },
      agentOptions: options.sourceRoute === null ? {} : options.sourceRoute ?? { provider: 'fixture', model: 'fixture' },
    })
  const source = await createSource(`source-${String(++sourceCounter)}`)
  return {
    ctx,
    adapter,
    root,
    memories,
    skills,
    command: () => command,
    tables,
    source,
    measureCalls: () => measureCalls,
    errors,
    createSource,
  }
}

function invoke(command: CommandDefinition, agent: Agent, rawInput: string): Promise<unknown> {
  return Promise.resolve(command.handler({
    commandId: 'cmd-1' as never,
    agent,
    rawInput,
    attachments: [],
    signal: new AbortController().signal,
  }))
}

function expectCommandText(result: unknown, kind: 'success' | 'error', text: string): void {
  expect(result).toMatchObject({ kind })
  if (typeof result !== 'object' || result === null || !('text' in result)) {
    throw new Error(`expected a ${kind} command result with text`)
  }
  expect(String(result.text)).toContain(text)
}

describe('Superagent Home curator', () => {
  it('is off by default and rejects an incomplete model route override', async () => {
    const ctx = new Context()
    contexts.push(ctx)
    await mountAgentLoopTestDependencies(ctx)
    let registered = false
    ctx.provide('storageDomain', {
      async open() {
        return { table: () => ({}), close: async () => {} }
      },
    } as never)
    ctx.provide('commands', {
      register: () => {
        registered = true
        return () => {}
      },
    } as never)
    const off = await ctx.plugin(Curator, {})
    expect(registered).toBe(false)
    await off.dispose()
    Curator.apply({ get: () => undefined } as never, {})
    await expect(ctx.plugin(Curator, { enabled: true, provider: 'fixture' }))
      .rejects.toMatchObject({ code: 'CURATOR_INVALID_CONFIG' })
    await expect(ctx.plugin(Curator, { enabled: true, model: 'fixture' }))
      .rejects.toMatchObject({ code: 'CURATOR_INVALID_CONFIG' })
  })

  it('explicitly reviews a Session, stages memory and skill proposals, and never accepts them', async () => {
    const h = await harness({
      script: [
        reasoningTextResponse('The user introduced a deployment convention.'),
        toolResponse([
          {
            id: 'memory-call',
            name: 'curator_memory_propose',
            args: {
              target: 'memory',
              scope: 'global',
              action: 'add',
              content: 'Blue flags mark safe deployment windows.',
              rationale: 'A reusable deployment convention was stated.',
            },
          },
          {
            id: 'skill-call',
            name: 'curator_skill_manage',
            args: {
              action: 'create',
              name: 'release-check',
              rationale: 'A repeated release check can be reused.',
              content: '---\nname: release-check\ndescription: Verify release windows.\n---\n\nCheck the deployment flag.\n',
            },
          },
        ]),
        textResponse('Staged one memory and one skill proposal.'),
      ],
      config: { maxTranscriptChars: 1000 },
    })
    const store = new SkillStore(resolveSkillAuthoringOptions({ directory: h.skills, watch: false }))
    for (const name of ['existing-skill', 'another-skill']) {
      const acceptedSkill = await store.propose({
        action: 'create',
        name,
        rationale: 'Seed a managed skill for the reviewer ledger.',
        sourceSessionId: 'seed-session',
        content: `---\nname: ${name}\ndescription: Existing managed skill.\n---\n\nExisting procedure.\n`,
      })
      await store.accept(acceptedSkill)
    }
    await h.source.agent.followup(createUserMessage({
      content: [{ type: 'text', text: `Always use a blue flag for safe deployment windows. ${'x'.repeat(1_200)}` }],
      source: { kind: 'user' },
    }))
    await h.source.agent.whenIdle()
    h.source.agent.session.append('tool/call', {
      turn: 1,
      step: 1,
      callId: brandString<ToolCallId>('transcript-tool'),
      name: 'fixture_read',
      arguments: '{}',
    } as never)
    h.source.agent.session.append('tool/result', {
      turn: 1,
      step: 1,
      message: createToolResultMessage({
        callId: brandString<ToolCallId>('transcript-tool'),
        content: [{ type: 'text', text: 'fixture transcript result' }],
        isError: false,
      }),
    } as never, { surfaceOp: 'append' })
    expect(h.command()).toBeDefined()
    const result = await invoke(h.command()!, h.source.agent, ' review')
    if (typeof result === 'object' && result !== null && 'kind' in result && result.kind !== 'success') {
      throw new Error(JSON.stringify(result))
    }
    expect(result).toMatchObject({ kind: 'success' })
    if (typeof result === 'object' && result !== null && 'text' in result) {
      expect(String(result.text)).toContain('staged 1 memory and 1 skill proposal')
      expect(String(result.text)).toContain('Tokens: 240/10000')
    }
    expect(h.adapter.requests).toHaveLength(3)
    const reviewRequest = h.adapter.requests[1]
    if (reviewRequest === undefined) throw new Error('review request missing')
    expect(reviewRequest.maxTokens).toBe(256)
    expect(reviewRequest.tools?.map(tool => tool.name)).toEqual(expect.arrayContaining(['curator_memory_propose', 'curator_skill_manage']))
    expect(JSON.stringify(reviewRequest.messages)).toContain('Seed memory.')
    expect(JSON.stringify(reviewRequest.messages)).toContain('tool call fixture_read')
    expect(JSON.stringify(reviewRequest.messages)).toContain('fixture transcript result')
    expect(JSON.stringify(reviewRequest.messages)).toContain('existing-skill [active]')
    expect(JSON.stringify(reviewRequest.messages)).toContain('[earlier transcript omitted]')
    expect(h.measureCalls()).toBeGreaterThanOrEqual(2)
    expect(readFileSync(join(h.memories, 'MEMORY.md'), 'utf8')).toBe('Seed memory.\n')
    expect(readFileSync(join(h.memories, 'memory-proposals.jsonl'), 'utf8')).toContain('Blue flags mark safe deployment windows.')
    expect(existsSync(join(h.skills, 'release-check'))).toBe(false)
    const stored = JSON.parse(readFileSync(join(h.skills, '.superagent-state', 'state.json'), 'utf8')) as {
      proposals: Record<string, { name: string; status: string }>
    }
    expect(Object.values(stored.proposals)).toContainEqual(
      expect.objectContaining({ name: 'release-check', status: 'pending' }),
    )
    const envelopeTable = h.tables.get('command_home_activity_expenditure_v2')
    expect(envelopeTable?.size).toBe(1)
    const record = [...(envelopeTable?.values() ?? [])][0] as { limitTokens?: number; consumedTokens?: number; sessionId?: string }
    expect(record.limitTokens).toBe(10_000)
    expect(record.consumedTokens).toBe(240)
    expect(record.sessionId).toContain('superagent-curator-')
    const signal = new AbortController().signal
    const noAgent = await h.ctx.tools.execute({
      calls: [{ type: 'tool-call', id: brandString<ToolCallId>('outside-1'), name: 'skill_curation', arguments: '{}' }],
      signal,
    })
    expect(noAgent.results).toHaveLength(1)
    const sourceAgentCall = await h.ctx.tools.execute({
      calls: [{ type: 'tool-call', id: brandString<ToolCallId>('outside-2'), name: 'skill_curation', arguments: '{}' }],
      signal,
      agent: h.source.agent,
    })
    expect(sourceAgentCall.results).toHaveLength(1)
  })

  it('lets the owner inspect, accept, and reject staged memory and skill proposals by id', async () => {
    const h = await harness({
      script: [
        toolResponse([
          {
            id: 'memory-accept',
            name: 'curator_memory_propose',
            args: {
              target: 'memory',
              scope: 'global',
              action: 'add',
              content: 'Accepted curator memory fact.',
              rationale: 'This fact should be retained for future Sessions.',
            },
          },
          {
            id: 'memory-reject',
            name: 'curator_memory_propose',
            args: {
              target: 'memory',
              scope: 'global',
              action: 'add',
              content: 'Rejected curator memory fact.',
              rationale: 'The owner should reject this staged fact.',
            },
          },
          {
            id: 'skill-accept',
            name: 'curator_skill_manage',
            args: {
              action: 'create',
              name: 'accepted-curator-skill',
              rationale: 'The owner should accept this staged skill.',
              content: '---\nname: accepted-curator-skill\ndescription: Accepted curator skill.\n---\n\nUse the accepted curator procedure.\n',
            },
          },
          {
            id: 'skill-reject',
            name: 'curator_skill_manage',
            args: {
              action: 'create',
              name: 'rejected-curator-skill',
              rationale: 'The owner should reject this staged skill.',
              content: '---\nname: rejected-curator-skill\ndescription: Rejected curator skill.\n---\n\nUse the rejected curator procedure.\n',
            },
          },
        ]),
        textResponse('Staged two memory and two skill proposals.'),
      ],
    })
    const review = await invoke(h.command()!, h.source.agent, 'review')
    expect(review).toMatchObject({ kind: 'success' })
    const memory = h.ctx.get('superagentMemoryProposals') as MemoryProposalService
    const skill = h.ctx.get('superagentSkillProposals') as SkillProposalService
    const pendingMemory = memory.pending()
    const pendingSkill = await skill.pending()
    expect(pendingMemory).toHaveLength(2)
    expect(pendingSkill).toHaveLength(2)
    const acceptedMemory = pendingMemory.find(proposal => proposal.content === 'Accepted curator memory fact.')
    const rejectedMemory = pendingMemory.find(proposal => proposal.content === 'Rejected curator memory fact.')
    const acceptedSkill = pendingSkill.find(proposal => proposal.name === 'accepted-curator-skill')
    const rejectedSkill = pendingSkill.find(proposal => proposal.name === 'rejected-curator-skill')
    if (acceptedMemory === undefined || rejectedMemory === undefined
      || acceptedSkill === undefined || rejectedSkill === undefined) {
      throw new Error('curator did not stage all four expected proposals')
    }

    const listed = await invoke(h.command()!, h.source.agent, 'pending')
    expect(listed).toMatchObject({ kind: 'success' })
    if (typeof listed === 'object' && listed !== null && 'text' in listed) {
      const text = String(listed.text)
      expect(text).toContain('Pending memory proposals (2)')
      expect(text).toContain('Pending skill proposals (2)')
      for (const proposalId of [
        acceptedMemory.proposalId,
        rejectedMemory.proposalId,
        acceptedSkill.proposalId,
        rejectedSkill.proposalId,
      ]) expect(text).toContain(proposalId)
    }

    expectCommandText(await invoke(h.command()!, h.source.agent, `accept ${acceptedMemory.proposalId}`),
      'success', 'Accepted memory proposal')
    expectCommandText(await invoke(h.command()!, h.source.agent, `accept ${acceptedSkill.proposalId}`),
      'success', 'Accepted skill proposal')
    expectCommandText(await invoke(h.command()!, h.source.agent, `reject ${rejectedMemory.proposalId}`),
      'success', 'Rejected memory proposal')
    expectCommandText(await invoke(h.command()!, h.source.agent, `reject ${rejectedSkill.proposalId}`),
      'success', 'Rejected skill proposal')
    expect(memory.proposal(rejectedMemory.proposalId)?.decision?.decision).toBe('rejected')
    expect((await skill.proposal(rejectedSkill.proposalId))?.status).toBe('rejected')
    expect(memory.proposal(rejectedMemory.proposalId)?.decision?.reason).toContain('/curator reject')
    expect((await skill.proposal(rejectedSkill.proposalId))?.decisionReason).toContain('/curator reject')

    const fresh = await h.createSource('fresh-after-curator-decisions')
    const assembled = await h.ctx.systemPrompt.assemble({ agent: fresh.agent, scope: fresh.agent })
    const memorySection = assembled.sections.find(section => section.name === 'superagent:developmental-memory')
    expect(memorySection?.text).toContain('Accepted curator memory fact.')
    expect(memorySection?.text).not.toContain('Rejected curator memory fact.')
    const freshSkills = await h.ctx.skills.list()
    expect(freshSkills.map(entry => entry.name)).toContain('accepted-curator-skill')
    expect(freshSkills.map(entry => entry.name)).not.toContain('rejected-curator-skill')
    expect(existsSync(join(h.skills, 'accepted-curator-skill', 'SKILL.md'))).toBe(true)
    expect(existsSync(join(h.skills, 'rejected-curator-skill'))).toBe(false)

    expectCommandText(await invoke(h.command()!, h.source.agent, `accept ${rejectedMemory.proposalId}`),
      'error', 'already has a decision')
    expectCommandText(await invoke(h.command()!, h.source.agent, `accept ${rejectedSkill.proposalId}`),
      'error', 'already has a decision')
    expect(await invoke(h.command()!, h.source.agent, 'pending'))
      .toEqual({ kind: 'success', text: 'No pending memory or skill proposals.' })
  })

  it('automatically reviews a completed Superagent Home turn and obeys the hard envelope', async () => {
    const h = await harness({
      script: [
        toolResponse([{
          id: 'memory-call',
          name: 'curator_memory_propose',
          args: {
            target: 'memory',
            scope: 'global',
            action: 'add',
            content: 'This proposal was staged before the envelope refused the next call.',
            rationale: 'Envelope test.',
          },
        }], 400, 100),
      ],
      config: {
        autoReview: true,
        perRunHardTokenEnvelope: 1_000,
        maxProposalsPerRun: 1,
      },
      measureTokens: 600,
    })
    h.source.agent.session.append('turn/start', { turn: 1 })
    h.source.agent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    const deadline = Date.now() + 5_000
    while (Date.now() < deadline && !existsSync(join(h.memories, 'memory-proposals.jsonl'))) {
      await new Promise(resolve => setTimeout(resolve, 20))
    }
    expect(existsSync(join(h.memories, 'memory-proposals.jsonl'))).toBe(true)
    await new Promise(resolve => setTimeout(resolve, 100))
    expect(h.adapter.requests).toHaveLength(1)
    const budgetRecord = [...(h.tables.get('command_home_activity_expenditure_v2')?.values() ?? [])][0] as {
      limitTokens?: number
      consumedTokens?: number
    }
    expect(budgetRecord).toMatchObject({ limitTokens: 1_000, consumedTokens: 500 })
  })

  it('uses the defaults, a short transcript, and reports unavailable provider usage', async () => {
    const h = await harness({
      rawConfig: { enabled: true, autoReview: false, provider: 'fixture', model: 'fixture' },
      script: [noUsageTextResponse('No proposal is justified.')],
    })
    h.source.agent.session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'Short transcript for the default-limit path.' }],
      source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    const result = await invoke(h.command()!, h.source.agent, 'review')
    expect(result).toMatchObject({ kind: 'success' })
    if (typeof result === 'object' && result !== null && 'text' in result) {
      expect(String(result.text)).toContain('Tokens: 0/80000; provider usage was unavailable')
    }
    expect(h.adapter.requests).toHaveLength(1)
  })

  it('validates activity scope and forwards every optional proposal field', async () => {
    const memoryCalls: import('@deepseek-ai/dsh-superagent-memory').MemoryProposalInput[] = []
    const skillCalls: import('@deepseek-ai/dsh-tool-skill-authoring').SkillProposalInput[] = []
    const h = await harness({
      withStores: false,
      config: { maxProposalsPerRun: 20, maxTranscriptChars: 1000 },
      stubPorts: {
        memory: {
          snapshotForSession: () => '',
          linkedActivityIds: () => ['activity-1'],
          propose: async (input) => {
            memoryCalls.push(input)
            return { proposalId: `memory-${String(memoryCalls.length)}` } as never
          },
        },
        skill: {
          snapshot: async () => ({ skills: {}, proposals: {} }),
          propose: async (input) => {
            skillCalls.push(input)
            return { proposalId: `skill-${String(skillCalls.length)}` } as never
          },
        },
      },
      script: [
        toolResponse([
          { id: 'valid-activity', name: 'curator_memory_propose', args: { target: 'memory', scope: 'activity', action: 'add', content: 'Activity note.', rationale: 'Activity rationale.', activity_id: 'activity-1', evidence: ['event-1'] } },
          { id: 'bad-target', name: 'curator_memory_propose', args: { target: 'user', scope: 'activity', action: 'add', content: 'No.', rationale: 'Invalid.' , activity_id: 'activity-1' } },
          { id: 'missing-activity', name: 'curator_memory_propose', args: { target: 'memory', scope: 'activity', action: 'add', content: 'No.', rationale: 'Invalid.' } },
          { id: 'unknown-activity', name: 'curator_memory_propose', args: { target: 'memory', scope: 'activity', action: 'add', content: 'No.', rationale: 'Invalid.', activity_id: 'activity-2' } },
          { id: 'global-activity', name: 'curator_memory_propose', args: { target: 'memory', scope: 'global', action: 'add', content: 'No.', rationale: 'Invalid.', activity_id: 'activity-1' } },
          { id: 'patch', name: 'curator_memory_propose', args: { target: 'memory', scope: 'global', action: 'patch', content: 'Replacement.', rationale: 'Patch rationale.', entry_id: 'entry-1', old_text: 'old', evidence: ['event-2'] } },
          { id: 'skill-all', name: 'curator_skill_manage', args: { action: 'patch', name: 'alpha', rationale: 'Skill rationale.', evidence: ['event-3'], file_path: 'SKILL.md', content: 'Full replacement.', file_content: 'supporting', old_text: 'old', new_text: 'new', replace_all: true } },
        ]),
        textResponse('Finished.'),
      ],
    })
    const result = await invoke(h.command()!, h.source.agent, 'review')
    expect(result).toMatchObject({ kind: 'success' })
    if (typeof result === 'object' && result !== null && 'text' in result) {
      expect(String(result.text)).toContain('staged 2 memory and 1 skill proposal')
    }
    expect(memoryCalls).toHaveLength(2)
    expect(memoryCalls[0]).toMatchObject({ scope: 'activity', activityId: 'activity-1', evidence: ['event-1'] })
    expect(memoryCalls[1]).toMatchObject({ action: 'patch', entryId: 'entry-1', oldText: 'old', evidence: ['event-2'] })
    expect(skillCalls).toHaveLength(1)
    expect(skillCalls[0]).toMatchObject({
      action: 'patch',
      evidence: ['event-3'],
      filePath: 'SKILL.md',
      content: 'Full replacement.',
      fileContent: 'supporting',
      oldText: 'old',
      newText: 'new',
      replaceAll: true,
    })
    expect(JSON.stringify(h.adapter.requests[0]?.messages)).toContain('(none)')
  })

  it('enforces the per-review proposal limit and blocks non-curator reviewer tools', async () => {
    let memoryCalls = 0
    const limited = await harness({
      withStores: false,
      config: { maxProposalsPerRun: 1 },
      stubPorts: {
        memory: {
          snapshotForSession: () => 'Remember this.',
          linkedActivityIds: () => [],
          propose: async () => {
            memoryCalls += 1
            return { proposalId: `memory-${String(memoryCalls)}` } as never
          },
        },
        skill: { snapshot: async () => ({ skills: {}, proposals: {} }) },
      },
      script: [
        toolResponse([
          { id: 'first', name: 'curator_memory_propose', args: { target: 'memory', scope: 'global', action: 'add', content: 'First.', rationale: 'First.' } },
          { id: 'second', name: 'curator_memory_propose', args: { target: 'memory', scope: 'global', action: 'add', content: 'Second.', rationale: 'Second.' } },
        ]),
        textResponse('Finished.'),
      ],
    })
    const limitedResult = await invoke(limited.command()!, limited.source.agent, 'review')
    expect(limitedResult).toMatchObject({ kind: 'success' })
    expect(memoryCalls).toBe(1)
    expect(JSON.stringify(limitedResult)).toContain('staged 1 memory and 0 skill proposal')

    const denied = await harness({
      script: [
        toolResponse([{ id: 'forbidden', name: 'skill_curation', args: {} }]),
        textResponse('Finished.'),
      ],
    })
    const toolResults: string[] = []
    denied.ctx.on('session/event', (_session, event) => {
      if (event.type === 'tool/result') toolResults.push(JSON.stringify(event.data))
    })
    const deniedResult = await invoke(denied.command()!, denied.source.agent, 'review')
    expect(deniedResult).toMatchObject({ kind: 'success' })
    expect(toolResults.some(result => result.includes('may call only curator_memory_propose and curator_skill_manage'))).toBe(true)
  })

  it('rejects unknown commands, unsupported Sessions, missing routes, and missing services', async () => {
    const h = await harness({ withStores: false })
    expect(await invoke(h.command()!, h.source.agent, 'status')).toEqual({
      kind: 'error',
      text: 'Usage: /curator review | pending | accept <id> | reject <id>',
    })
    expect(await invoke(h.command()!, h.source.agent, 'review')).toMatchObject({
      kind: 'error',
      text: expect.stringContaining('requires memory, skill, token-meter, Session, and expenditure-envelope services'),
    })
    const automatic = await harness({ withStores: false, config: { autoReview: true, settleMs: 0 } })
    const warn = vi.spyOn(automatic.ctx.logger, 'warn').mockImplementation(() => {})
    automatic.source.agent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    for (let attempt = 0; attempt < 100 && warn.mock.calls.length === 0; attempt += 1) {
      await new Promise(resolve => setTimeout(resolve, 10))
    }
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('automatic review failed'))

    const unsupported = await harness({})
    const standard = await unsupported.createSource('standard-source', 'standard')
    expect(await invoke(unsupported.command()!, standard.agent, 'review')).toMatchObject({
      kind: 'error',
      text: expect.stringContaining('reviews only Superagent Home Sessions'),
    })
    const unrouted = await harness({ sourceRoute: null })
    expect(await invoke(unrouted.command()!, unrouted.source.agent, 'review')).toMatchObject({
      kind: 'error',
      text: expect.stringContaining('needs a source or configured provider/model route'),
    })
    const noCommands = await harness({ withStores: false, withCommands: false })
    expect(noCommands.command()).toBeUndefined()
  })

  it('uses an injected budget service with an undefined status and rejects non-Error failures', async () => {
    let released = ''
    const h = await harness({
      withStores: false,
      stubPorts: {
        memory: {
          snapshotForSession: () => 'Memory.',
          linkedActivityIds: () => [],
        },
        skill: { snapshot: async () => ({ skills: {}, proposals: {} }) },
      },
      stubBudget: {
        authorize: async () => undefined,
        status: async () => undefined,
        release: (sessionId) => { released = sessionId },
      },
      script: [textResponse('Finished.', 10, 2)],
    })
    const result = await invoke(h.command()!, h.source.agent, 'review')
    expect(result).toMatchObject({ kind: 'success' })
    expect(JSON.stringify(result)).toContain('Tokens: 0/10000')
    expect(released).toContain('superagent-curator-')

    const failing = await harness({
      withStores: false,
      stubPorts: {
        memory: {
          snapshotForSession: () => { throw 'plain snapshot failure' },
          linkedActivityIds: () => [],
        },
        skill: { snapshot: async () => ({ skills: {}, proposals: {} }) },
      },
    })
    expect(await invoke(failing.command()!, failing.source.agent, 'review')).toMatchObject({
      kind: 'error',
      text: 'Curator review failed: plain snapshot failure',
    })
  })

  it('deduplicates concurrent reviews and handles an empty fake source without cwd', async () => {
    const h = await harness({
      withStores: false,
      config: { maxTranscriptChars: 1000 },
      stubPorts: {
        memory: { snapshotForSession: () => '', linkedActivityIds: () => [] },
        skill: { snapshot: async () => ({ skills: {}, proposals: {} }) },
      },
      script: [textResponse('Finished.')],
    })
    const fakeSource = {
      id: 'fake-source',
      session: {
        id: 'fake-source',
        header: { agentPreset: 'superagent-home' },
        readEvents: async () => [],
      },
      model: { current: () => ({ provider: 'fixture', model: 'fixture' }) },
    } as never as Agent
    const first = invoke(h.command()!, fakeSource, 'review')
    const second = invoke(h.command()!, fakeSource, 'review')
    const results = await Promise.all([first, second])
    expect(results).toEqual([expect.objectContaining({ kind: 'success' }), expect.objectContaining({ kind: 'success' })])
    expect(h.adapter.requests).toHaveLength(1)
  })

  it('reads isolated staging services from the source Agent preset', async () => {
    const h = await harness({
      withStores: false,
      script: [textResponse('Finished.')],
    })
    const requested: string[] = []
    h.ctx.provide('agentPresets', {
      serviceFor: (_agent: Agent, name: string) => {
        requested.push(name)
        if (name === 'superagentMemoryProposals') {
          return { snapshotForSession: () => 'Scoped memory.', linkedActivityIds: () => [] }
        }
        if (name === 'superagentSkillProposals') {
          return { snapshot: async () => ({ skills: {}, proposals: {} }) }
        }
        return undefined
      },
    } as never)
    const result = await invoke(h.command()!, h.source.agent, 'review')
    expect(result).toMatchObject({ kind: 'success' })
    expect(requested).toEqual(['superagentMemoryProposals', 'superagentSkillProposals'])
  })

  it('clears pending debounce timers, handles a departed source, and cleans up on dispose', async () => {
    const cancelling = await harness({
      withStores: false,
      config: { autoReview: true, settleMs: 60_000 },
    })
    cancelling.source.agent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    cancelling.source.agent.session.append('turn/start', { turn: 2 })
    cancelling.source.agent.session.append('turn/end', { turn: 2, reason: { kind: 'aborted', reason: { kind: 'user' } } })
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(cancelling.adapter.requests).toHaveLength(0)
    cancelling.source.agent.session.append('turn/end', { turn: 3, reason: { kind: 'completed' } })
    await cancelling.ctx.fiber.dispose()

    const departing = await harness({
      withStores: false,
      config: { autoReview: true, settleMs: 10 },
    })
    departing.source.agent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    await departing.source.dispose()
    await new Promise(resolve => setTimeout(resolve, 30))
    expect(departing.adapter.requests).toHaveLength(0)
  })
})
