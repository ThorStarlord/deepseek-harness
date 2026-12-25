/**
 * Lightweight workspace-scoped memory (`@deepseek-ai/dsh-memory`).
 * Stores transparent, human-readable entries in `.agents/memory.md`,
 * automatically prefetches relevant memories on `agent/pre-step` (gated by
 * `isTrivialPrompt()`), and exposes `memory_remember` / `memory_recall` /
 * `memory_forget` tools plus `/memory` commands.
 * @module @deepseek-ai/dsh-memory
 */

import { Service, type Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type {} from '@deepseek-ai/dsh-agent'
import { CommandDefinitionId, type CommandInvocation, type CommandResult } from '@deepseek-ai/dsh-commands'
import { createUserMessage, type UserMessage } from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-tools'
import {
  forgetEntry,
  formatPrefetchBlock,
  isTrivialPrompt,
  listEntries,
  searchEntries,
  upsertEntry,
} from './store.ts'
import type { MemoryConfig, MemoryEntry, MemoryRecallMatch, RecallStatus } from './types.ts'

export type * from './types.ts'
export {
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
} from './store.ts'

/** Stable Cordis plugin name. */
export const name = 'memory'

/** Required Cordis services. */
export const inject = ['commands', 'tools']

/** Schemastery schema for {@link MemoryConfig}. */
export const Config: z<MemoryConfig> = z.object({
  memoryFile: z.string().min(1).default('.agents/memory.md'),
  prefetchEnabled: z.boolean().default(true),
  maxPrefetchItems: z.number().step(1).min(1).default(5),
  maxPrefetchChars: z.number().step(1).min(200).default(2_000),
  maxEntries: z.number().step(1).min(1).default(200),
})

declare module '@deepseek-ai/cordis' {
  interface Context {
    memory: MemoryService
  }
}

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    memory: {
      kind: 'memory'
      count: number
      ids: string[]
    }
  }
}

const MEMORY_USAGE = 'Usage: /memory [list | search <query> | forget <id>]'

function extractPromptText(messages: readonly UserMessage[]): string {
  const parts: string[] = []
  for (const msg of messages) {
    if (msg.source?.kind !== 'user') continue
    for (const block of msg.content) {
      if (block.type === 'text' && block.text.trim().length > 0) {
        parts.push(block.text.trim())
      }
    }
  }
  return parts.join('\n')
}

/**
 * Service owning `.agents/memory.md` CRUD, lexical recall, and Hermes-style
 * pre-step prefetch.
 */
export class MemoryService extends Service {
  readonly #config: MemoryConfig

  /**
   * @param ctx - Cordis context.
   * @param config - validated plugin configuration.
   */
  constructor(ctx: Context, config: MemoryConfig) {
    super(ctx, 'memory')
    this.#config = config
  }

