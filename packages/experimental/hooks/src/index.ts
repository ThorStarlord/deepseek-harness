/**
 * Declarative lifecycle hook engine (`@deepseek-ai/dsh-hooks`).
 * Loads rules from `.agents/hooks.yml` and evaluates them on `agent/pre-step`,
 * `tools/post-execute`, and `agent/turn-stopping`, supporting `inject-skill`
 * (via `ctx.skills` + `agent.inject()`) and `capture-docs` (via optional
 * `ctx.continuousDocs`).
 * @module @deepseek-ai/dsh-hooks
 */

import { Service, type Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { CommandDefinitionId, type CommandInvocation, type CommandResult } from '@deepseek-ai/dsh-commands'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-skill'
import type {} from '@deepseek-ai/dsh-tools'
import { loadHooksFile } from './loader.ts'
import { HookExecutionTracker, matchesHookRule } from './matcher.ts'
import type { HookAction, HookEventContext, HookRule, HooksConfig } from './types.ts'

export type * from './types.ts'
export { loadHooksFile, parseHooksDocument, resolveWithinWorkspace } from './loader.ts'
export { HookExecutionTracker, matchesHookRule } from './matcher.ts'

/** Stable Cordis plugin name. */
export const name = 'hooks'

/** Required Cordis services. */
export const inject = ['commands', 'skills']

/** Schemastery schema for {@link HooksConfig}. */
export const Config: z<HooksConfig> = z.object({
  hooksFile: z.string().min(1).default('.agents/hooks.yml'),
  maxHooksPerTurn: z.number().step(1).min(1).default(5),
  enabled: z.boolean().default(true),
})

declare module '@deepseek-ai/cordis' {
  interface Context {
    hooks: HooksService
  }
}

interface OptionalContinuousDocs {
  proposeFromSession(agent: Agent, trigger: 'manual' | 'user-correction', signal?: AbortSignal): Promise<unknown>
}

const HOOKS_USAGE = 'Usage: /hooks [list | reload]'

function extractPathsFromArgs(args: unknown): string[] {
  if (typeof args !== 'object' || args === null) return []
  const record = args as Record<string, unknown>
  const paths: string[] = []
  for (const key of ['path', 'filePath', 'targetFile', 'TargetFile', 'AbsolutePath', 'file']) {
    const val = record[key]
    if (typeof val === 'string' && val.trim().length > 0) {
      paths.push(val.trim())
    }
  }
  return paths
}

function extractLatestUserMessage(events: readonly SessionEvent[]): string | undefined {
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const event = events[i]!
    if (event.type !== 'user/message') continue
    const data = (event as { data?: { source?: { kind?: string }; content?: readonly { type: string; text?: string }[] } }).data
    if (data?.source?.kind !== 'user') continue
    const text = (data.content ?? [])
      .flatMap(b => (b.type === 'text' && typeof b.text === 'string' ? [b.text] : []))
      .join('\n')
      .trim()
    if (text.length > 0) return text
  }
  return undefined
}

/**
 * Service owning `.agents/hooks.yml` caching, rule evaluation, and action dispatch
 * so lifecycle listeners, `/hooks` commands, and future `ctx.schedule` adapters share one seam.
 */
export class HooksService extends Service {
  readonly #config: HooksConfig
  readonly #cache = new Map<string, HookRule[]>()
  readonly #tracker = new HookExecutionTracker()

  /**
   * @param ctx - Cordis context.
   * @param config - validated plugin configuration.
   */
  constructor(ctx: Context, config: HooksConfig) {
    super(ctx, 'hooks')
    this.#config = config
  }

