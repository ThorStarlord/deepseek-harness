/**
 * Model-authored messages to ordinary Web Sessions with runtime-owned sender attribution.
 * @module @deepseek-ai/dsh-tool-session-control
 */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-session-controller'
import { brandString } from '@deepseek-ai/dsh-brand'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { createUserMessage, type ContentBlock } from '@deepseek-ai/dsh-llm'
import type { SessionEvent, SessionId, SessionOrigin } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-subagent'
import { defineTool, ToolArgsError, ToolContextUnavailableError } from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-workspace'

/** Cordis plugin name. */
export const name = 'tool-session-control'
/** Services used by Session message tools. */
export const inject = ['tools', 'sessionController', 'workspaceRegistry']

/** Failures callers distinguish without parsing a display message. */
export type SessionMessageErrorCode =
  | 'SESSION_MESSAGE_SELF'
  | 'SESSION_MESSAGE_ARCHIVED'
  | 'SESSION_MESSAGE_SUBAGENT_OWNED'
  | 'SESSION_MESSAGE_NOT_ORDINARY'

/** Rejection before the target inbox accepted the message; a retry repeats no accepted delivery. */
export class SessionMessageError extends HarnessError {
  override readonly code: SessionMessageErrorCode

  /**
   * @param message - actionable description of the rejected delivery.
   * @param code - stable failure classification.
   * @param options - original cause when converting a dependency failure.
   */
  constructor(message: string, code: SessionMessageErrorCode, options?: ErrorOptions) {
    super(message, code, options)
    this.name = 'SessionMessageError'
    this.code = code
  }
}

/** Stop waiting on shared work at cancellation; the operation itself keeps its owner. */
async function untilAborted<Value>(operation: Promise<Value>, signal: AbortSignal): Promise<Value> {
  signal.throwIfAborted()
  const aborted = Promise.withResolvers<never>()
  const onAbort = (): void => { aborted.reject(signal.reason) }
  signal.addEventListener('abort', onAbort, { once: true })
  try {
    return await Promise.race([operation, aborted.promise])
  } finally {
    signal.removeEventListener('abort', onAbort)
  }
}

const DEFAULT_RECENT_MESSAGES = 6
const MAX_RECENT_MESSAGES = 20
const MAX_RECENT_MESSAGE_CHARS = 1_000

function extractText(content: readonly ContentBlock[]): string {
  return content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n').trim()
}

function collectRecentSessionMessages(
  events: readonly SessionEvent[],
  maxMessages: number,
): Array<{ role: 'user' | 'assistant' | 'tool-error'; text: string }> {
  const collected: Array<{ role: 'user' | 'assistant' | 'tool-error'; text: string }> = []
  const toolNames = new Map<string, string>()
  for (const event of events) {
    if (event.type === 'user/message') {
      const text = extractText(event.data.content)
      if (text.length > 0) collected.push({ role: 'user', text: text.slice(0, MAX_RECENT_MESSAGE_CHARS) })
    } else if (event.type === 'assistant/message') {
      const text = extractText(event.data.message.content)
      if (text.length > 0) collected.push({ role: 'assistant', text: text.slice(0, MAX_RECENT_MESSAGE_CHARS) })
    } else if (event.type === 'tool/call') {
      toolNames.set(event.data.callId, event.data.name)
    } else if (event.type === 'tool/result') {
      const msg = event.data.message
      if (!msg.isError && event.data.error === undefined) continue
      const name = toolNames.get(msg.toolCallId) ?? 'unknown'
      const body = extractText(msg.content) || event.data.error?.reason || event.data.error?.code || ''
      if (body.length > 0) {
        collected.push({ role: 'tool-error', text: `Tool ${name} failed: ${body}`.slice(0, MAX_RECENT_MESSAGE_CHARS) })
      }
    }
  }
  return collected.slice(-maxMessages)
}

/**
 * Register Session discovery, reporting, and message delivery tools for a Web composition.
 * @param ctx - context providing the tool registry, Session controller, and Workspace registry.
 */
