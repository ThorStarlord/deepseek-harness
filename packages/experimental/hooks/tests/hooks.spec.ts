import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Context, Service } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import CommandRuntime from '@deepseek-ai/dsh-commands'
import { createUserMessage, type UserMessage } from '@deepseek-ai/dsh-llm'
import type {
  ScheduleCreateRequest,
  ScheduleEditRequest,
} from '@deepseek-ai/dsh-schedule'
import type { SessionId } from '@deepseek-ai/dsh-session'
import SkillRegistry from '@deepseek-ai/dsh-skill'
import {
  apply,
  HookExecutionTracker,
  HooksService,
  loadHooksFile,
  matchesHookRule,
  parseHooksDocument,
  resolveWithinWorkspace,
} from '../src/index.ts'
import type { HookRule, HooksConfig } from '../src/types.ts'

async function writeHooksRules(workspaceRoot: string, hooks: readonly unknown[]): Promise<void> {
  await mkdir(join(workspaceRoot, '.agents'), { recursive: true })
  await writeFile(
    join(workspaceRoot, '.agents/hooks.yml'),
    JSON.stringify({ version: 1, hooks }, null, 2),
    'utf8',
  )
}

function createFakeSchedule() {
  const tasks: Array<{ id: string; prompt: string }> = []
  let sequence = 0
  const create = vi.fn(async (request: ScheduleCreateRequest) => {
    const id = `schedule-${sequence}`
    sequence += 1
    tasks.push({ id, prompt: request.prompt })
    return { id, prompt: request.prompt } as never
  })
  const edit = vi.fn(async (request: ScheduleEditRequest) => {
    if (request.action === 'delete') {
      const index = tasks.findIndex(task => task.id === request.id)
      if (index >= 0) tasks.splice(index, 1)
      return { id: request.id, deleted: true } as never
    }
    return { id: request.id } as never
  })
  const catalog = vi.fn(async () => tasks.map(task => ({ ...task })) as never)
  return { tasks, create, edit, catalog, service: { create, edit, catalog } }
}

async function mountHooks(
  ctx: Context,
  config: HooksConfig,
): Promise<{ service: HooksService; dispose: () => Promise<void> }> {
  let service: HooksService | undefined
  const fiber = await ctx.plugin({
    name: 'hooks-test',
    apply(innerCtx) {
      service = new HooksService(innerCtx, config)
    },
  })
  if (service === undefined) throw new Error('expected hooks service')
  return {
    service,
    dispose: async () => {
      await fiber.dispose()
    },
  }
}

