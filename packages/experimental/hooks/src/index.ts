/**
 * Declarative lifecycle hook engine (`@deepseek-ai/dsh-hooks`).
 * Loads rules from `.agents/hooks.yml` and evaluates them on `agent/pre-step`,
 * `tools/post-execute`, `agent/turn-stopping`, and scheduled deliveries, supporting `inject-skill`
 * (via `ctx.skills` + `agent.inject()`) and `capture-docs` (via optional
 * `ctx.continuousDocs`). Schedule rules are registered through optional `ctx.schedule`.
 * @module @deepseek-ai/dsh-hooks
 */

import { createHash } from 'node:crypto'
import { dirname } from 'node:path'
import { Service, symbols, type Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { CommandDefinitionId, type CommandInvocation, type CommandResult } from '@deepseek-ai/dsh-commands'
import { createUserMessage, type UserMessage } from '@deepseek-ai/dsh-llm'
import type { ScheduleService, ScheduleSessionCreateSpec } from '@deepseek-ai/dsh-schedule'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-skill'
import type {} from '@deepseek-ai/dsh-tools'
import { loadHooksFile } from './loader.ts'
import { HookExecutionTracker, matchesHookRule } from './matcher.ts'
import type { HookEventContext, HookRule, HooksConfig } from './types.ts'

export type * from './types.ts'
export { loadHooksFile, parseHooksDocument, resolveWithinWorkspace } from './loader.ts'
export { HookExecutionTracker, matchesHookRule } from './matcher.ts'

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    /** Skill instructions injected by a declarative hook rule. */
    hooks: { kind: 'hooks'; ruleId: string; skill: string }
  }
}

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

type ContinuousDocsTrigger = 'manual' | 'user-correction' | 'tool-recovery'

interface OptionalContinuousDocs {
  proposeFromSession(agent: Agent, trigger: ContinuousDocsTrigger, signal?: AbortSignal): Promise<unknown>
}

function isContinuousDocsService(value: unknown): value is OptionalContinuousDocs {
  return typeof value === 'object'
    && value !== null
    && 'proposeFromSession' in value
    && typeof value.proposeFromSession === 'function'
}

function captureDocsTrigger(configured: string | undefined): ContinuousDocsTrigger {
  return configured === 'user-correction' || configured === 'tool-recovery' ? configured : 'manual'
}

type HookWorkspaceId = NonNullable<ScheduleSessionCreateSpec['workspaceId']>

interface OptionalWorkspaceRegistry {
  resolveBySession(sessionId: Agent['session']['id']): { readonly id: HookWorkspaceId } | undefined
}

function isWorkspaceRegistry(value: unknown): value is OptionalWorkspaceRegistry {
  return typeof value === 'object'
    && value !== null
    && 'resolveBySession' in value
    && typeof value.resolveBySession === 'function'
}

function originalService(value: object): object {
  // Cordis wraps services for context tracking; ECMAScript private fields require the original receiver.
  const original: unknown = Reflect.get(value, symbols.original)
  return typeof original === 'object' && original !== null ? original : value
}

const HOOKS_USAGE = 'Usage: /hooks [list | reload]'

function scheduleMarkerPrefix(workspaceRoot: string): string {
  const workspaceTag = createHash('sha256').update(workspaceRoot).digest('hex').slice(0, 16)
  return `[dsh-hooks:${workspaceTag}:`
}

function scheduledRulePrompt(workspaceRoot: string, ruleId: string): string {
  return `${scheduleMarkerPrefix(workspaceRoot)}${ruleId}]\nScheduled invocation of hooks rule "${ruleId}".`
}

function scheduledRuleIdFromMessages(messages: readonly UserMessage[], workspaceRoot: string): string | undefined {
  const prefix = scheduleMarkerPrefix(workspaceRoot)
  for (const message of messages) {
    const source: { kind: string } = message.source
    if (source.kind !== 'schedule') continue
    const text = message.content
      .flatMap(block => block.type === 'text' ? [block.text] : [])
      .join('\n')
    const start = text.indexOf(prefix)
    if (start < 0) continue
    const end = text.indexOf(']', start + prefix.length)
    if (end < 0) continue
    const ruleId = text.slice(start + prefix.length, end)
    if (ruleId.length > 0) return ruleId
  }
  return undefined
}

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