export function apply(ctx: Context): void {
  const assertOrdinary = (id: SessionId, origin: SessionOrigin | undefined, toolName: string): void => {
    if (origin !== 'side' && origin !== 'subagent') return
    throw new SessionMessageError(
      `session "${id}" is not an ordinary session and is not available to ${toolName}`,
      'SESSION_MESSAGE_NOT_ORDINARY',
    )
  }

  const assertUnarchived = (id: SessionId): void => {
    if (!ctx.workspaceRegistry.archivedSessionIds.includes(id)) return
    throw new SessionMessageError(
      `session "${id}" is archived; unarchive it before sending a message`,
      'SESSION_MESSAGE_ARCHIVED',
    )
  }

  ctx.tools.register(defineTool({
    name: 'session_send_message',
    host: 'independent',
    description: 'Send a message to an independent session. Use this tool only when the user explicitly asks you to send a message to another session.',
    parameters: {
      session_id: {
        type: 'string',
        required: true,
        description: 'The target session ID.',
      },
      message: {
        type: 'string',
        required: true,
        description: 'Nonblank message to deliver.',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: { message_id: { type: 'string', required: true } },
      },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    presentCall: args => ({
      card: 'generic',
      kind: 'other',
      title: 'Send message',
      rawInput: args.session_id,
      content: [{ type: 'text', text: args.message }],
    }),
    async execute(args, exec) {
      const caller = exec.agent
      if (caller === undefined) throw new ToolContextUnavailableError('session_send_message requires a calling agent')
      if (args.message.trim().length === 0) throw new ToolArgsError(['message must contain non-whitespace text'])
      const id = brandString<SessionId>(args.session_id)
      if (id === caller.id) {
        throw new SessionMessageError('session_send_message requires another session', 'SESSION_MESSAGE_SELF')
      }
      assertUnarchived(id)
      // The controller shares one restoration among its callers and owns the restored Agent.
      const found = await untilAborted(ctx.sessionController.resolveAgent(id), exec.signal)
      if ('error' in found) {
        if (found.error.code !== 'session/agent-busy') throw found.error
        throw new SessionMessageError(
          `session "${id}" is not available to session_send_message`,
          'SESSION_MESSAGE_SUBAGENT_OWNED',
          { cause: found.error },
        )
      }
      exec.signal.throwIfAborted()
      assertOrdinary(id, found.agent.session.header.origin, 'session_send_message')
      assertUnarchived(id)
      // The source is the agent-message kind dsh-subagent declares. The prefix differs from send_message,
      // whose `Agent <name>` senders resolve only inside the recipient's subagent tree.
      const message = createUserMessage({
        content: [{ type: 'text', text: `Session ${caller.id} sent a message: ` }, { type: 'text', text: args.message }],
        source: { kind: 'agent-message', form: 'relay', senderSessionId: caller.id },
      })
      found.agent.steer(message)
      return { message_id: message.id }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'session_list_active',
    host: 'independent',
    description: 'List active, non-archived ordinary sessions in the harness so you can inspect or coordinate across them.',
    parameters: {},
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          sessions: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                session_id: { type: 'string', required: true },
                cwd: { type: 'string' },
                is_self: { type: 'boolean', required: true },
              },
            },
          },
        },
      },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    presentCall: () => ({
      card: 'generic',
      kind: 'other',
      title: 'List active sessions',
      rawInput: '',
      content: [],
    }),
    async execute(_args, exec) {
      const caller = exec.agent
      if (caller === undefined) throw new ToolContextUnavailableError('session_list_active requires a calling agent')
      const agents = ctx.get('agents')
      const archived = new Set(ctx.workspaceRegistry.archivedSessionIds)
      const list = agents === undefined
        ? []
        : [...agents.list()]
          .filter(agent => !archived.has(agent.id)
            && agent.session.header.origin !== 'subagent'
            && agent.session.header.origin !== 'side')
          .map(agent => ({
            session_id: agent.id,
            ...(agent.session.header.cwd === undefined ? {} : { cwd: agent.session.header.cwd }),
            is_self: agent.id === caller.id,
          }))
      return { sessions: list }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'session_read_recent',
    host: 'independent',
    description: 'Read bounded recent messages and tool errors from another ordinary session to inspect progress and report back.',
    parameters: {
      session_id: {
        type: 'string',
        required: true,
        description: 'The target session ID.',
      },
      max_messages: {
        type: 'number',
        description: 'Maximum recent messages to return (1-20, default 6).',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          session_id: { type: 'string', required: true },
          cwd: { type: 'string' },
          messages: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                role: { type: 'string', required: true },
                text: { type: 'string', required: true },
              },
            },
          },
        },
      },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    presentCall: args => ({
      card: 'generic',
      kind: 'other',
      title: 'Read recent session messages',
      rawInput: args.session_id,
      content: [],
    }),
    async execute(args, exec) {
      const caller = exec.agent
      if (caller === undefined) throw new ToolContextUnavailableError('session_read_recent requires a calling agent')
      const id = brandString<SessionId>(args.session_id)
      assertUnarchived(id)
      const found = await untilAborted(ctx.sessionController.resolveAgent(id), exec.signal)
      if ('error' in found) {
        if (found.error.code !== 'session/agent-busy') throw found.error
        throw new SessionMessageError(
          `session "${id}" is not available to session_read_recent`,
          'SESSION_MESSAGE_SUBAGENT_OWNED',
          { cause: found.error },
        )
      }
      exec.signal.throwIfAborted()
      assertOrdinary(id, found.agent.session.header.origin, 'session_read_recent')
      assertUnarchived(id)
      const limit = args.max_messages === undefined
        ? DEFAULT_RECENT_MESSAGES
        : Math.max(1, Math.min(MAX_RECENT_MESSAGES, Math.floor(args.max_messages)))
      const events = await found.agent.session.readEvents()
      return {
        session_id: found.agent.id,
        ...(found.agent.session.header.cwd === undefined ? {} : { cwd: found.agent.session.header.cwd }),
        messages: collectRecentSessionMessages(events, limit),
      }
    },
  }))
}
