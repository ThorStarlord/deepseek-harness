import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import CommandRuntime from '@deepseek-ai/dsh-commands'
import { createUserMessage, type UserMessage } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools'
import {
  apply,
  forgetEntry,
  formatPrefetchBlock,
  isTrivialPrompt,
  listEntries,
  parseMemoryFile,
  resolveWithinWorkspace,
  sanitizeMemoryId,
  searchEntries,
  serializeMemoryFile,
  upsertEntry,
} from '../src/index.ts'
import type { MemoryConfig } from '../src/types.ts'

function createConfig(overrides: Partial<MemoryConfig> = {}): MemoryConfig {
  return {
    memoryFile: '.agents/memory.md',
    prefetchEnabled: true,
    maxPrefetchItems: 5,
    maxPrefetchChars: 2_000,
    maxEntries: 200,
    ...overrides,
  }
}

function createAgent(workspaceRoot: string, id = 'session-memory'): Agent {
  const agent = { id: id as SessionId } as Agent
  Object.assign(agent, {
    session: {
      id: id as SessionId,
      header: { cwd: workspaceRoot, origin: 'user' },
      append: () => undefined,
    },
  })
  return agent
}

function toolContext(agent: Agent): ToolRunContext {
  return { agent, signal: new AbortController().signal } as ToolRunContext
}

async function mountMemory(): Promise<{ ctx: Context; tools: Map<string, ToolDefinition> }> {
  const ctx = new Context()
  const tools = new Map<string, ToolDefinition>()
  ctx.provide('tools', {
    register(definition: ToolDefinition) {
      tools.set(definition.name, definition)
      return () => {
        tools.delete(definition.name)
      }
    },
  } as never)
  await ctx.plugin(CommandRuntime)
  apply(ctx, createConfig())
  return { ctx, tools }
}

function textOf(message: UserMessage): string {
  return message.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n')
}

function renderedText(tool: ToolDefinition, args: unknown, value: unknown): string {
  return tool.output.render(args, value as never)
    .flatMap(block => block.type === 'text' ? [block.text] : [])
    .join('\n')
}

const codenameEntry = {
  id: 'release-codename',
  tags: ['codename', 'release'],
  sessionId: 'session-origin',
  content: 'The release codename for this workspace is Moonlit Otter.',
}

const parkedBranchEntry = {
  id: 'parked-superagent-supervision-fixes',
  tags: ['git', 'review', 'home-activity'],
  content: 'Branch claude/superagent-supervision-fixes has staged changes in packages/interaction/command-home-activity. Review them to decide whether to finish, rebase onto master, or archive; keep the main checkout read-only.',
}

describe('memory store & Hermes trivial-prompt gate', () => {
  let workspaceRoot: string

  beforeEach(async () => {
    workspaceRoot = await mkdtemp(join(tmpdir(), 'dsh-memory-'))
  })

  afterEach(async () => {
    await rm(workspaceRoot, { recursive: true, force: true })
  })

  it('filters trivial prompts and slash commands while admitting real queries', () => {
    expect(isTrivialPrompt('')).toBe(true)
    expect(isTrivialPrompt('yes!')).toBe(true)
    expect(isTrivialPrompt('Thanks :)')).toBe(true)
    expect(isTrivialPrompt('/memory list')).toBe(true)
    expect(isTrivialPrompt('go')).toBe(true)
    expect(isTrivialPrompt('Fix the Windows symlink error in continuous-docs')).toBe(false)
  })

  it('rejects paths escaping the workspace root', () => {
    expect(() => resolveWithinWorkspace(workspaceRoot, '../memory.md')).toThrow(/escapes workspace root/)
    expect(() => resolveWithinWorkspace(workspaceRoot, '/etc/memory.md')).toThrow(/workspace-relative/)
  })

  it('upserts, round-trips, searches lexically, and forgets entries cleanly', async () => {
    expect(sanitizeMemoryId('Windows Hook 0xC0000022!')).toBe('windows-hook-0xc0000022')
    expect(await listEntries(workspaceRoot, '.agents/memory.md')).toEqual([])

    const e1 = await upsertEntry(
      workspaceRoot,
      '.agents/memory.md',
      {
        id: 'windows-git-hook-msys',
        tags: ['windows', 'git'],
        sessionId: 'sess-1',
        content: 'Git hooks fail on Windows with 0xC0000022; run pre-commit checks directly.',
      },
      10,
    )
    await upsertEntry(
      workspaceRoot,
      '.agents/memory.md',
      {
        id: 'main-checkout-branch',
        tags: ['git', 'worktree'],
        content: 'Main checkout is parked on claude/superagent-supervision-fixes.',
      },
      10,
    )

    const loaded = await listEntries(workspaceRoot, '.agents/memory.md')
    expect(loaded).toHaveLength(2)
    expect(parseMemoryFile(serializeMemoryFile(loaded))).toEqual(loaded)

    const matches = searchEntries(loaded, 'Why did git fail on windows with 0xC0000022?', 5)
    expect(matches[0]?.entry.id).toBe(e1.id)

    const block = formatPrefetchBlock(matches, 1_000)
    expect(block).toContain('[Memory recall:')
    expect(block).toContain('windows-git-hook-msys')

    expect(await forgetEntry(workspaceRoot, '.agents/memory.md', e1.id)).toBe(true)
    expect(await forgetEntry(workspaceRoot, '.agents/memory.md', e1.id)).toBe(false)
    expect((await listEntries(workspaceRoot, '.agents/memory.md')).map(e => e.id)).toEqual([
      'main-checkout-branch',
    ])
  })
})