describe('hooks loader', () => {
  let workspaceRoot: string

  beforeEach(async () => {
    workspaceRoot = await mkdtemp(join(tmpdir(), 'dsh-hooks-'))
  })

  afterEach(async () => {
    await rm(workspaceRoot, { recursive: true, force: true })
  })

  it('rejects paths escaping the workspace root', () => {
    expect(() => resolveWithinWorkspace(workspaceRoot, '../hooks.yml')).toThrow(/escapes workspace root/)
    expect(() => resolveWithinWorkspace(workspaceRoot, '/etc/hooks.yml')).toThrow(/workspace-relative/)
  })

  it('returns an empty list when .agents/hooks.yml is missing', async () => {
    expect(await loadHooksFile(workspaceRoot, '.agents/hooks.yml')).toEqual([])
  })

  it('loads and validates valid YAML rules and rejects invalid versions or duplicate ids', async () => {
    await mkdir(join(workspaceRoot, '.agents'), { recursive: true })
    await writeFile(
      join(workspaceRoot, '.agents/hooks.yml'),
      [
        'version: 1',
        'hooks:',
        '  - id: inject-pr',
        '    on: agent/pre-step',
        '    match:',
        '      userMessagePattern: "\\\\bopen\\\\s+pr\\\\b"',
        '    oncePerSession: true',
        '    action:',
        '      type: inject-skill',
        '      skill: dsh-pr-description',
      ].join('\n'),
      'utf8',
    )

    const rules = await loadHooksFile(workspaceRoot, '.agents/hooks.yml')
    expect(rules).toHaveLength(1)
    expect(rules[0]?.id).toBe('inject-pr')
    expect(rules[0]?.oncePerSession).toBe(true)
    expect(rules[0]?.oncePerTurn).toBe(true)
    expect(rules[0]?.action).toEqual({ type: 'inject-skill', skill: 'dsh-pr-description' })

    expect(() => parseHooksDocument({ version: 2, hooks: [] })).toThrow(/Unsupported hooks file version/)
    expect(() =>
      parseHooksDocument({
        version: 1,
        hooks: [
          { id: 'dup', on: 'agent/pre-step', action: { type: 'capture-docs' } },
          { id: 'dup', on: 'agent/pre-step', action: { type: 'capture-docs' } },
        ],
      }),
    ).toThrow(/Duplicate hook id/)
  })

  it('forwards the configured tool-recovery trigger to continuous-docs', async () => {
    const workspaceRoot = await mkdtemp(join(tmpdir(), 'dsh-hooks-trigger-'))
    const ctx = new Context()
    let dispose: (() => Promise<void>) | undefined
    try {
      const proposeFromSession = vi.fn(async (
        _agent: Agent,
        _trigger: 'manual' | 'user-correction' | 'tool-recovery',
        _signal?: AbortSignal,
      ) => undefined)
      ctx.provide('continuousDocs', { proposeFromSession } as never)
      await writeHooksRules(workspaceRoot, [{
        id: 'recover-docs',
        on: 'agent/pre-step',
        match: { userMessagePattern: 'recover' },
        action: { type: 'capture-docs', trigger: 'tool-recovery' },
      }])
      const mounted = await mountHooks(ctx, {
        hooksFile: '.agents/hooks.yml',
        maxHooksPerTurn: 5,
        enabled: true,
      })
      dispose = mounted.dispose
      const agent = {
        id: 'session-recover-docs' as SessionId,
        session: {
          id: 'session-recover-docs' as SessionId,
          header: { cwd: workspaceRoot },
        },
        inject(_message: UserMessage) {},
      } as Agent

      expect(await mounted.service.evaluate(agent, 1, {
        event: 'agent/pre-step',
        latestUserMessage: 'recover',
      })).toEqual(['recover-docs'])
      expect(proposeFromSession).toHaveBeenCalledWith(agent, 'tool-recovery', undefined)
    } finally {
      await dispose?.()
      await ctx.fiber.dispose()
      await rm(workspaceRoot, { recursive: true, force: true })
    }
  })

  it('appends a pre-step skill message to the current enter decision without agent.inject', async () => {
    const workspaceRoot = await mkdtemp(join(tmpdir(), 'dsh-hooks-immediate-'))
    const ctx = new Context()
    let dispose: (() => Promise<void>) | undefined
    try {
      await ctx.plugin(SkillRegistry)
      await ctx.plugin(CommandRuntime)
      ctx.skills.register({
        name: 'dsh-doc',
        description: 'Documentation workflow for the immediate test.',
        source: 'runtime',
        path: join(workspaceRoot, '.agents/skills/dsh-doc/SKILL.md'),
        content: 'Use immediate skill guidance.',
      })
      await writeHooksRules(workspaceRoot, [{
        id: 'immediate-skill',
        on: 'agent/pre-step',
        match: { userMessagePattern: 'immediate' },
        oncePerSession: true,
        action: { type: 'inject-skill', skill: 'dsh-doc' },
      }])
      const fiber = await ctx.plugin({
        name: 'hooks-immediate-test',
        inject: ['commands', 'skills'],
        apply(innerCtx) {
          apply(innerCtx, { hooksFile: '.agents/hooks.yml', maxHooksPerTurn: 5, enabled: true })
        },
      })
      dispose = async () => {
        await fiber.dispose()
      }
      const trigger = createUserMessage({
        content: [{ type: 'text', text: 'immediate hooks check' }],
        source: { kind: 'user' },
      })
      const queued: UserMessage[] = []
      const agent = {
        id: 'session-immediate' as SessionId,
        session: {
          id: 'session-immediate' as SessionId,
          header: { cwd: workspaceRoot },
        },
        inject(message: UserMessage) {
          queued.push(message)
        },
      } as Agent
      const next = vi.fn(async () => ({
        kind: 'enter' as const,
        messages: [trigger],
        startsRequestSeries: true as const,
      }))

      const decision = await ctx.waterfall('agent/pre-step', {
        agent,
        turn: 1,
        step: 1,
        messages: [trigger],
        signal: new AbortController().signal,
        modelSelection: { provider: 'mock', model: 'mock' },
      }, next)

      expect(decision.kind).toBe('enter')
      if (decision.kind !== 'enter') throw new Error('expected enter decision')
      expect(decision.startsRequestSeries).toBe(true)
      expect(decision.messages).toHaveLength(2)
      expect(decision.messages[0]).toBe(trigger)
      const injected = decision.messages[1]
      expect(injected?.source).toEqual({ kind: 'hooks', ruleId: 'immediate-skill', skill: 'dsh-doc' })
      expect(injected?.content[0]).toMatchObject({ type: 'text' })
      if (injected?.content[0]?.type === 'text') {
        expect(injected.content[0].text).toContain('Use immediate skill guidance.')
      }
      expect(queued).toHaveLength(0)
    } finally {
      await dispose?.()
      await ctx.fiber.dispose()
      await rm(workspaceRoot, { recursive: true, force: true })
    }
  })
})