function userMessageText(message: UserMessage): string {
  if (message.source.kind !== 'user') return ''
  return message.content
    .flatMap(block => block.type === 'text' ? [block.text] : [])
    .join('\n')
    .trim()
}

function latestUserMessageFromMessages(messages: readonly UserMessage[]): string | undefined {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i]
    if (message === undefined) continue
    const text = userMessageText(message)
    if (text.length > 0) return text
  }
  return undefined
}

function latestUserMessageFromEvents(events: readonly SessionEvent[]): string | undefined {
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const event = events[i]
    if (event?.type !== 'user/message') continue
    const text = userMessageText(event.data)
    if (text.length > 0) return text
  }
  return undefined
}

function currentTurnFromEvents(events: readonly SessionEvent[]): number {
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const event = events[i]
    if (event?.type === 'turn/start' || event?.type === 'turn/end') return event.data.turn
  }
  return 0
}

/**
 * Service owning `.agents/hooks.yml` caching, rule evaluation, scheduled-task
 * ownership, and action dispatch for listeners and `/hooks` commands.
 */
export class HooksService extends Service {
  readonly #config: HooksConfig
  readonly #cache = new Map<string, HookRule[]>()
  readonly #loading = new Map<string, Promise<HookRule[]>>()
  readonly #workspaces = new Set<string>()
  readonly #tracker = new HookExecutionTracker()

  /**
   * @param ctx - Cordis context.
   * @param config - validated plugin configuration.
   */
  constructor(ctx: Context, config: HooksConfig) {
    super(ctx, 'hooks')
    this.#config = config
    ctx.effect(() => () => this.#disposeSchedules())
  }

  /**
   * Return the cached hook rules for `workspaceRoot`, loading `.agents/hooks.yml` on first access.
   * @param workspaceRoot - absolute workspace directory.
   * @param agent - optional session whose workspace receives scheduled sessions.
   * @returns validated hook rules.
   */
  async list(workspaceRoot: string, agent?: Agent): Promise<HookRule[]> {
    const cached = this.#cache.get(workspaceRoot)
    if (cached) return cached
    const pending = this.#loading.get(workspaceRoot)
    if (pending) return pending
    const loading = this.#loadWorkspace(workspaceRoot, agent)
    this.#loading.set(workspaceRoot, loading)
    try {
      return await loading
    } finally {
      this.#loading.delete(workspaceRoot)
    }
  }

  /**
   * Force-reload `.agents/hooks.yml` for `workspaceRoot`.
   * @param workspaceRoot - absolute workspace directory.
   * @param agent - optional session whose workspace receives scheduled sessions.
   * @returns freshly loaded hook rules.
   */
  async reload(workspaceRoot: string, agent?: Agent): Promise<HookRule[]> {
    const pending = this.#loading.get(workspaceRoot)
    if (pending) await pending.catch(() => undefined)
    this.#cache.delete(workspaceRoot)
    return this.list(workspaceRoot, agent)
  }

  async #loadWorkspace(workspaceRoot: string, agent?: Agent): Promise<HookRule[]> {
    const loaded = await loadHooksFile(workspaceRoot, this.#config.hooksFile)
    await this.#replaceSchedules(workspaceRoot, loaded, agent)
    this.#cache.set(workspaceRoot, loaded)
    this.#workspaces.add(workspaceRoot)
    return loaded
  }

  async #replaceSchedules(workspaceRoot: string, rules: readonly HookRule[], agent?: Agent): Promise<void> {
    const scheduledRules = rules.filter(rule => rule.on === 'schedule')
    const schedule = this.ctx.get('schedule')
    if (schedule === undefined) {
      if (scheduledRules.length > 0) {
        this.ctx.logger.warn('hooks: schedule rules skipped because the schedule service is not mounted')
      }
      return
    }

    await this.#deleteSchedulesForWorkspace(workspaceRoot, schedule)
    const workspaceRegistry: unknown = this.ctx.get('workspaceRegistry')
    const workspaceId = agent !== undefined && isWorkspaceRegistry(workspaceRegistry)
      ? workspaceRegistry.resolveBySession(agent.session.id)?.id
      : undefined
    const targetCreate = workspaceId === undefined ? { cwd: workspaceRoot } : { workspaceId }
    for (const rule of scheduledRules) {
      if (!rule.enabled || rule.schedule === undefined) continue
      try {
        await schedule.create({
          title: `Hook: ${rule.id}`.slice(0, 120),
          prompt: scheduledRulePrompt(workspaceRoot, rule.id),
          timing: rule.schedule,
          target: { kind: 'new_once', create: targetCreate },
        })
      } catch (error) {
        this.ctx.logger.warn('hooks: failed to register schedule rule "%s": %s', rule.id, String(error))
      }
    }
  }