  /**
   * Return the cached hook rules for `workspaceRoot`, loading `.agents/hooks.yml` on first access.
   * @param workspaceRoot - absolute workspace directory.
   * @returns validated hook rules.
   */
  async list(workspaceRoot: string): Promise<HookRule[]> {
    const cached = this.#cache.get(workspaceRoot)
    if (cached) return cached
    const loaded = await loadHooksFile(workspaceRoot, this.#config.hooksFile)
    this.#cache.set(workspaceRoot, loaded)
    return loaded
  }

  /**
   * Force-reload `.agents/hooks.yml` for `workspaceRoot`.
   * @param workspaceRoot - absolute workspace directory.
   * @returns freshly loaded hook rules.
   */
  async reload(workspaceRoot: string): Promise<HookRule[]> {
    this.#cache.delete(workspaceRoot)
    return this.list(workspaceRoot)
  }

  /**
   * Record a tool execution outcome for per-turn failure counting.
   * @param sessionId - session identifier.
   * @param turn - turn number.
   * @param succeeded - whether the tool succeeded.
   * @returns prior failure count in this turn.
   */
  recordToolOutcome(sessionId: string, turn: number, succeeded: boolean): number {
    return this.#tracker.recordToolOutcome(sessionId, turn, succeeded)
  }

  /**
   * Evict per-session tracking state when a session closes.
   * @param sessionId - session identifier.
   */
  clearSession(sessionId: string): void {
    this.#tracker.clearSession(sessionId)
  }

  /**
   * Evaluate all loaded rules for `eventCtx` and execute any matching actions.
   * @param agent - live agent.
   * @param turn - current turn number.
   * @param eventCtx - runtime event context.
   * @param signal - optional cancellation signal.
   * @returns list of rule ids that fired.
   */
  async evaluate(
    agent: Agent,
    turn: number,
    eventCtx: HookEventContext,
    signal?: AbortSignal,
  ): Promise<string[]> {
    if (!this.#config.enabled) return []
    const cwd = agent.session.header.cwd
    if (!cwd) return []

    const isSubagent = agent.session.header.origin === 'subagent'
    const rules = await this.list(cwd)
    const fired: string[] = []

    for (const rule of rules) {
      if (isSubagent && !rule.includeSubagents) continue
      if (!matchesHookRule(rule, eventCtx)) continue
      if (!this.#tracker.canFire(agent.session.id, turn, rule, this.#config.maxHooksPerTurn)) continue

      await this.runAction(agent, rule.action, signal)
      this.#tracker.markFired(agent.session.id, turn, rule.id)
      fired.push(rule.id)
    }

    return fired
  }

  /**
   * Execute a single {@link HookAction} against `agent`.
   * @param agent - live agent.
   * @param action - hook action to execute.
   * @param signal - optional cancellation signal.
   */
  async runAction(agent: Agent, action: HookAction, signal?: AbortSignal): Promise<void> {
    const cwd = agent.session.header.cwd
    if (!cwd) return

    if (action.type === 'inject-skill') {
      const skill = await this.ctx.skills.get(action.skill, { cwd, signal })
      if (!skill) {
        this.ctx.logger('hooks').warn('Hook skill "%s" not found in ctx.skills', action.skill)
        return
      }
      agent.inject(`[Hook activated skill: ${skill.name}]\n\n${skill.body}`)
      return
    }

    if (action.type === 'capture-docs') {
      const continuousDocs = (this.ctx as unknown as { continuousDocs?: OptionalContinuousDocs }).continuousDocs
      if (!continuousDocs) {
        this.ctx.logger('hooks').warn('Hook action capture-docs skipped: continuousDocs service not mounted')
        return
      }
      await continuousDocs.proposeFromSession(agent, 'manual', signal)
    }
  }
}

async function handleHooksCommand(
  service: HooksService,
  invocation: CommandInvocation,
): Promise<CommandResult> {
  const cwd = invocation.agent.session.header.cwd
  if (!cwd) {
    return { kind: 'error', text: 'No workspace directory is attached to this session.' }
  }

  const parts = invocation.rawInput.trim().split(/\s+/).filter(Boolean)
  const subcommand = parts[0] ?? 'list'

  if (subcommand === 'list') {
    const rules = await service.list(cwd)
    if (rules.length === 0) {
      return { kind: 'success', text: 'No hooks configured in .agents/hooks.yml.' }
    }
    const lines = rules.map(r => `- ${r.id} (${r.enabled ? 'enabled' : 'disabled'}) on ${r.on} -> ${r.action.type}`)
    return { kind: 'success', text: `Loaded hooks (${rules.length}):\n${lines.join('\n')}` }
  }

  if (subcommand === 'reload') {
    const rules = await service.reload(cwd)
    return { kind: 'success', text: `Reloaded ${rules.length} hook(s) from .agents/hooks.yml.` }
  }

  return { kind: 'error', text: `Unknown subcommand "${subcommand}". ${HOOKS_USAGE}` }
}

/**
 * Mount `HooksService`, wire `agent/pre-step`, `tools/post-execute`, and
 * `agent/turn-stopping` listeners, and register `/hooks`.
 * @param ctx - Cordis context.
 * @param config - validated plugin configuration.
 */
export function apply(ctx: Context, config: HooksConfig): void {
  const service = new HooksService(ctx, config)

  ctx.on('agent/pre-step', async (payload, next) => {
    try {
      const events = await payload.agent.session.readEvents()
      const latestUserMessage = extractLatestUserMessage(events)
      await service.evaluate(
        payload.agent,
        payload.turn,
        { event: 'agent/pre-step', latestUserMessage },
        payload.signal,
      )
    } catch (error) {
      ctx.logger('hooks').warn('Hook evaluation failed on agent/pre-step: %s', String(error))
    }
    return next()
  })

  ctx.on('tools/post-execute', async (payload, next) => {
    const result = await next()
    try {
      const exec = payload as {
        agent?: Agent
        turn?: number
        name?: string
        args?: unknown
        signal?: AbortSignal
      }
      if (exec.agent) {
        const turn = exec.turn ?? 0
        const succeeded = !(result && typeof result === 'object' && 'isError' in result && Boolean((result as { isError?: unknown }).isError))
        const priorFailuresInTurn = service.recordToolOutcome(exec.agent.session.id, turn, succeeded)
        await service.evaluate(
          exec.agent,
          turn,
          {
            event: 'tools/post-execute',
            toolName: exec.name,
            toolPaths: extractPathsFromArgs(exec.args),
            succeeded,
            priorFailuresInTurn,
          },
          exec.signal,
        )
      }
    } catch (error) {
      ctx.logger('hooks').warn('Hook evaluation failed on tools/post-execute: %s', String(error))
    }
    return result
  })

  ctx.on('agent/turn-stopping', async ({ agent, turn, signal }) => {
    try {
      const events = await agent.session.readEvents()
      const latestUserMessage = extractLatestUserMessage(events)
      await service.evaluate(
        agent,
        turn,
        { event: 'agent/turn-stopping', latestUserMessage },
        signal,
      )
    } catch (error) {
      ctx.logger('hooks').warn('Hook evaluation failed on agent/turn-stopping: %s', String(error))
    }
  })

  ctx.effect(() => ctx.commands.register({
    definitionId: CommandDefinitionId('@deepseek-ai/dsh-hooks'),
    name: 'hooks',
    description: 'List or reload declarative lifecycle hooks from .agents/hooks.yml',
    input: { hint: '[list | reload]' },
    recordInput: false,
    handler: invocation => handleHooksCommand(service, invocation),
  }))
}