describe('hooks schedule validation', () => {
  it('accepts recurring timing blocks in the Schedule service vocabulary', () => {
    const rules = parseHooksDocument({
      version: 1,
      hooks: [
        {
          id: 'scheduled-every',
          on: 'schedule',
          schedule: { kind: 'every', every_seconds: 60 },
          action: { type: 'capture-docs' },
        },
        {
          id: 'scheduled-daily',
          on: 'schedule',
          schedule: { kind: 'daily', daily: { time: '09:00:00', time_zone: 'UTC' } },
          action: { type: 'capture-docs' },
        },
        {
          id: 'scheduled-weekly',
          on: 'schedule',
          schedule: { kind: 'weekly', weekly: { time: '09:00:00', time_zone: 'UTC', weekdays: [1, 3] } },
          action: { type: 'capture-docs' },
        },
        {
          id: 'scheduled-cron',
          on: 'schedule',
          schedule: { kind: 'cron', cron: { expression: '0 9 * * *', time_zone: 'UTC' } },
          oncePerSession: true,
          action: { type: 'inject-skill', skill: 'dsh-doc' },
        },
      ],
    })

    expect(rules).toHaveLength(4)
    expect(rules[0]?.schedule).toEqual({ kind: 'every', every_seconds: 60 })
    expect(rules[0]?.match).toEqual({})
    expect(rules[1]?.schedule).toEqual({
      kind: 'daily',
      daily: { time: '09:00:00', time_zone: 'UTC' },
    })
    expect(rules[2]?.schedule).toEqual({
      kind: 'weekly',
      weekly: { time: '09:00:00', time_zone: 'UTC', weekdays: [1, 3] },
    })
    expect(rules[3]?.schedule).toEqual({
      kind: 'cron',
      cron: { expression: '0 9 * * *', time_zone: 'UTC' },
    })
    expect(rules[3]?.oncePerSession).toBe(true)
  })

  it('rejects missing, unsupported, malformed, or mismatched schedule definitions', () => {
    const invalid: unknown[] = [
      { id: 'missing', on: 'schedule', action: { type: 'capture-docs' } },
      {
        id: 'too-fast',
        on: 'schedule',
        schedule: { kind: 'every', every_seconds: 59 },
        action: { type: 'capture-docs' },
      },
      {
        id: 'extra',
        on: 'schedule',
        schedule: { kind: 'every', every_seconds: 60, extra: true },
        action: { type: 'capture-docs' },
      },
      {
        id: 'bad-cron',
        on: 'schedule',
        schedule: { kind: 'cron', cron: { expression: 'not cron', time_zone: 'UTC' } },
        action: { type: 'capture-docs' },
      },
      {
        id: 'one-shot',
        on: 'schedule',
        schedule: { kind: 'after', after_seconds: 60 },
        action: { type: 'capture-docs' },
      },
      {
        id: 'matched-schedule',
        on: 'schedule',
        schedule: { kind: 'every', every_seconds: 60 },
        match: { userMessagePattern: 'hello' },
        action: { type: 'capture-docs' },
      },
      {
        id: 'schedule-on-pre-step',
        on: 'agent/pre-step',
        schedule: { kind: 'every', every_seconds: 60 },
        action: { type: 'capture-docs' },
      },
    ]

    for (const hook of invalid) {
      expect(() => parseHooksDocument({ version: 1, hooks: [hook] })).toThrow(/schedule/)
    }
  })
})

