import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { agentEvents } from '@deepseek-ai/dsh-agent'
import { createLiveSession, MemorySessionDataService, provideWorkingDirectoryFixture } from '@deepseek-ai/dsh-agent-loop-testkit'
import SessionStore from '@deepseek-ai/dsh-session-store'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import SessionProjections from '@deepseek-ai/dsh-session-projection'
import SkillRegistry from '@deepseek-ai/dsh-skill'
import * as SkillAuthoring from '../src/index.ts'
import { SkillStore, resolveSkillAuthoringOptions } from '../src/store.ts'

const roots: string[] = []
const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function document(name: string): string {
  return `---\nname: ${name}\ndescription: Useful skill.\n---\n\nFollow these steps.\n`
}

async function setup() {
  const directory = mkdtempSync(join(tmpdir(), 'dsh-skill-authoring-composition-'))
  roots.push(directory)
  const ctx = new Context()
  contexts.push(ctx)
  provideWorkingDirectoryFixture(ctx, '/workspace')
  await ctx.plugin(MemorySessionDataService)
  await ctx.plugin(SessionStore)
  await ctx.plugin(SessionProjections)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeToolRegistry)
  await ctx.plugin(SkillRegistry)
  ctx.provide('approval', {
    request: async () => 'allowed-once',
  } as never)
  await ctx.plugin(SkillAuthoring, { directory, watch: false })
  const agent = {
    id: 'agent',
    session: { id: 'caller', header: { cwd: '/workspace' } },
  } as never as Agent
  return { directory, ctx, agent }
}

async function createViaTool(ctx: Context, agent: Agent, name = 'alpha'): Promise<void> {
  const tool = ctx.tools.get('skill_manage')
  if (tool === undefined) throw new Error('skill_manage was not registered')
  await tool.execute({
    action: 'create',
    name,
    content: document(name),
    rationale: 'The Session learned a reusable procedure.',
    evidence: ['event'],
  }, {
    agent,
    callId: ToolCallId('call-1'),
    signal: new AbortController().signal,
  } as never)
}

async function waitForUsage(directory: string, name: string, count: number): Promise<void> {
  const store = new SkillStore(resolveSkillAuthoringOptions({ directory, watch: false }))
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const snapshot = await store.snapshot()
    if ((snapshot.skills[name]?.usageCount ?? 0) >= count) return
    await new Promise(resolve => setTimeout(resolve, 20))
  }
  throw new Error(`usage for ${name} did not reach ${count}`)
}

describe('skill authoring composition', () => {
  it('activates an accepted skill and invalidates the catalog and loader', async () => {
    const { ctx, agent, directory } = await setup()
    expect(await ctx.skills.list({ scope: agent, cwd: '/workspace' })).toEqual([])
    await createViaTool(ctx, agent)
    const skills = await ctx.skills.list({ scope: agent, cwd: '/workspace' })
    expect(skills).toEqual([expect.objectContaining({ name: 'alpha', provider: 'agent-skills', source: 'agent-managed' })])
    const loaded = await ctx.skills.get('alpha', { scope: agent, cwd: '/workspace' })
    expect(loaded?.content).toContain('Follow these steps.')
    expect(readFileSync(join(directory, 'alpha', 'SKILL.md'), 'utf8')).toBe(document('alpha'))

    const curation = ctx.tools.get('skill_curation')
    if (curation === undefined) throw new Error('skill_curation was not registered')
    const text = await curation.execute({}, {
      agent,
      callId: ToolCallId('call-2'),
      signal: new AbortController().signal,
    } as never)
    expect(text).toContain('- alpha [active]')
  })

  it('records usage from skill tool calls and direct slash invocations', async () => {
    const { ctx, agent, directory } = await setup()
    await createViaTool(ctx, agent)
    const session = await createLiveSession(ctx, { id: brandString<SessionId>('caller') })
    const signal = new AbortController().signal

    session.append('turn/start', { turn: 1 } as never)
    session.append('tool/call', { turn: 1, step: 1, callId: 'read-1', name: 'read', arguments: '{}' } as never)
    for (const argumentsText of ['not json', '[]', '{"name":1}']) {
      session.append('tool/call', { turn: 1, step: 1, callId: 'skill-bad', name: 'skill', arguments: argumentsText } as never)
    }
    session.append('tool/call', { turn: 1, step: 1, callId: 'skill-1', name: 'skill', arguments: '{"name":"alpha"}' } as never)
    await waitForUsage(directory, 'alpha', 1)

    await agentEvents(ctx, agent).waterfall('agent/pre-step', {
      modelSelection: { provider: 'mock', model: 'mock' },
      messages: [], turn: 1, step: 1, signal,
    }, () => Promise.resolve({
      kind: 'enter' as const,
      messages: [
        { source: null } as never,
        { source: { kind: 'other' } } as never,
        { source: { kind: 'skill-invocation' } } as never,
        { source: { kind: 'skill-invocation', name: 1 } } as never,
        { source: { kind: 'skill-invocation', name: 'alpha' } } as never,
      ],
    }))
    await waitForUsage(directory, 'alpha', 2)

    const rejected = await agentEvents(ctx, agent).waterfall('agent/pre-step', {
      modelSelection: { provider: 'mock', model: 'mock' },
      messages: [], turn: 1, step: 1, signal,
    }, () => Promise.resolve({ kind: 'reject' as const, reason: 'stop' } as never))
    expect(rejected.kind).toBe('reject')
  })

  it('contains usage tracking failures from corrupt state', async () => {
    const { ctx, agent, directory } = await setup()
    await createViaTool(ctx, agent)
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
    writeFileSync(join(directory, '.superagent-state', 'state.json'), '{not json', 'utf8')
    const session = await createLiveSession(ctx, { id: brandString<SessionId>('caller') })
    session.append('tool/call', { turn: 1, step: 1, callId: 'skill-1', name: 'skill', arguments: '{"name":"alpha"}' } as never)
    await agentEvents(ctx, agent).waterfall('agent/pre-step', {
      modelSelection: { provider: 'mock', model: 'mock' },
      messages: [], turn: 1, step: 1, signal: new AbortController().signal,
    }, () => Promise.resolve({
      kind: 'enter' as const,
      messages: [{ source: { kind: 'skill-invocation', name: 'alpha' } } as never],
    }))
    for (let attempt = 0; attempt < 100 && warn.mock.calls.length < 2; attempt += 1) {
      await new Promise(resolve => setTimeout(resolve, 20))
    }
    expect(warn).toHaveBeenCalledTimes(2)
    warn.mockRestore()
  })
})
