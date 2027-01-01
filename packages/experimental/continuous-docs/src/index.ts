/**
 * Continuous documentation and skill-capture plugin.
 * Observes `agent/turn-stopping` for user corrections, extracts structured
 * `AGENTS.md` rule or `.agents/skills/<name>/SKILL.md` proposals via `ctx.llm`,
 * stages them under `.agents/inbox/`, and exposes `/inbox` commands plus the
 * `ctx.continuousDocs` service for review, promotion, and future hook triggers.
 * @module @deepseek-ai/dsh-continuous-docs
 */

import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { Service, type Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { AuxiliaryModel, type AuxiliarySlot } from '@deepseek-ai/dsh-auxiliary-model'
import { CommandDefinitionId, type CommandInvocation, type CommandResult } from '@deepseek-ai/dsh-commands'
import type { ConfigureCall, ContentBlock } from '@deepseek-ai/dsh-llm'
import type { SessionEvent, SessionId } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-skill'
import { extractProposal, hasFailureCandidate, hasUserCorrectionCandidate } from './extractor.ts'
import {
  applyProposal,
  buildProposalId,
  dismissProposal,
  listProposals,
  writeProposal,
} from './inbox.ts'
import type {
  ContinuousDocsConfig,
  DocProposal,
  ProposalTrigger,
  TurnExcerptMessage,
} from './types.ts'

export type * from './types.ts'
export {
  applyProposal,
  buildProposalId,
  dismissProposal,
  getProposal,
  listProposals,
  parseProposal,
  resolveWithinWorkspace,
  sanitizeSlug,
  serializeProposal,
  writeProposal,
} from './inbox.ts'
export { extractProposal, hasFailureCandidate, hasUserCorrectionCandidate, parseExtractionResponse } from './extractor.ts'

/** Stable Cordis plugin name. */
export const name = 'continuous-docs'

/** Required Cordis services. */
export const inject = ['llm', 'commands']

/** Schemastery schema for {@link ContinuousDocsConfig}. */
export const Config: z<ContinuousDocsConfig> = z.object({
  inboxDir: z.string().min(1).default('.agents/inbox'),
  provider: z.string().required(false),
  model: z.string().required(false),
  maxExcerptMessages: z.number().step(1).min(1).default(8),
  maxMessageChars: z.number().step(1).min(1).default(1_500),
  maxDocChars: z.number().step(1).min(1).default(24_000),
  autoCapture: z.boolean().default(true),
})

declare module '@deepseek-ai/cordis' {
  interface Context {
    continuousDocs: ContinuousDocsService
  }
}

const INBOX_USAGE = 'Usage: /inbox [list | apply <id> | dismiss <id> | capture]'

function extractTextFromContent(content: readonly ContentBlock[]): string {
  return content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n')
}

function collectExcerpt(
  events: readonly SessionEvent[],
  maxMessages: number,
  maxChars: number,
): TurnExcerptMessage[] {
  const collected: TurnExcerptMessage[] = []
  const toolNamesByCallId = new Map<string, string>()

  for (const event of events) {
    if (event.type === 'user/message') {
      if (event.data.source.kind !== 'user') continue
      const text = extractTextFromContent(event.data.content).trim()
      if (text.length > 0) {
        collected.push({ role: 'user', text: text.slice(0, maxChars) })
      }
    } else if (event.type === 'assistant/message') {
      const text = extractTextFromContent(event.data.message.content).trim()
      if (text.length > 0) {
        collected.push({ role: 'assistant', text: text.slice(0, maxChars) })
      }
    } else if (event.type === 'tool/call') {
      toolNamesByCallId.set(event.data.callId, event.data.name)
    } else if (event.type === 'tool/result') {
      const msg = event.data.message
      if (!msg.isError && event.data.error === undefined) continue
      const toolName = toolNamesByCallId.get(msg.toolCallId) ?? 'unknown'
      const body = extractTextFromContent(msg.content).trim() || event.data.error?.reason || event.data.error?.code || ''
      if (body.length > 0) {
        collected.push({
          role: 'tool-error',
          text: `Tool ${toolName} failed:\n${body}`.slice(0, maxChars),
        })
      }
    } else if (event.type === 'turn/end') {
      const { reason } = event.data
      if (reason.kind === 'error') {
        const detail = reason.error.message.trim() || reason.error.code
        if (detail.length > 0) {
          collected.push({
            role: 'turn-error',
            text: `Turn ended (${reason.kind}): ${detail}`.slice(0, maxChars),
          })
        }
      } else if (reason.kind === 'aborted') {
        const detail = reason.reason.kind === 'hook'
          ? reason.reason.reason.trim() || reason.reason.kind
          : reason.reason.kind
        collected.push({
          role: 'turn-error',
          text: `Turn ended (${reason.kind}): ${detail}`.slice(0, maxChars),
        })
      }
    }
  }
  return collected.slice(-maxMessages)
}

/**
 * Read workspace-root `AGENTS.md` followed by optional `AGENTS.local.md` content within one character bound.
 * @param workspaceRoot - absolute workspace directory.
 * @param maxChars - maximum characters of combined trimmed content to return.
 * @returns bounded content prefix, or an empty string when both files are absent.
 */
export async function readAgentsDocContent(workspaceRoot: string, maxChars: number): Promise<string> {
  let combined = ''
  let remaining = maxChars
  for (const fileName of ['AGENTS.md', 'AGENTS.local.md']) {
    if (remaining <= 0) break
    let raw: string
    try {
      raw = await readFile(resolve(workspaceRoot, fileName), 'utf8')
    } catch (error: unknown) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue
      throw error
    }
    const content = raw.trim()
    if (content.length === 0) continue
    const separator = combined.length === 0 ? '' : `\n\n# ${fileName}\n\n`
    if (separator.length >= remaining) break
    const part = content.slice(0, remaining - separator.length)
    if (part.length === 0) break
    combined += separator + part
    remaining -= separator.length + part.length
  }
  return combined
}