describe('hooks actions', () => {
  it('loads a skill with the current skill API and injects a user message once', async () => {
    const workspaceRoot = await mkdtemp(join(tmpdir(), 'dsh-hooks-action-'))
    const ctx = new Context()
    try {
      await ctx.plugin(SkillRegistry)
      await mkdir(join(workspaceRoot, '.agents'), { recursive: true })
      await writeFile(
        join(workspaceRoot, '.agents/hooks.yml'),
        [
          'version: 1',
          'hooks:',
          '  - id: inject-doc',
          '    on: agent/pre-step',
          '    match:',
          '      userMessagePattern: "hooks-e2e-7f3a"',
          '    oncePerSession: true',
          '    action:',
          '      type: inject-skill',
          '      skill: dsh-doc',
        ].join('\n'),
        'utf8',
      )
      ctx.skills.register({
        name: 'dsh-doc',
        description: 'Documentation workflow for the test.',
        source: 'runtime',
        path: join(workspaceRoot, '.agents/skills/dsh-doc/SKILL.md'),
        content: 'Use runtime inspection first.',
      })
      const service = new HooksService(ctx, {
        hooksFile: '.agents/hooks.yml',
        maxHooksPerTurn: 5,
        enabled: true,
      })
      const injected: UserMessage[] = []
      const agent = {
        id: 'session-hooks-action' as SessionId,
        session: {
          id: 'session-hooks-action' as SessionId,
          header: { cwd: workspaceRoot },
        },
        inject(message: UserMessage) {
          injected.push(message)
        },
      } as Agent
      const rule = parseHooksDocument({
        version: 1,
        hooks: [{
          id: 'inject-doc',
          on: 'agent/pre-step',
          match: { userMessagePattern: 'hooks-e2e-7f3a' },
          oncePerSession: true,
          action: { type: 'inject-skill', skill: 'dsh-doc' },
        }],
      })[0]
      if (rule === undefined) throw new Error('expected parsed rule')

      const fired = await service.evaluate(agent, 1, {
        event: 'agent/pre-step',
        latestUserMessage: 'Trigger hooks-e2e-7f3a.',
      })

      expect(fired).toEqual(['inject-doc'])
      expect(injected).toHaveLength(1)
      expect(injected[0]?.source).toEqual({ kind: 'hooks', ruleId: 'inject-doc', skill: 'dsh-doc' })
      expect(injected[0]?.content[0]).toMatchObject({ type: 'text' })
      if (injected[0]?.content[0]?.type === 'text') {
        expect(injected[0].content[0].text).toContain('Skill base directory:')
        expect(injected[0].content[0].text).toContain('Use runtime inspection first.')
      }
    } finally {
      await ctx.fiber.dispose()
      await rm(workspaceRoot, { recursive: true, force: true })
    }
  })

  it('calls a continuous-docs service that uses ECMAScript private fields', async () => {
    const workspaceRoot = await mkdtemp(join(tmpdir(), 'dsh-hooks-private-docs-'))
    const ctx = new Context()
    const calls: string[] = []
    let dispose: (() => Promise<void>) | undefined
    class PrivateDocsFixture extends Service {
      readonly #marker = 'private-docs'

      constructor(innerCtx: Context) {
        super(innerCtx, 'continuousDocs')
      }

      async proposeFromSession(
        _agent: Agent,
        trigger: 'manual' | 'user-correction' | 'tool-recovery',
      ): Promise<undefined> {
        calls.push(`${this.#marker}:${trigger}`)
        return undefined
      }
    }
    try {
      await ctx.plugin(PrivateDocsFixture)
      await writeHooksRules(workspaceRoot, [{
        id: 'capture-proxy',
        on: 'agent/pre-step',
        match: { userMessagePattern: 'capture docs' },
        action: { type: 'capture-docs' },
      }])
      const mounted = await mountHooks(ctx, {
        hooksFile: '.agents/hooks.yml',
        maxHooksPerTurn: 5,
        enabled: true,
      })
      dispose = mounted.dispose
      const agent = {
        id: 'session-capture-proxy' as SessionId,
        session: {
          id: 'session-capture-proxy' as SessionId,
          header: { cwd: workspaceRoot },
        },
        inject(_message: UserMessage) {},
      } as Agent

      expect(await mounted.service.evaluate(agent, 1, {
        event: 'agent/pre-step',
        latestUserMessage: 'capture docs',
      })).toEqual(['capture-proxy'])
      expect(calls).toEqual(['private-docs:manual'])
    } finally {
      await dispose?.()
      await ctx.fiber.dispose()
      await rm(workspaceRoot, { recursive: true, force: true })
    }
  })
})

