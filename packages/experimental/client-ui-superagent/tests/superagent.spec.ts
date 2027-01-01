import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { describe, expect, it } from 'vitest'
import * as SuperagentHost from '../src/index.ts'
import { parseSuperagentAddress, superagentAddress } from '../src/client/resource.ts'

describe('client-ui-superagent', () => {
  it('round-trips Superagent resource addresses and rejects malformed ones', () => {
    const id = 'sess-super-1' as SessionId
    const address = superagentAddress(id)
    expect(address).toBe('dsh-resource://superagent/session/sess-super-1')
    expect(parseSuperagentAddress(address)).toBe(id)
    expect(parseSuperagentAddress('dsh-resource://sidechat/session/sess-1')).toBeUndefined()
    expect(parseSuperagentAddress('dsh-resource://superagent/session/')).toBeUndefined()
    expect(parseSuperagentAddress('dsh-resource://superagent/session/bad/path')).toBeUndefined()
  })

  it('contributes the coordinator system-prompt section only when session_list_active is registered', async () => {
    const ctx = new Context()
    try {
      const sections = new Map<string, { text: () => string }>()
      const registeredTools = new Set<string>()
      ctx.provide('systemPrompt', {
        getSectionOrder: () => 50,
        section(def: { name: string; text: () => string }) {
          sections.set(def.name, def)
          return () => { sections.delete(def.name) }
        },
      } as never)
      ctx.provide('tools', {
        get(name: string) {
          return registeredTools.has(name) ? { name } : undefined
        },
      } as never)

      const fiber = await ctx.plugin(SuperagentHost)
      const section = sections.get(SuperagentHost.SUPERAGENT_PROMPT_SECTION_ID)
      expect(section).toBeDefined()
      expect(section?.text()).toBe('')

      registeredTools.add('session_list_active')
      const active = section?.text() ?? ''
      expect(active).toContain('session_list_active')
      expect(active).toContain('session_read_recent')
      expect(active).toContain('session_send_message')

      await fiber.dispose()
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('enables tool-session-control and mounts ui-superagent in cordis.patch.yml', async () => {
    const patchPath = resolve(import.meta.dirname, '..', 'cordis.patch.yml')
    const raw = await readFile(patchPath, 'utf8')
    expect(raw).toContain('id: tool-session-control')
    expect(raw).toContain('disabled: false')
    expect(raw).toContain('./lib/index.js')
  })

  it('reads bounded USER.md when present and returns empty string when missing', () => {
    expect(SuperagentHost.readUserProfile(resolve(import.meta.dirname, '__nonexistent_dsh_home__'))).toBe('')
  })

  it('stages, applies, and dismisses USER.pending.md updates without overwriting USER.md prematurely', async () => {
    const tempHome = await mkdtemp(join(tmpdir(), 'dsh-superagent-profile-'))
    try {
      SuperagentHost.stageUserProfileUpdate('# User Profile\n- Prefers concise answers', 'Observed preference', tempHome)
      expect(SuperagentHost.readUserProfile(tempHome)).toBe('')
      expect(SuperagentHost.readPendingUserProfile(tempHome)).toContain('Observed preference')

      expect(SuperagentHost.applyPendingUserProfile(tempHome)).toBe(true)
      expect(SuperagentHost.readUserProfile(tempHome)).toBe('# User Profile\n- Prefers concise answers')
      expect(SuperagentHost.readPendingUserProfile(tempHome)).toBe('')

      SuperagentHost.stageUserProfileUpdate('# Replaced', 'Bad update', tempHome)
      expect(SuperagentHost.dismissPendingUserProfile(tempHome)).toBe(true)
      expect(SuperagentHost.readPendingUserProfile(tempHome)).toBe('')
      expect(SuperagentHost.readUserProfile(tempHome)).toBe('# User Profile\n- Prefers concise answers')
    } finally {
      await rm(tempHome, { recursive: true, force: true })
    }
  })

  it('parses /dream consolidation JSON and appends human-readable entries to DREAMS.md', async () => {
    expect(SuperagentHost.parseDreamResponse('{"changed": false, "summary": "Already up to date."}')).toEqual({
      changed: false,
      summary: 'Already up to date.',
    })
    expect(SuperagentHost.parseDreamResponse('```json\n{"changed": true, "summary": "Pruned old item", "content": "# User Profile\\nUpdated"}\n```')).toEqual({
      changed: true,
      summary: 'Pruned old item',
      content: '# User Profile\nUpdated',
    })
    expect(SuperagentHost.parseDreamResponse('not json').changed).toBe(false)

    const tempHome = await mkdtemp(join(tmpdir(), 'dsh-superagent-dream-'))
    try {
      const diaryPath = SuperagentHost.appendDreamDiary({
        timestamp: '2027-01-01T05:00:00Z',
        sessionsScanned: 3,
        status: 'applied',
        summary: 'Consolidated project notes.',
      }, tempHome)
      const content = await readFile(diaryPath, 'utf8')
      expect(content).toContain('# Dream Diary')
      expect(content).toContain('[applied] (3 session(s)): Consolidated project notes.')
    } finally {
      await rm(tempHome, { recursive: true, force: true })
    }
  })

  it('reads only active ordinary unarchived sessions for /dream', async () => {
    const tempHome = await mkdtemp(join(tmpdir(), 'dsh-superagent-dream-scope-'))
    const previousHome = process.env.DSH_HOME
    process.env.DSH_HOME = tempHome
    const ctx = new Context()
    try {
      let dreamHandler: ((invocation: unknown) => Promise<unknown>) | undefined
      let capturedPrompt = ''
      ctx.provide('systemPrompt', {
        getSectionOrder: () => 50,
        section: () => () => {},
      } as never)
      ctx.provide('tools', { get: () => undefined } as never)
      ctx.provide('commands', {
        register: (definition: { name: string; handler: (invocation: unknown) => Promise<unknown> }) => {
          if (definition.name === 'dream') dreamHandler = definition.handler
          return () => {}
        },
      } as never)
      ctx.provide('llm', {
        prepareCall: async () => ({
          config: { provider: 'fixture', model: 'dream' },
          async * stream(options: { messages: Array<{ content: Array<{ text: string }> }> }) {
            capturedPrompt = options.messages[0]?.content[0]?.text ?? ''
            yield { type: 'text-delta', index: 0, text: '{"changed":false,"summary":"No changes."}' }
            yield { type: 'finish', reason: { kind: 'stop' } }
          },
        }),
      } as never)

      const sessionAgent = (id: string, text: string, origin?: 'side') => ({
        id,
        session: {
          id,
          header: { cwd: `/workspace/${id}`, ...(origin === undefined ? {} : { origin }) },
          readEvents: async () => ([{
            type: 'user/message',
            data: { source: { kind: 'user' }, content: [{ type: 'text', text }] },
          }] as never),
        },
        model: { current: () => ({ provider: 'fixture', model: 'dream' }) },
      })
      const caller = sessionAgent('caller', 'CALLER-MARKER')
      const ordinary = sessionAgent('ordinary', 'ORDINARY-MARKER')
      const side = sessionAgent('side-chat', 'SIDE-MARKER', 'side')
      const archived = sessionAgent('archived', 'ARCHIVED-MARKER')
      ctx.provide('agents', { list: () => [caller, ordinary, side, archived] } as never)
      ctx.provide('workspaceRegistry', { archivedSessionIds: ['archived'] } as never)

      await ctx.plugin(SuperagentHost)
      expect(dreamHandler).toBeDefined()
      await dreamHandler!({ rawInput: 'run', agent: caller, signal: new AbortController().signal })
      expect(capturedPrompt).toContain('CALLER-MARKER')
      expect(capturedPrompt).toContain('ORDINARY-MARKER')
      expect(capturedPrompt).not.toContain('SIDE-MARKER')
      expect(capturedPrompt).not.toContain('ARCHIVED-MARKER')
    } finally {
      await ctx.fiber.dispose()
      if (previousHome === undefined) delete process.env.DSH_HOME
      else process.env.DSH_HOME = previousHome
      await rm(tempHome, { recursive: true, force: true })
    }
  })
})
