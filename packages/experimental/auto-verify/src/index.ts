/**
 * Automatic scoped verification gate (`@deepseek-ai/dsh-auto-verify`).
 * Tracks edited TypeScript/JavaScript files during a turn, runs scoped
 * `tsc --noEmit` and `oxlint` checks on `agent/turn-stopping`, and injects
 * failures back into the agent with a strict per-turn retry cap.
 * @module @deepseek-ai/dsh-auto-verify
 */

import { Service, type Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { CommandDefinitionId, type CommandInvocation, type CommandResult } from '@deepseek-ai/dsh-commands'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-subprocess'
import type {} from '@deepseek-ai/dsh-tools'
import {
  formatVerificationFeedback,
  runPackageChecks,
  runStandaloneFileChecks,
} from './runner.ts'
import {
  extractEditedPaths,
  isEditToolName,
  resolveOwningPackage,
  resolveStandaloneScriptFile,
  TurnVerifyTracker,
} from './scope.ts'
import type { AutoVerifyConfig, VerifyRunResult } from './types.ts'

export type * from './types.ts'
export {
  formatVerificationFeedback,
  runPackageChecks,
  runStandaloneFileChecks,
  standaloneScriptArgv,
} from './runner.ts'
export {
  extractEditedPaths,
  isCodeFile,
  isEditToolName,
  resolveExecutionRoot,
  resolveOwningPackage,
  resolveStandaloneScriptFile,
  truncateOutput,
  TurnVerifyTracker,
} from './scope.ts'

/** Stable Cordis plugin name. */
export const name = 'auto-verify'

/** Required Cordis services. */
export const inject = ['commands', 'subprocess']

/** Schemastery schema for {@link AutoVerifyConfig}. */
export const Config: z<AutoVerifyConfig> = z.object({
  enabled: z.boolean().default(true),
  runTypecheck: z.boolean().default(true),
  runLint: z.boolean().default(true),
  maxRetriesPerTurn: z.number().step(1).min(0).default(2),
  maxPackagesPerTurn: z.number().step(1).min(1).default(3),
  timeoutMs: z.number().step(1).min(1_000).default(30_000),
  maxOutputChars: z.number().step(1).min(256).default(4_000),
})

declare module '@deepseek-ai/cordis' {
  interface Context {
    autoVerify: AutoVerifyService
  }
}

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    /** Verification feedback injected by the auto-verify gate. */
    'auto-verify': { kind: 'auto-verify' }
  }
}

const VERIFY_USAGE = 'Usage: /verify [status | run]'

/**
 * Service owning edit tracking, scoped package verification, and bounded
 * self-healing retries.
 */
export class AutoVerifyService extends Service {
  readonly #config: AutoVerifyConfig
  readonly #tracker = new TurnVerifyTracker()

  /**
   * @param ctx - Cordis context.
   * @param config - validated plugin configuration.
   */
  constructor(ctx: Context, config: AutoVerifyConfig) {
    super(ctx, 'autoVerify')
    this.#config = config
  }

  /** Return the active validated configuration. */
  get config(): AutoVerifyConfig {
    return this.#config
  }

  /**
   * Record edited file paths for a session.
   * @param sessionId - session identifier.
   * @param paths - edited file paths.
   */
  recordEdits(sessionId: SessionId, paths: readonly string[]): void {
    this.#tracker.recordEdits(sessionId, paths)
  }

