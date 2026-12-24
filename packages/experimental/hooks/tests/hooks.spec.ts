import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { UserMessage } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import SkillRegistry from '@deepseek-ai/dsh-skill'
import {
  HookExecutionTracker,
  HooksService,
  loadHooksFile,
  matchesHookRule,
  parseHooksDocument,
  resolveWithinWorkspace,
} from '../src/index.ts'
import type { HookRule } from '../src/types.ts'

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