describe('memory tools', () => {
  let workspaceRoot: string

  beforeEach(async () => {
    workspaceRoot = await mkdtemp(join(tmpdir(), 'dsh-memory-tools-'))
  })

  afterEach(async () => {
    await rm(workspaceRoot, { recursive: true, force: true })
  })

  it('registers memory_remember, memory_recall, and memory_forget with agent-scoped storage', async () => {
    const { ctx, tools } = await mountMemory()
    try {
      expect([...tools.keys()].sort()).toEqual(['memory_forget', 'memory_recall', 'memory_remember'])
      const agent = createAgent(workspaceRoot, 'session-tools')
      const exec = toolContext(agent)
      const remember = tools.get('memory_remember')
      const recall = tools.get('memory_recall')
      const forget = tools.get('memory_forget')
      if (remember === undefined || recall === undefined || forget === undefined) {
        throw new Error('expected memory tools to be registered')
      }

      const remembered = await remember.execute({
        id: 'release-codename',
        tags: ['Codename', 'release'],
        content: 'The release codename for this workspace is Moonlit Otter.',
      }, exec)
      expect(remembered).toMatchObject({
        id: 'release-codename',
        tags: ['codename', 'release'],
        sessionId: 'session-tools',
        content: 'The release codename for this workspace is Moonlit Otter.',
      })
      expect(renderedText(remember, { id: 'release-codename' }, remembered)).toContain(
        'Stored workspace memory "release-codename"',
      )
      expect(await listEntries(workspaceRoot, '.agents/memory.md')).toEqual([
        expect.objectContaining({
          id: 'release-codename',
          tags: ['codename', 'release'],
          sessionId: 'session-tools',
          content: 'The release codename for this workspace is Moonlit Otter.',
        }),
      ])

      const recalled = await recall.execute({ query: 'What is the release codename?', limit: 3 }, exec)
      expect(recalled).toMatchObject({
        query: 'What is the release codename?',
        matches: [{
          id: 'release-codename',
          tags: ['codename', 'release'],
          content: 'The release codename for this workspace is Moonlit Otter.',
        }],
      })
      expect(renderedText(recall, { query: 'What is the release codename?' }, recalled)).toContain(
        'Matched memories (1):',
      )
      expect(await recall.execute({ query: 'unrelated astronomy topic' }, exec)).toMatchObject({ matches: [] })

      expect(await forget.execute({ id: 'release-codename' }, exec)).toEqual({
        id: 'release-codename',
        removed: true,
      })
      expect(renderedText(forget, { id: 'release-codename' }, { id: 'release-codename', removed: true })).toBe(
        'Forgot memory "release-codename".',
      )
      expect(await listEntries(workspaceRoot, '.agents/memory.md')).toEqual([])
    } finally {
      await ctx.fiber.dispose()
    }
  })
})

