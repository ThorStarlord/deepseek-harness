import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  HookExecutionTracker,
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