  async #deleteSchedulesForWorkspace(workspaceRoot: string, schedule: ScheduleService): Promise<void> {
    const prefix = scheduleMarkerPrefix(workspaceRoot)
    let tasks: Awaited<ReturnType<ScheduleService['catalog']>>
    try {
      tasks = await schedule.catalog()
    } catch (error) {
      this.ctx.logger.warn('hooks: could not inspect schedules for cleanup: %s', String(error))
      return
    }
    for (const task of tasks) {
      if (!task.prompt.startsWith(prefix)) continue
      try {
        const result = await schedule.edit({ id: task.id, action: 'delete' })
        if ('code' in result) {
          this.ctx.logger.warn('hooks: could not delete scheduled task %s (%s)', task.id, result.code)
        }
      } catch (error) {
        this.ctx.logger.warn('hooks: failed to delete scheduled task %s: %s', task.id, String(error))
      }
    }
  }

  async #disposeSchedules(): Promise<void> {
    const schedule = this.ctx.get('schedule')
    if (schedule === undefined) return
    for (const workspaceRoot of this.#workspaces) {
      await this.#deleteSchedulesForWorkspace(workspaceRoot, schedule)
    }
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
   * @param injectedMessages - optional collector that receives pre-step skill messages instead of queueing them.
   * @returns list of rule ids that fired.
   */
  async evaluate(
    agent: Agent,
    turn: number,
    eventCtx: HookEventContext,
    signal?: AbortSignal,
    injectedMessages?: UserMessage[],
  ): Promise<string[]> {
    if (!this.#config.enabled) return []
    const cwd = agent.session.header.cwd
    if (!cwd) return []

    const isSubagent = agent.session.header.origin === 'subagent'
    const rules = await this.list(cwd, agent)
    const fired: string[] = []

    for (const rule of rules) {
      if (isSubagent && !rule.includeSubagents) continue
      if (!matchesHookRule(rule, eventCtx)) continue
      if (!this.#tracker.canFire(agent.session.id, turn, rule, this.#config.maxHooksPerTurn)) continue

      if (!await this.runAction(agent, rule, signal, injectedMessages)) continue
      this.#tracker.markFired(agent.session.id, turn, rule.id)
      fired.push(rule.id)
    }

    return fired
  }

  /**
   * Execute a single {@link HookRule}'s action against `agent`.
   * @param agent - live agent.
   * @param rule - rule whose action should execute.
   * @param signal - optional cancellation signal.
   * @param injectedMessages - optional collector that receives pre-step skill messages instead of queueing them.
   * @returns whether the action executed.
   */
  async runAction(
    agent: Agent,
    rule: HookRule,
    signal?: AbortSignal,
    injectedMessages?: UserMessage[],
  ): Promise<boolean> {
    const cwd = agent.session.header.cwd
    if (!cwd) return false
    const { action } = rule

    if (action.type === 'inject-skill') {
      const skill = await this.ctx.skills.get(action.skill, {
        scope: agent,
        cwd,
        ...(signal === undefined ? {} : { signal }),
      })
      if (!skill) {
        this.ctx.logger.warn('hooks: skill "%s" not found in ctx.skills', action.skill)
        return false
      }
      const location = skill.path === undefined ? '' : `\nSkill base directory: ${dirname(skill.path)}`
      const message = createUserMessage({
        content: [{
          type: 'text',
          text: `[Hook rule "${rule.id}" activated skill "${skill.name}"]${location}\n\n${skill.content}`,
        }],
        source: { kind: 'hooks', ruleId: rule.id, skill: skill.name },
      })
      if (injectedMessages === undefined) {
        agent.inject(message)
      } else {
        injectedMessages.push(message)
      }
      return true
    }

    const continuousDocsValue: unknown = this.ctx.get('continuousDocs')
    const continuousDocs = typeof continuousDocsValue === 'object' && continuousDocsValue !== null
      ? originalService(continuousDocsValue)
      : undefined
    if (!isContinuousDocsService(continuousDocs)) {
      this.ctx.logger.warn('hooks: capture-docs skipped because the continuousDocs service is not mounted')
      return false
    }
    await continuousDocs.proposeFromSession(agent, captureDocsTrigger(action.trigger), signal)
    return true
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
    const rules = await service.list(cwd, invocation.agent)
    if (rules.length === 0) {
      return { kind: 'success', text: 'No hooks configured in .agents/hooks.yml.' }
    }
    const lines = rules.map(r => `- ${r.id} (${r.enabled ? 'enabled' : 'disabled'}) on ${r.on} -> ${r.action.type}`)
    return { kind: 'success', text: `Loaded hooks (${rules.length}):\n${lines.join('\n')}` }
  }

  if (subcommand === 'reload') {
    const rules = await service.reload(cwd, invocation.agent)
    return { kind: 'success', text: `Reloaded ${rules.length} hook(s) from .agents/hooks.yml.` }
  }

  return { kind: 'error', text: `Unknown subcommand "${subcommand}". ${HOOKS_USAGE}` }
}

/**
 * Mount `HooksService`, wire `agent/pre-step`, `tools/post-execute`,
 * `agent/turn-stopping`, and scheduled-rule delivery listeners, and register `/hooks`.
 * @param ctx - Cordis context.
 * @param config - validated plugin configuration.
 */
export function apply(ctx: Context, config: HooksConfig): void {
  const service = new HooksService(ctx, config)

  ctx.on('agent/pre-step', async (payload, next) => {
    const decision = await next()
    if (decision.kind !== 'enter') return decision
    const injectedMessages: UserMessage[] = []
    try {
      const latestUserMessage = latestUserMessageFromMessages(payload.messages)
      await service.evaluate(
        payload.agent,
        payload.turn,
        {
          event: 'agent/pre-step',
          ...(latestUserMessage === undefined ? {} : { latestUserMessage }),
        },
        payload.signal,
        injectedMessages,
      )
      const cwd = payload.agent.session.header.cwd
      const scheduledRuleId = cwd === undefined
        ? undefined
        : scheduledRuleIdFromMessages(payload.messages, cwd)
      if (scheduledRuleId !== undefined) {
        await service.evaluate(
          payload.agent,
          payload.turn,
          { event: 'schedule', scheduleRuleId: scheduledRuleId },
          payload.signal,
          injectedMessages,
        )
      }
    } catch (error) {
      ctx.logger.warn('hooks: evaluation failed on agent/pre-step: %s', String(error))
    }
    if (injectedMessages.length === 0) return decision
    return { ...decision, messages: [...decision.messages, ...injectedMessages] }
  })

  ctx.on('tools/post-execute', async (exec, result, next) => {
    const decision = await next()
    try {
      if (exec.agent) {
        const events = await exec.agent.session.readEvents()
        const turn = currentTurnFromEvents(events)
        const succeeded = !result.isError
        const priorFailuresInTurn = service.recordToolOutcome(exec.agent.session.id, turn, succeeded)
        const latestUserMessage = latestUserMessageFromEvents(events)
        await service.evaluate(
          exec.agent,
          turn,
          {
            event: 'tools/post-execute',
            toolName: exec.name,
            toolPaths: extractPathsFromArgs(exec.arguments),
            succeeded,
            priorFailuresInTurn,
            ...(latestUserMessage === undefined ? {} : { latestUserMessage }),
          },
          exec.signal,
        )
      }
    } catch (error) {
      ctx.logger.warn('hooks: evaluation failed on tools/post-execute: %s', String(error))
    }
    return decision
  })

  ctx.on('agent/turn-stopping', async ({ agent, turn, signal }) => {
    try {
      const events = await agent.session.readEvents()
      const latestUserMessage = latestUserMessageFromEvents(events)
      await service.evaluate(
        agent,
        turn,
        {
          event: 'agent/turn-stopping',
          ...(latestUserMessage === undefined ? {} : { latestUserMessage }),
        },
        signal,
      )
    } catch (error) {
      ctx.logger.warn('hooks: evaluation failed on agent/turn-stopping: %s', String(error))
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
