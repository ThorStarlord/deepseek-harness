import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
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
    expect(raw).toContain('@deepseek-ai/dsh-client-ui-superagent')
  })
})