  /**
   * Run scoped verification on the packages owning `editedPaths`.
   * @param workspaceRoot - absolute workspace directory.
   * @param editedPaths - edited file paths.
   * @param signal - optional cancellation signal.
   * @returns packages checked and any failures.
   */
  async verifyFiles(
    workspaceRoot: string,
    editedPaths: readonly string[],
    signal?: AbortSignal,
  ): Promise<VerifyRunResult> {
    const pkgSet = new Set<string>()
    const scriptSet = new Set<string>()
    for (const filePath of editedPaths) {
      const pkg = await resolveOwningPackage(workspaceRoot, filePath)
      if (pkg) {
        pkgSet.add(pkg)
        continue
      }
      const script = await resolveStandaloneScriptFile(workspaceRoot, filePath)
      if (script) scriptSet.add(script)
    }
    if (pkgSet.size === 0 && scriptSet.size === 0) return { packagesChecked: [], failures: [] }

    const packages = [...pkgSet].sort()
    const packageResult = await runPackageChecks(this.ctx, workspaceRoot, packages, this.#config, signal)
    const remaining = Math.max(0, this.#config.maxPackagesPerTurn - packageResult.packagesChecked.length)
    const scripts = [...scriptSet].sort().slice(0, remaining)
    const scriptResult = await runStandaloneFileChecks(
      this.ctx,
      workspaceRoot,
      scripts,
      this.#config,
      signal,
    )
    return {
      packagesChecked: [...packageResult.packagesChecked, ...scriptResult.packagesChecked],
      failures: [...packageResult.failures, ...scriptResult.failures],
    }
  }

  /**
   * Drain edited files for `agent`, run scoped checks, and inject self-healing
   * feedback when checks fail within the retry budget.
   * @param agent - live agent whose turn is stopping.
   * @param turn - turn number.
   * @param signal - optional cancellation signal.
   * @returns verification result, or `undefined` when skipped.
   */
  async verifyOnTurnStopping(
    agent: Agent,
    turn: number,
    signal?: AbortSignal,
  ): Promise<VerifyRunResult | undefined> {
    if (!this.#config.enabled) return undefined
    if (agent.session.header.origin === 'subagent') return undefined
    const cwd = agent.session.header.cwd
    if (!cwd) return undefined

    const edited = this.#tracker.drainEdits(agent.session.id)
    if (edited.length === 0) return undefined

    const result = await this.verifyFiles(cwd, edited, signal)
    if (result.failures.length === 0) return result

    const used = this.#tracker.retriesUsed(agent.session.id, turn)
    if (used >= this.#config.maxRetriesPerTurn) {
      this.ctx.logger.warn(
        'auto-verify: retry budget exhausted (%d/%d) for session %s turn %d',
        used,
        this.#config.maxRetriesPerTurn,
        agent.session.id,
        turn,
      )
      return result
    }

    const attempt = this.#tracker.incrementRetry(agent.session.id, turn)
    const feedback = formatVerificationFeedback(result.failures, attempt, this.#config.maxRetriesPerTurn)
    agent.inject(
      createUserMessage(
        {
          content: [{ type: 'text', text: feedback }],
          source: { kind: 'auto-verify' },
        },
      ),
    )
    return result
  }

  /**
   * Peek at currently tracked edited code files for a session.
   * @param sessionId - session identifier.
   * @returns tracked file paths.
   */
  peekEdits(sessionId: SessionId): string[] {
    return this.#tracker.peekEdits(sessionId)
  }
}

async function handleVerifyCommand(
  service: AutoVerifyService,
  invocation: CommandInvocation,
): Promise<CommandResult> {
  const cwd = invocation.agent.session.header.cwd
  if (!cwd) {
    return { kind: 'error', text: 'No workspace directory is attached to this session.' }
  }

  const parts = invocation.rawInput.trim().split(/\s+/).filter(Boolean)
  const subcommand = parts[0] ?? 'status'

  if (subcommand === 'status') {
    const { enabled, runTypecheck, runLint, maxRetriesPerTurn, maxPackagesPerTurn } = service.config
    const pending = service.peekEdits(invocation.agent.session.id)
    return {
      kind: 'success',
      text: [
        `Auto-verify: ${enabled ? 'enabled' : 'disabled'}`,
        `Checks: typecheck=${runTypecheck}, lint=${runLint}`,
        `Limits: maxRetriesPerTurn=${maxRetriesPerTurn}, maxPackagesPerTurn=${maxPackagesPerTurn}`,
        `Pending edited code files: ${pending.length}`,
      ].join('\n'),
    }
  }

  if (subcommand === 'run') {
    const edited = service.peekEdits(invocation.agent.session.id)
    if (edited.length === 0) {
      return { kind: 'success', text: 'No edited code files recorded in this session yet.' }
    }
    const result = await service.verifyFiles(cwd, edited, invocation.signal)
    if (result.packagesChecked.length === 0) {
      return { kind: 'success', text: 'No workspace packages matched the edited files.' }
    }
    if (result.failures.length === 0) {
      return { kind: 'success', text: `All checks passed for: ${result.packagesChecked.join(', ')}` }
    }
    return {
      kind: 'error',
      text: formatVerificationFeedback(result.failures, 1, 1),
    }
  }

  return { kind: 'error', text: `Unknown subcommand "${subcommand}". ${VERIFY_USAGE}` }
}

/**
 * Mount `AutoVerifyService`, wire `tools/post-execute` and `agent/turn-stopping`
 * listeners, and register `/verify`.
 * @param ctx - Cordis context.
 * @param config - validated plugin configuration.
 */
export function apply(ctx: Context, config: AutoVerifyConfig): void {
  const service = new AutoVerifyService(ctx, config)

  ctx.on('tools/post-execute', async (exec, result, next) => {
    const out = await next()
    try {
      if (exec.agent && isEditToolName(exec.name) && !result.isError) {
        const paths = extractEditedPaths(exec.arguments)
        if (paths.length > 0) {
          service.recordEdits(exec.agent.session.id, paths)
        }
      }
    } catch (error) {
      ctx.logger.warn('auto-verify: failed to record edit in tools/post-execute: %s', String(error))
    }
    return out
  })

  ctx.on('agent/turn-stopping', async ({ agent, turn, signal }) => {
    try {
      await service.verifyOnTurnStopping(agent, turn, signal)
    } catch (error) {
      ctx.logger.warn('auto-verify: failed on agent/turn-stopping: %s', String(error))
    }
  })

  ctx.effect(() => ctx.commands.register({
    definitionId: CommandDefinitionId('@deepseek-ai/dsh-auto-verify'),
    name: 'verify',
    description: 'Inspect or manually run scoped typecheck and lint verification on edited packages',
    input: { hint: '[status | run]' },
    recordInput: false,
    handler: invocation => handleVerifyCommand(service, invocation),
  }))
}