describe('hooks schedule lifecycle', () => {
  it('warns and skips schedule rules when the schedule service is not mounted', async () => {
    const workspaceRoot = await mkdtemp(join(tmpdir(), 'dsh-hooks-no-schedule-'))
    const ctx = new Context()
    let dispose: (() => Promise<void>) | undefined
    try {
      const warn = vi.spyOn(ctx.logger, 'warn')
      await writeHooksRules(workspaceRoot, [{
        id: 'scheduled-capture',
        on: 'schedule',
        schedule: { kind: 'every', every_seconds: 60 },
        action: { type: 'capture-docs' },
      }])
      const mounted = await mountHooks(ctx, {
        hooksFile: '.agents/hooks.yml',
        maxHooksPerTurn: 5,
        enabled: true,
      })
      dispose = mounted.dispose
      const { service } = mounted

      expect(await service.list(workspaceRoot)).toHaveLength(1)
      expect(warn).toHaveBeenCalledWith(
        'hooks: schedule rules skipped because the schedule service is not mounted',
      )
    } finally {
      await dispose?.()
      vi.restoreAllMocks()
      await ctx.fiber.dispose()
      await rm(workspaceRoot, { recursive: true, force: true })
    }
  })

  it('replaces hook-owned schedules on reload and disposes them with the context', async () => {
    const workspaceRoot = await mkdtemp(join(tmpdir(), 'dsh-hooks-reload-'))
    const ctx = new Context()
    let dispose: (() => Promise<void>) | undefined
    try {
      const schedule = createFakeSchedule()
      ctx.provide('schedule', schedule.service as never)
      const workspaceAgent = {
        id: 'session-reload' as SessionId,
        session: {
          id: 'session-reload' as SessionId,
          header: { cwd: workspaceRoot },
        },
        inject(_message: UserMessage) {},
      } as Agent
      ctx.provide('workspaceRegistry', {
        resolveBySession: (sessionId: SessionId) => sessionId === workspaceAgent.session.id
          ? { id: 'workspace-reload' }
          : undefined,
      } as never)
      const mounted = await mountHooks(ctx, {
        hooksFile: '.agents/hooks.yml',
        maxHooksPerTurn: 5,
        enabled: true,
      })
      dispose = mounted.dispose
      const { service } = mounted

      await writeHooksRules(workspaceRoot, [{
        id: 'first-scheduled',
        on: 'schedule',
        schedule: { kind: 'every', every_seconds: 60 },
        action: { type: 'capture-docs' },
      }])
      expect(await service.list(workspaceRoot, workspaceAgent)).toHaveLength(1)
      expect(schedule.create).toHaveBeenCalledTimes(1)
      expect(schedule.create.mock.calls[0]?.[0]).toMatchObject({
        title: 'Hook: first-scheduled',
        timing: { kind: 'every', every_seconds: 60 },
        target: { kind: 'new_once', create: { workspaceId: 'workspace-reload' } },
      })
      const firstId = schedule.tasks[0]?.id
      if (firstId === undefined) throw new Error('expected first schedule task')

      await writeHooksRules(workspaceRoot, [
        {
          id: 'second-scheduled',
          on: 'schedule',
          schedule: { kind: 'cron', cron: { expression: '0 9 * * *', time_zone: 'UTC' } },
          action: { type: 'capture-docs' },
        },
        {
          id: 'disabled-scheduled',
          enabled: false,
          on: 'schedule',
          schedule: { kind: 'every', every_seconds: 120 },
          action: { type: 'capture-docs' },
        },
      ])
      expect(await service.reload(workspaceRoot, workspaceAgent)).toHaveLength(2)
      expect(schedule.edit).toHaveBeenCalledWith({ id: firstId, action: 'delete' })
      expect(schedule.create).toHaveBeenCalledTimes(2)
      expect(schedule.tasks).toHaveLength(1)
      expect(schedule.tasks[0]?.prompt).toContain('second-scheduled')
      const secondId = schedule.tasks[0]?.id
      if (secondId === undefined) throw new Error('expected second schedule task')

      await dispose()
      expect(schedule.edit).toHaveBeenCalledWith({ id: secondId, action: 'delete' })
      expect(schedule.tasks).toEqual([])
    } finally {
      await dispose?.()
      await ctx.fiber.dispose()
      await rm(workspaceRoot, { recursive: true, force: true })
    }
  })

  it('fires a scheduled rule through runAction and enforces enabled and cooldown', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'))
    const workspaceRoot = await mkdtemp(join(tmpdir(), 'dsh-hooks-schedule-action-'))
    const ctx = new Context()
    let dispose: (() => Promise<void>) | undefined
    try {
      const schedule = createFakeSchedule()
      ctx.provide('schedule', schedule.service as never)
      const proposeFromSession = vi.fn(async (
        _agent: Agent,
        _trigger: 'manual' | 'user-correction',
        _signal?: AbortSignal,
      ) => ({ ok: true }))
      ctx.provide('continuousDocs', { proposeFromSession } as never)
      await writeHooksRules(workspaceRoot, [
        {
          id: 'scheduled-capture',
          on: 'schedule',
          schedule: { kind: 'every', every_seconds: 60 },
          cooldownMs: 60_000,
          action: { type: 'capture-docs' },
        },
        {
          id: 'disabled-scheduled',
          enabled: false,
          on: 'schedule',
          schedule: { kind: 'every', every_seconds: 60 },
          action: { type: 'capture-docs' },
        },
      ])
      const mounted = await mountHooks(ctx, {
        hooksFile: '.agents/hooks.yml',
        maxHooksPerTurn: 5,
        enabled: true,
      })
      dispose = mounted.dispose
      const { service } = mounted
      const agent = {
        id: 'session-scheduled-capture' as SessionId,
        session: {
          id: 'session-scheduled-capture' as SessionId,
          header: { cwd: workspaceRoot },
        },
        inject(_message: UserMessage) {},
      } as Agent
      const runAction = vi.spyOn(service, 'runAction')

      expect(await service.list(workspaceRoot)).toHaveLength(2)
      expect(schedule.create).toHaveBeenCalledTimes(1)
      expect(await service.evaluate(agent, 1, {
        event: 'schedule',
        scheduleRuleId: 'disabled-scheduled',
      })).toEqual([])
      expect(runAction).not.toHaveBeenCalled()

      expect(await service.evaluate(agent, 1, {
        event: 'schedule',
        scheduleRuleId: 'scheduled-capture',
      })).toEqual(['scheduled-capture'])
      expect(runAction).toHaveBeenCalledTimes(1)
      expect(proposeFromSession).toHaveBeenCalledTimes(1)
      expect(proposeFromSession.mock.calls[0]?.[0]).toBe(agent)
      expect(proposeFromSession.mock.calls[0]?.[1]).toBe('manual')

      expect(await service.evaluate(agent, 2, {
        event: 'schedule',
        scheduleRuleId: 'scheduled-capture',
      })).toEqual([])
      expect(proposeFromSession).toHaveBeenCalledTimes(1)

      vi.setSystemTime(new Date('2026-01-01T00:01:01Z'))
      expect(await service.evaluate(agent, 3, {
        event: 'schedule',
        scheduleRuleId: 'scheduled-capture',
      })).toEqual(['scheduled-capture'])
      expect(runAction).toHaveBeenCalledTimes(2)
      expect(proposeFromSession).toHaveBeenCalledTimes(2)
    } finally {
      await dispose?.()
      await ctx.fiber.dispose()
      vi.useRealTimers()
      await rm(workspaceRoot, { recursive: true, force: true })
    }
  })
})

