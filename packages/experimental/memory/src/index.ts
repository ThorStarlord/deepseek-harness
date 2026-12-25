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
import { defineTool, ToolContextUnavailableError, type ToolRunContext } from '@deepseek-ai/dsh-tools'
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

function requireAgentWorkspace(exec: ToolRunContext, toolName: string): { cwd: string; sessionId: string } {
  if (exec.agent === undefined) {
    throw new ToolContextUnavailableError(`${toolName} requires an owning agent session`)
  }
  const cwd = exec.agent.session.header.cwd
  if (!cwd) {
    throw new ToolContextUnavailableError(`${toolName} requires a workspace directory`)
  }
  return { cwd, sessionId: exec.agent.session.id }
}

function extractPromptText(messages: readonly UserMessage[]): string {
  const parts: string[] = []
  for (const msg of messages) {
    if (msg.source.kind !== 'user') continue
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

  ctx.tools.register(defineTool({
    name: 'memory_remember',
    description: 'Store a concise, durable workspace memory in .agents/memory.md. Use this for project conventions, stable facts, or workflows that should be recalled in future sessions.',
    parameters: {
      content: {
        type: 'string',
        required: true,
        description: 'Concise fact or workflow to remember for this workspace.',
      },
      id: {
        type: 'string',
        description: 'Optional kebab-case identifier. Derived from content when omitted.',
      },
      tags: {
        type: 'array',
        items: { type: 'string' },
        description: 'Optional lowercase topic tags used for recall weighting.',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          id: { type: 'string', required: true },
          tags: { type: 'array', required: true, items: { type: 'string' } },
          updatedAt: { type: 'string', required: true },
          sessionId: { type: 'string' },
          content: { type: 'string', required: true },
        },
      },
      render: (_args, value) => [{
        type: 'text',
        text: `Stored workspace memory "${value.id}" in .agents/memory.md.`,
      }],
    },
    async execute({ content, id, tags }, exec) {
      const { cwd, sessionId } = requireAgentWorkspace(exec, 'memory_remember')
      const entry = await service.remember(cwd, {
        id: id ?? content,
        tags: tags ?? [],
        sessionId,
        content,
      })
      return {
        id: entry.id,
        tags: entry.tags,
        updatedAt: entry.updatedAt,
        ...(entry.sessionId === undefined ? {} : { sessionId: entry.sessionId }),
        content: entry.content,
      }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'memory_recall',
    description: 'Search saved workspace memories in .agents/memory.md by id, tags, and content keywords. Use this when recalling a project fact or convention.',
    parameters: {
      query: {
        type: 'string',
        required: true,
        description: 'Topic, keywords, id, or tag to search for.',
      },
      limit: {
        type: 'integer',
        description: 'Maximum number of matching memories to return.',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          query: { type: 'string', required: true },
          matches: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                id: { type: 'string', required: true },
                score: { type: 'number', required: true },
                tags: { type: 'array', required: true, items: { type: 'string' } },
                updatedAt: { type: 'string', required: true },
                content: { type: 'string', required: true },
              },
            },
          },
        },
      },
      render: (_args, value) => [{
        type: 'text',
        text: value.matches.length === 0
          ? `No memories matched "${value.query}".`
          : `Matched memories (${value.matches.length}):\n${value.matches
            .map(match => `- ${match.id} (score ${match.score}): ${match.content}`)
            .join('\n')}`,
      }],
    },
    async execute({ query, limit }, exec) {
      const { cwd } = requireAgentWorkspace(exec, 'memory_recall')
      const maxItems = limit === undefined ? undefined : Math.max(1, Math.floor(limit))
      const matches = await service.recall(cwd, query, maxItems)
      return {
        query,
        matches: matches.map(({ entry, score }) => ({
          id: entry.id,
          score,
          tags: entry.tags,
          updatedAt: entry.updatedAt,
          content: entry.content,
        })),
      }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'memory_forget',
    description: 'Delete one saved workspace memory from .agents/memory.md by its id.',
    parameters: {
      id: {
        type: 'string',
        required: true,
        description: 'Exact memory id to delete.',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          id: { type: 'string', required: true },
          removed: { type: 'boolean', required: true },
        },
      },
      render: (_args, value) => [{
        type: 'text',
        text: value.removed ? `Forgot memory "${value.id}".` : `Memory "${value.id}" was not found.`,
      }],
    },
    async execute({ id }, exec) {
      const { cwd } = requireAgentWorkspace(exec, 'memory_forget')
      return { id, removed: await service.forget(cwd, id) }
    },
  }))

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
      ctx.logger.warn('memory: prefetch failed on agent/pre-step: %s', String(error))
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