  /** Return all stored entries for `workspaceRoot`. */
  list(workspaceRoot: string): Promise<MemoryEntry[]> {
    return listEntries(workspaceRoot, this.#config.memoryFile)
  }

  /** Insert or update one memory entry in `workspaceRoot`. */
  remember(
    workspaceRoot: string,
    entry: Omit<MemoryEntry, 'id' | 'updatedAt'> & { id: string },
  ): Promise<MemoryEntry> {
    return upsertEntry(workspaceRoot, this.#config.memoryFile, entry, this.#config.maxEntries)
  }

  /** Search stored entries lexically. */
  async recall(workspaceRoot: string, query: string, maxItems?: number): Promise<MemoryRecallMatch[]> {
    const entries = await this.list(workspaceRoot)
    return searchEntries(entries, query, maxItems ?? this.#config.maxPrefetchItems)
  }

  /** Delete one memory entry by id. */
  forget(workspaceRoot: string, id: string): Promise<boolean> {
    return forgetEntry(workspaceRoot, this.#config.memoryFile, id)
  }

  /**
   * Run Hermes-style automatic prefetch for `query`, returning a formatted block
   * and {@link RecallStatus} or `undefined` when skipped/unmatched.
   * @param workspaceRoot - absolute workspace directory.
   * @param query - current user prompt text.
   * @returns formatted prefetch block and status, or `undefined`.
   */
  async prefetch(
    workspaceRoot: string,
    query: string,
  ): Promise<{ text: string; status: RecallStatus } | undefined> {
    if (!this.#config.prefetchEnabled || isTrivialPrompt(query)) return undefined
    const matches = await this.recall(workspaceRoot, query, this.#config.maxPrefetchItems)
    const text = formatPrefetchBlock(matches, this.#config.maxPrefetchChars)
    if (!text) return undefined
    return {
      text,
      status: {
        count: matches.length,
        ids: matches.map(m => m.entry.id),
      },
    }
  }
}

async function handleMemoryCommand(
  service: MemoryService,
  invocation: CommandInvocation,
): Promise<CommandResult> {
  const cwd = invocation.agent.session.header.cwd
  if (!cwd) {
    return { kind: 'error', text: 'No workspace directory is attached to this session.' }
  }

  const raw = invocation.rawInput.trim()
  const [subcommand = 'list', ...rest] = raw.split(/\s+/).filter(Boolean)

  if (subcommand === 'list') {
    const entries = await service.list(cwd)
    if (entries.length === 0) {
      return { kind: 'success', text: 'No workspace memories stored in .agents/memory.md.' }
    }
    const lines = entries.map(e => `- ${e.id}${e.tags.length ? ` [${e.tags.join(', ')}]` : ''}: ${e.content}`)
    return { kind: 'success', text: `Workspace memories (${entries.length}):\n${lines.join('\n')}` }
  }

  if (subcommand === 'search') {
    const query = rest.join(' ').trim()
    if (!query) return { kind: 'error', text: `Search query is required. ${MEMORY_USAGE}` }
    const matches = await service.recall(cwd, query)
    if (matches.length === 0) {
      return { kind: 'success', text: `No memories matched "${query}".` }
    }
    const lines = matches.map(m => `- ${m.entry.id} (score ${m.score}): ${m.entry.content}`)
    return { kind: 'success', text: `Matched memories (${matches.length}):\n${lines.join('\n')}` }
  }

  if (subcommand === 'forget') {
    const id = rest[0]
    if (!id) return { kind: 'error', text: `Memory id is required. ${MEMORY_USAGE}` }
    const removed = await service.forget(cwd, id)
    return removed
      ? { kind: 'success', text: `Forgot memory "${id}".` }
      : { kind: 'error', text: `Memory "${id}" not found.` }
  }

  return { kind: 'error', text: `Unknown subcommand "${subcommand}". ${MEMORY_USAGE}` }
}

/**
 * Mount `MemoryService`, wire Hermes-style `agent/pre-step` prefetch, and
 * register `/memory` commands.
 * @param ctx - Cordis context.
 * @param config - validated plugin configuration.
 */
export function apply(ctx: Context, config: MemoryConfig): void {
  const service = new MemoryService(ctx, config)

  ctx.on('agent/pre-step', async (payload, next) => {
    const decision = await next()
    if (decision.kind !== 'enter') return decision
    if (payload.agent.session.header.origin === 'subagent') return decision
    const cwd = payload.agent.session.header.cwd
    if (!cwd) return decision

    try {
      const promptText = extractPromptText(decision.messages)
      const prefetched = await service.prefetch(cwd, promptText)
      if (!prefetched) return decision

      const memoryMessage = createUserMessage({
        content: [{ type: 'text', text: prefetched.text }],
        source: {
          kind: 'memory',
          count: prefetched.status.count,
          ids: prefetched.status.ids,
        },
      })
      return {
        ...decision,
        messages: [...decision.messages, memoryMessage],
      }
    } catch (error) {
      ctx.logger('memory').warn('Memory prefetch failed on agent/pre-step: %s', String(error))
      return decision
    }
  })

  ctx.effect(() => ctx.commands.register({
    definitionId: CommandDefinitionId('@deepseek-ai/dsh-memory'),
    name: 'memory',
    description: 'List, search, or forget workspace memories in .agents/memory.md',
    input: { hint: '[list | search <query> | forget <id>]' },
    recordInput: false,
    handler: invocation => handleMemoryCommand(service, invocation),
  }))
}