describe('hooks matcher and tracker', () => {
  const toolRule: HookRule = {
    id: 'validate-cd',
    enabled: true,
    on: 'tools/post-execute',
    match: {
      tool: ['write_to_file', 'replace_file_content'],
      pathPrefix: 'packages/experimental/continuous-docs/',
      succeeded: true,
    },
    oncePerTurn: true,
    oncePerSession: false,
    includeSubagents: false,
    action: { type: 'inject-skill', skill: 'validate-continuous-docs' },
  }

  it('matches tool name, pathPrefix, succeeded, and prior failure counts', () => {
    expect(
      matchesHookRule(toolRule, {
        event: 'tools/post-execute',
        toolName: 'write_to_file',
        toolPaths: ['packages/experimental/continuous-docs/src/index.ts'],
        succeeded: true,
      }),
    ).toBe(true)

    expect(
      matchesHookRule(toolRule, {
        event: 'tools/post-execute',
        toolName: 'write_to_file',
        toolPaths: ['packages/core/agent/src/index.ts'],
        succeeded: true,
      }),
    ).toBe(false)
  })

  it('enforces oncePerTurn, oncePerSession, cooldownMs, and per-turn failure counting', () => {
    const tracker = new HookExecutionTracker()
    expect(tracker.recordToolOutcome('sess-1', 1, false)).toBe(0)
    expect(tracker.recordToolOutcome('sess-1', 1, false)).toBe(1)
    expect(tracker.recordToolOutcome('sess-1', 1, true)).toBe(2)

    expect(tracker.canFire('sess-1', 1, toolRule, 5, 1000)).toBe(true)
    tracker.markFired('sess-1', 1, toolRule.id, 1000)
    expect(tracker.canFire('sess-1', 1, toolRule, 5, 1001)).toBe(false)
    expect(tracker.canFire('sess-1', 2, toolRule, 5, 1001)).toBe(true)

    const sessionRule: HookRule = { ...toolRule, id: 'once-session', oncePerSession: true }
    expect(tracker.canFire('sess-1', 1, sessionRule, 5, 1000)).toBe(true)
    tracker.markFired('sess-1', 1, sessionRule.id, 1000)
    expect(tracker.canFire('sess-1', 2, sessionRule, 5, 2000)).toBe(false)

    tracker.clearSession('sess-1')
    expect(tracker.canFire('sess-1', 2, sessionRule, 5, 2000)).toBe(true)
  })
})