describe('memory pre-step prefetch', () => {
  let workspaceRoot: string

  beforeEach(async () => {
    workspaceRoot = await mkdtemp(join(tmpdir(), 'dsh-memory-prefetch-'))
    await upsertEntry(workspaceRoot, '.agents/memory.md', codenameEntry, 200)
  })

  afterEach(async () => {
    await rm(workspaceRoot, { recursive: true, force: true })
  })

  it('appends matching memory context to the current step decision', async () => {
    const { ctx } = await mountMemory()
    try {
      const agent = createAgent(workspaceRoot, 'session-prefetch')
      const prompt = createUserMessage({
        content: [{ type: 'text', text: 'What is the release codename for this workspace?' }],
        source: { kind: 'user' },
      })
      const decision = await ctx.waterfall('agent/pre-step', {
        agent,
        messages: [prompt],
        turn: 1,
        step: 1,
        signal: new AbortController().signal,
        modelSelection: { provider: 'mock', model: 'mock' },
      }, async () => ({ kind: 'enter' as const, messages: [prompt] }))

      expect(decision.kind).toBe('enter')
      if (decision.kind !== 'enter') throw new Error('expected enter decision')
      expect(decision.messages).toHaveLength(2)
      expect(decision.messages[0]).toBe(prompt)
      const injected = decision.messages[1]
      expect(injected?.source).toEqual({
        kind: 'memory',
        count: 1,
        ids: ['release-codename'],
      })
      if (injected === undefined) throw new Error('expected memory message')
      expect(textOf(injected)).toContain('[Memory recall: 1 entry]')
      expect(textOf(injected)).toContain('Moonlit Otter')
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('skips prefetch for yes! and /memory list prompts', async () => {
    const { ctx } = await mountMemory()
    try {
      const agent = createAgent(workspaceRoot, 'session-trivial')
      for (const text of ['yes!', '/memory list']) {
        const prompt = createUserMessage({
          content: [{ type: 'text', text }],
          source: { kind: 'user' },
        })
        const decision = await ctx.waterfall('agent/pre-step', {
          agent,
          messages: [prompt],
          turn: 1,
          step: 1,
          signal: new AbortController().signal,
          modelSelection: { provider: 'mock', model: 'mock' },
        }, async () => ({ kind: 'enter' as const, messages: [prompt] }))

        expect(decision.kind).toBe('enter')
        if (decision.kind !== 'enter') throw new Error('expected enter decision')
        expect(decision.messages).toHaveLength(1)
        expect(decision.messages[0]).toBe(prompt)
      }
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('does not prefetch for an unrelated prompt that only shares stop words', async () => {
    await upsertEntry(workspaceRoot, '.agents/memory.md', parkedBranchEntry, 200)
    const { ctx } = await mountMemory()
    try {
      const agent = createAgent(workspaceRoot, 'session-prefetch-stop-words')
      const prompt = createUserMessage({
        content: [{ type: 'text', text: 'Please update the exporter to include the new tests in this directory.' }],
        source: { kind: 'user' },
      })
      const decision = await ctx.waterfall('agent/pre-step', {
        agent,
        messages: [prompt],
        turn: 1,
        step: 1,
        signal: new AbortController().signal,
        modelSelection: { provider: 'mock', model: 'mock' },
      }, async () => ({ kind: 'enter' as const, messages: [prompt] }))

      expect(decision.kind).toBe('enter')
      if (decision.kind !== 'enter') throw new Error('expected enter decision')
      expect(decision.messages).toEqual([prompt])
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('keeps stored memories isolated to their workspace', async () => {
    const otherWorkspace = await mkdtemp(join(tmpdir(), 'dsh-memory-other-workspace-'))
    try {
      await upsertEntry(otherWorkspace, '.agents/memory.md', {
        id: 'other-workspace-secret',
        tags: ['isolation'],
        content: 'The secret token for the other workspace is Zylek-72-Birch.',
      }, 200)
      const { ctx } = await mountMemory()
      try {
        expect((await listEntries(workspaceRoot, '.agents/memory.md')).map(entry => entry.id)).toEqual(['release-codename'])
        expect((await listEntries(otherWorkspace, '.agents/memory.md')).map(entry => entry.id)).toEqual(['other-workspace-secret'])

        const agent = createAgent(workspaceRoot, 'session-isolation')
        const prompt = createUserMessage({
          content: [{ type: 'text', text: 'What is the secret token Zylek-72-Birch?' }],
          source: { kind: 'user' },
        })
        const decision = await ctx.waterfall('agent/pre-step', {
          agent,
          messages: [prompt],
          turn: 1,
          step: 1,
          signal: new AbortController().signal,
          modelSelection: { provider: 'mock', model: 'mock' },
        }, async () => ({ kind: 'enter' as const, messages: [prompt] }))

        expect(decision.kind).toBe('enter')
        if (decision.kind !== 'enter') throw new Error('expected enter decision')
        expect(decision.messages).toEqual([prompt])
      } finally {
        await ctx.fiber.dispose()
      }
    } finally {
      await rm(otherWorkspace, { recursive: true, force: true })
    }
  })
})

describe('memory commands', () => {
  let workspaceRoot: string

  beforeEach(async () => {
    workspaceRoot = await mkdtemp(join(tmpdir(), 'dsh-memory-commands-'))
    await upsertEntry(workspaceRoot, '.agents/memory.md', codenameEntry, 200)
  })

  afterEach(async () => {
    await rm(workspaceRoot, { recursive: true, force: true })
  })

  it('lists, searches, and forgets entries through /memory commands', async () => {
    const { ctx } = await mountMemory()
    try {
      const agent = createAgent(workspaceRoot, 'session-commands')
      const signal = new AbortController().signal

      const listed = await ctx.commands.execute(agent, '/memory list', [], signal)
      expect(listed?.result.kind).toBe('success')
      expect(listed?.result.text).toContain('Workspace memories (1):')
      expect(listed?.result.text).toContain('release-codename')
      expect(listed?.result.text).toContain('Moonlit Otter')

      const searched = await ctx.commands.execute(agent, '/memory search Moonlit codename', [], signal)
      expect(searched?.result.kind).toBe('success')
      expect(searched?.result.text).toContain('Matched memories (1):')
      expect(searched?.result.text).toContain('release-codename')

      const forgotten = await ctx.commands.execute(agent, '/memory forget release-codename', [], signal)
      expect(forgotten?.result).toEqual({ kind: 'success', text: 'Forgot memory "release-codename".' })
      expect(await listEntries(workspaceRoot, '.agents/memory.md')).toEqual([])

      const empty = await ctx.commands.execute(agent, '/memory list', [], signal)
      expect(empty?.result).toEqual({
        kind: 'success',
        text: 'No workspace memories stored in .agents/memory.md.',
      })
    } finally {
      await ctx.fiber.dispose()
    }
  })
})