/**
 * Service exposing continuous-documentation proposal generation and `.agents/inbox/`
 * management so both lifecycle listeners and future hook systems share one API.
 */
export class ContinuousDocsService extends Service {
  readonly #config: ContinuousDocsConfig
  readonly #slot: AuxiliarySlot | undefined

  /**
   * @param ctx - Cordis context.
   * @param config - validated plugin configuration.
   * @param slot - optional auxiliary-model slot for extraction routing.
   */
  constructor(ctx: Context, config: ContinuousDocsConfig, slot?: AuxiliarySlot) {
    super(ctx, 'continuousDocs')
    this.#config = config
    this.#slot = slot
  }

  async #resolveExtractionRouting(
    agent: Agent,
    signal?: AbortSignal,
  ): Promise<{ provider?: string; model?: string; configure?: ConfigureCall }> {
    const current = agent.model.current()
    const primary = current === undefined ? undefined : { provider: current.provider, model: current.model }
    if (this.#config.provider !== undefined || this.#config.model !== undefined) {
      const provider = this.#config.provider ?? primary?.provider
      const model = this.#config.model ?? primary?.model
      return {
        ...(provider === undefined ? {} : { provider }),
        ...(model === undefined ? {} : { model }),
      }
    }
    if (this.#slot !== undefined) {
      try {
        const selection = await this.#slot.resolve(primary, signal)
        return {
          provider: selection.route.provider,
          model: selection.route.model,
          configure: selection.configure,
        }
      } catch (error) {
        if (signal?.aborted) throw error
        this.ctx.logger.warn('continuous-docs: auxiliary-model routing unavailable; falling back to the current model: %s', String(error))
      }
    }
    return primary === undefined ? {} : primary
  }

  /**
   * Inspect a session's recent messages and stage a proposal in `.agents/inbox/`
   * when a durable doc rule or skill is detected.
   * @param agent - live agent whose session is inspected.
   * @param trigger - signal that initiated extraction.
   * @param signal - optional cancellation signal.
   * @returns the staged proposal and file path, or `undefined` when nothing was suggested.
   */
  async proposeFromSession(
    agent: Agent,
    trigger: ProposalTrigger,
    signal?: AbortSignal,
  ): Promise<{ proposal: DocProposal; filePath: string } | undefined> {
    const session = agent.session
    const cwd = session.header.cwd
    if (!cwd) return undefined

    const events = await session.readEvents()
    signal?.throwIfAborted()
    const messages = collectExcerpt(
      events,
      this.#config.maxExcerptMessages,
      this.#config.maxMessageChars,
    )
    if (messages.length === 0) return undefined
    if (trigger === 'user-correction' && !hasUserCorrectionCandidate(messages)) {
      return undefined
    }
    if (trigger === 'session-failure' && !hasFailureCandidate(messages)) {
      return undefined
    }

    const routing = await this.#resolveExtractionRouting(agent, signal)
    const existingDocContent = await readAgentsDocContent(cwd, this.#config.maxDocChars)
    const skillRegistry = this.ctx.get('skills')
    const existingSkills = skillRegistry === undefined
      ? []
      : (await skillRegistry.list({
        scope: agent,
        cwd,
        ...(signal === undefined ? {} : { signal }),
      })).map(skill => skill.name)

    const result = await extractProposal(this.ctx, {
      sessionId: session.id,
      messages,
      existingSkills,
      existingDocContent,
      trigger,
      ...routing,
      ...(signal === undefined ? {} : { signal }),
    })
    if (!result.shouldSuggest) return undefined

    const proposal: DocProposal = {
      id: buildProposalId(result.slug),
      kind: result.kind,
      target: result.target,
      sessionId: session.id,
      trigger,
      status: 'pending',
      rationale: result.rationale,
      content: result.content,
    }
    return writeProposal(cwd, this.#config.inboxDir, proposal)
  }

  /**
   * List pending staged proposals in the given workspace.
   * @param workspaceRoot - absolute workspace directory.
   * @returns sorted pending proposals.
   */
  list(workspaceRoot: string): Promise<DocProposal[]> {
    return listProposals(workspaceRoot, this.#config.inboxDir)
  }

  /**
   * Apply a staged proposal by id to its target file and remove it from the inbox.
   * @param workspaceRoot - absolute workspace directory.
   * @param id - proposal id.
   * @returns applied proposal and target path, or `undefined` when not found.
   */
  apply(workspaceRoot: string, id: string): Promise<{ proposal: DocProposal; targetPath: string } | undefined> {
    return applyProposal(workspaceRoot, this.#config.inboxDir, id)
  }

  /**
   * Dismiss a staged proposal by id without applying it.
   * @param workspaceRoot - absolute workspace directory.
   * @param id - proposal id.
   * @returns `true` if deleted, `false` if not found.
   */
  dismiss(workspaceRoot: string, id: string): Promise<boolean> {
    return dismissProposal(workspaceRoot, this.#config.inboxDir, id)
  }
}

async function handleInboxCommand(
  service: ContinuousDocsService,
  invocation: CommandInvocation,
): Promise<CommandResult> {
  const cwd = invocation.agent.session.header.cwd
  if (!cwd) {
    return { kind: 'error', text: 'No workspace directory is attached to this session.' }
  }

  const parts = invocation.rawInput.trim().split(/\s+/).filter(Boolean)
  const subcommand = parts[0] ?? 'list'

  if (subcommand === 'list') {
    const proposals = await service.list(cwd)
    if (proposals.length === 0) {
      return { kind: 'success', text: 'No pending documentation or skill proposals in .agents/inbox/.' }
    }
    const lines = proposals.map(p => `- ${p.id} [${p.kind}] -> ${p.target}: ${p.rationale}`)
    return { kind: 'success', text: `Pending proposals (${proposals.length}):\n${lines.join('\n')}` }
  }

  if (subcommand === 'apply') {
    const id = parts[1]
    if (!id) return { kind: 'error', text: `Proposal id is required. ${INBOX_USAGE}` }
    const applied = await service.apply(cwd, id)
    if (!applied) return { kind: 'error', text: `Proposal "${id}" not found.` }
    return { kind: 'success', text: `Applied ${applied.proposal.kind} "${applied.proposal.id}" to ${applied.proposal.target}.` }
  }

  if (subcommand === 'dismiss') {
    const id = parts[1]
    if (!id) return { kind: 'error', text: `Proposal id is required. ${INBOX_USAGE}` }
    const removed = await service.dismiss(cwd, id)
    if (!removed) return { kind: 'error', text: `Proposal "${id}" not found.` }
    return { kind: 'success', text: `Dismissed proposal "${id}".` }
  }

  if (subcommand === 'capture') {
    const staged = await service.proposeFromSession(invocation.agent, 'manual', invocation.signal)
    if (!staged) {
      return { kind: 'success', text: 'No durable documentation rule or skill was detected in this session.' }
    }
    return {
      kind: 'success',
      text: `Staged ${staged.proposal.kind} proposal "${staged.proposal.id}" -> ${staged.proposal.target} (run /inbox apply ${staged.proposal.id} to promote).`,
    }
  }

  return { kind: 'error', text: `Unknown subcommand "${subcommand}". ${INBOX_USAGE}` }
}

/**
 * Mount the `continuousDocs` service, observe `agent/turn-stopping` for user
 * corrections, and register the `/inbox` command.
 * @param ctx - Cordis context.
 * @param config - validated plugin configuration.
 */
export function apply(ctx: Context, config: ContinuousDocsConfig): void {
  const slot = AuxiliaryModel.bindSlot(ctx, {
    id: 'continuous-docs',
    label: { en: 'Continuous docs', zh: '持续文档' },
    defaultModel: 'auxiliary',
    defaultEffort: 'lowest',
    notice: 'history',
  }, 'builtin')
  const service = new ContinuousDocsService(ctx, config, slot)

  if (config.autoCapture) {
    const lifetime = new AbortController()
    const captures = new Set<Promise<void>>()
    const queues = new Map<SessionId, Promise<void>>()
    const forget = (id: SessionId, task: Promise<void>): void => {
      captures.delete(task)
      if (queues.get(id) === task) queues.delete(id)
    }
    ctx.effect(() => async () => {
      lifetime.abort()
      await Promise.allSettled([...captures])
    }, 'continuous-docs: capture drain')

    ctx.on('agent/turn-stopping', ({ agent, signal }) => {
      if (agent.session.header.origin === 'subagent' || lifetime.signal.aborted) return
      const id = agent.session.id
      const previous = queues.get(id) ?? Promise.resolve()
      const task = previous.then(async () => {
        if (lifetime.signal.aborted) return
        try {
          const captureSignal = AbortSignal.any([signal, lifetime.signal])
          const correction = await service.proposeFromSession(agent, 'user-correction', captureSignal)
          if (correction === undefined) {
            await service.proposeFromSession(agent, 'session-failure', captureSignal)
          }
        } catch (err) {
          if (!signal.aborted && !lifetime.signal.aborted) {
            ctx.logger.warn('Failed to capture continuous-docs proposal: %s', String(err))
          }
        }
      })
      queues.set(id, task)
      captures.add(task)
      void task.then(
        () => { forget(id, task) },
        () => { forget(id, task) },
      )
    })
  }

  ctx.effect(() => ctx.commands.register({
    definitionId: CommandDefinitionId('@deepseek-ai/dsh-continuous-docs'),
    name: 'inbox',
    description: 'List, capture, apply, or dismiss staged doc and skill proposals in .agents/inbox/',
    input: { hint: '[list | apply <id> | dismiss <id> | capture]' },
    recordInput: false,
    handler: invocation => handleInboxCommand(service, invocation),
  }))
}
