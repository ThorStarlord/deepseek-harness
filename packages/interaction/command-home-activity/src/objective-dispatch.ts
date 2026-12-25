/**
 * Objective-level authorization for a bounded Superagent task.
 *
 * The owner states an objective naming one bounded responsibility per project. This tool
 * resolves the exact configuration delta and the durable target Sessions, renders those exact
 * responsibilities for one approval, and then writes the same append-only responsibility facts
 * the authenticated coordination route writes: proposal, owner authorization, dispatch attempt and
 * dispatch settlement. A crash before settlement therefore leaves a durable uncertain dispatch
 * instead of a silent gap.
 *
 * This path is not the authenticated Client route: the owner authorization is derived from the
 * one-shot approval or the owner-selected trusted deployment mode rather than a Client-read
 * principal. Neither an admission receipt nor a durable responsibility fact is owner acceptance.
 * @module @deepseek-ai/dsh-command-home-activity/objective-dispatch
 */

import { randomUUID } from 'node:crypto'
import { registerAgentScopedTool } from './agent-tool-visibility.ts'
import { lstatSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { captureDirtyPathSet, captureRepositoryEvidence, compareRepositoryEvidence, type RepositoryEvidence } from './repository-evidence.ts'
import { ExpenditureEnvelope, type EnvelopeUsage } from './expenditure-envelope.ts'
import { ExpenditureEnvelopeStore } from './expenditure-store.ts'
import { StandingMandateStore, type StandingMandateSummary } from './standing-mandate.ts'
import { EXPENDITURE_REVIEW_RATIO, StallWatchdog } from './stall-watchdog.ts'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { ActivityId, type Activity } from '@deepseek-ai/dsh-home-activity'
import { activityResponsibilityRequestId } from '@deepseek-ai/dsh-home-activity/responsibilities'
import type { ActivityResponsibilityId } from '@deepseek-ai/dsh-home-activity/responsibility-types'
import { SessionId, type SessionEvent } from '@deepseek-ai/dsh-session'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { createUserMessage, lastAssistantStreamChunk, type GenerateOptions, type StreamChunk, type TokenUsage } from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-user-questions'
import type {} from '@deepseek-ai/dsh-session-query'
import type { PromptContentPart, SessionRequestId, SessionState } from '@deepseek-ai/dsh-api-session-controller/types'
import type { ApprovalPolicy } from '@deepseek-ai/dsh-user-approval'
import { z } from 'zod'

const PURSUE = 'pursue_activity_objective'
const COLLECT = 'collect_activity_objective_results'
const RECORD_VERIFICATION = 'record_activity_verification'
const INTERRUPT = 'interrupt_activity_objective'
const MAX_TARGETS = 4
const MAX_RECEIPTS = 8
const MAX_RESULT_CHARS = 6_000
const MAX_REPORT_EVENTS = 4_096
const MAX_LEDGER_SUMMARY = 4_000
const STALL_AFTER_MS = 5 * 60_000
const MAX_COLLECT_WAIT_MS = 10_000
const RECEIPT_PREFIX = 'Accepted objective prompt receipt: '
const DEFAULT_COORDINATOR_RESERVE_RATIO = 0.2
const MAX_COORDINATOR_RESERVE_RATIO = 0.9

/** One attempt/message usage sample and its cumulative totals. */
interface CachedTokenUsage {
  seq: number
  tokens: number
  last: { turn: number; step: number; buckets: TokenUsage } | null
}

/** Provider usage reported by one assistant settlement, including stream-only usage. */
function providerUsage(event: SessionEvent): TokenUsage | undefined {
  if (event.type === 'assistant/message') {
    return event.data.usage ?? lastAssistantStreamChunk(event.data.stream, 'usage')?.usage
  }
  if (event.type === 'assistant/attempt') return lastAssistantStreamChunk(event.data.stream, 'usage')?.usage
  return undefined
}

/** Retry position from an event declared outside this plugin's event-map graph. */
function retryPosition(event: SessionEvent): { turn: number; step: number } | undefined {
  const candidate = event as { type: string; data?: { turn?: unknown; step?: unknown } }
  if (candidate.type !== 'llm/retry-started') return undefined
  const turn = candidate.data?.turn
  const step = candidate.data?.step
  return typeof turn === 'number' && typeof step === 'number' ? { turn, step } : undefined
}

/** Compaction summarization usage from an event declared outside this plugin's event-map graph. */
function compactionUsage(event: SessionEvent): TokenUsage | undefined {
  const candidate = event as { type: string; data?: { usage?: TokenUsage } }
  return candidate.type === 'compaction/summary' ? candidate.data?.usage : undefined
}

/** Add one usage sample, replacing the previous sample for the same turn and step. */
function addUsage(cache: CachedTokenUsage, turn: number, step: number, usage: TokenUsage): void {
  const buckets: TokenUsage = {
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    cacheReadTokens: usage.cacheReadTokens ?? 0,
    cacheWriteTokens: usage.cacheWriteTokens ?? 0,
  }
  const previous = cache.last
  if (previous !== null && previous.turn === turn && previous.step === step) {
    cache.tokens -= previous.buckets.inputTokens + previous.buckets.outputTokens
      + (previous.buckets.cacheReadTokens ?? 0) + (previous.buckets.cacheWriteTokens ?? 0)
  }
  cache.tokens += buckets.inputTokens + buckets.outputTokens
    + (buckets.cacheReadTokens ?? 0) + (buckets.cacheWriteTokens ?? 0)
  cache.last = { turn, step, buckets }
}

/** Tools that can mutate repository files directly; used only to warn about read-only overreach. */
/** Structural token-meter reader used only for request-pressure estimates. */
interface TokenMeterReader {
  measure(session: unknown): { readonly totalTokens: number }
}

/** Narrow permission-preset service used only to constrain a newly created read-only Session. */
interface PermissionPresetReader {
  set(session: Agent['session'], name: string): void
}

/** One in-memory envelope plus the responsibility that authorized it. */
/** Process-local authorization and observed state for one Session envelope. */
export interface EnvelopeEntry {
  readonly envelope: ExpenditureEnvelope
  responsibilityId: string
  readonly coordinatorId?: string
  readonly title?: string
  readonly activityName?: string
  readonly activityId?: string
  /** Owner-issued standing mandate that reserved this envelope's allocation. */
  readonly mandateId?: string
  /** Exact standing-mandate reservation settled when this envelope is released. */
  readonly mandateReservationId?: string
  /** Session-carried authorization outranks a composition default. */
  sessionCarried?: boolean
  /** A provider request is admitted and its settlement is not yet durable. */
  pendingReservation?: boolean
  reviewNotified?: boolean
  denialNotified?: boolean
  unknownNotified?: boolean
  statusReported?: boolean
  persistenceFailed?: boolean
}

/** Event-driven expenditure observations emitted outside the watchdog timer. */
export type ExpenditureObservation =
  | { readonly kind: 'reservation-denied'; readonly estimated: number; readonly maxTokens: number }
  | { readonly kind: 'review'; readonly consumed: number; readonly limit: number }
  | { readonly kind: 'usage-unavailable'; readonly consumed: number; readonly limit: number }

const WRITE_TOOL_NAMES = new Set(['write', 'edit', 'apply_patch', 'str_replace_editor', 'create_file', 'delete_file'])

/** Delegation tools can create a child that writes outside the parent Session's guard. */
export const DELEGATION_TOOL_NAMES = new Set(['subagent', 'subagent_fork', 'workflow', 'coordinate_repositories', 'send_message', 'schedule_create', 'team_task_create'])

/** Bounds for the bounded path-level comparison shown at collection and verification. */
const MAX_BASELINE_EXAMPLES = 5
const MAX_COMPARISON_PATHS = 8
const MAX_BASELINE_SUMMARY_CHARS = 1_200
const MAX_BASELINE_REASON_CHARS = 300

/** Review bounds tighter than the durable proposal schema, so one approval stays reviewable. */
const REVIEW_LIMITS = {
  task: 1_200,
  expectedOutcome: 600,
  scopeItems: 8,
  scopeStatement: 300,
} as const

/** Descriptive boundaries for an Activity this objective creates; they grant no authority. */
const NEW_ACTIVITY_BOUNDARIES = Object.freeze({
  inScope: Object.freeze(['Carry out the authorized objective through the linked project Sessions.']),
  outOfScope: Object.freeze(['Do not modify repositories, permissions, or external state beyond the authorized target responsibilities.']),
})

const OUTPUT = {
  schema: { type: 'string' as const },
  render: (_args: unknown, value: string) => [{ type: 'text' as const, text: value }],
}

/** How much repository change one approved objective authorizes. */
type ChangeKind = 'read-only' | 'analysis' | 'implementation'

/** Verification outcomes the durable responsibility ledger accepts. */
type VerificationResult = 'passed' | 'failed' | 'inconclusive' | 'unavailable'

/** One project's exact bounded responsibility, before the target Session is resolved. */
interface ResponsibilityDraft {
  readonly path: string
  readonly task: string
  readonly expectedOutcome: string
  readonly inScope: readonly string[]
  readonly outOfScope: readonly string[]
  readonly prerequisites: readonly string[]
  readonly conflictingWork: readonly string[]
  readonly changeKind: ChangeKind
  readonly allowedPaths: readonly string[]
  readonly protectedPaths: readonly string[]
  readonly verification: readonly string[]
  /** Optional cumulative provider-token budget for this responsibility. */
  readonly tokenBudget?: number | undefined
  /** Optional estimated-hard expenditure envelope, separate from the advisory budget. */
  readonly hardTokenEnvelope?: number | undefined
  /** Optional exact root Session id the owner/coordinator selected for this target. */
  readonly requestedSessionId?: string | undefined
  /** Whether to create a fresh root Session for this responsibility. */
  readonly freshSession: boolean
  /** Optional bounded handoff from an earlier Session when creating a fresh one. */
  readonly handoff?: string | undefined
}

/** One resolved target Session with the responsibility authorized for it. */
interface Target extends ResponsibilityDraft {
  readonly title: string
  readonly workspaceId: string
  readonly sessionId: string
  readonly agentPreset?: string
  readonly rootSessionCount: number
  readonly selection: 'created' | 'blank' | 'newest' | 'explicit'
  readonly alternatives: readonly string[]
}

/** Resolved target Session identified by Workspace path, before its responsibility is attached. */
interface ResolvedTarget {
  readonly title: string
  readonly path: string
  readonly workspaceId: string
  readonly sessionId: string | null
  readonly rootSessionCount: number
  readonly selection: 'created' | 'blank' | 'newest' | 'explicit'
  readonly alternatives: readonly string[]
}

/** One resolved Workspace whose planned Session identity is known only after an approved create. */
interface PlannedTarget extends ResponsibilityDraft {
  readonly title: string
  readonly workspaceId: string
  readonly sessionId: string | null
  readonly agentPreset?: string
  readonly rootSessionCount: number
  readonly selection: 'created' | 'blank' | 'newest' | 'explicit'
  readonly alternatives: readonly string[]
}

const receiptSchema = z.object({
  activityId: z.string().min(1).max(128),
  coordinatorSessionId: z.string().min(1).max(256),
  coordinatorWorkspaceId: z.string().min(1).max(128),
  targets: z.array(z.object({
    title: z.string().min(1).max(200),
    path: z.string().min(1).max(1_024),
    workspaceId: z.string().min(1).max(128),
    sessionId: z.string().min(1).max(256),
    responsibilityId: z.string().uuid(),
    requestId: z.string().uuid(),
    afterSeq: z.number().int().min(-1),
    changeKind: z.enum(['read-only', 'analysis', 'implementation']).default('read-only'),
    allowedPaths: z.array(z.string().min(1).max(512)).max(16).default([]),
    protectedPaths: z.array(z.string().min(1).max(512)).max(16).default([]),
    verification: z.array(z.string().min(1).max(300)).max(8).default([]),
    tokenBudget: z.number().int().positive().max(2_000_000).optional(),
    hardTokenEnvelope: z.number().int().positive().max(2_000_000).optional(),
    tokenBaseline: z.number().int().nonnegative().optional(),
    baselinePathCount: z.number().int().nonnegative().default(0),
  })).min(1).max(MAX_TARGETS),
})
type ObjectiveReceipt = z.infer<typeof receiptSchema>
type AcceptedTarget = ObjectiveReceipt['targets'][number]

/** Register the objective dispatch and collection tools.
 * @param ctx - Application context with Activity, association, responsibility, approval, and Session services.
 * @param registrationOptions - Optional composition defaults; a default envelope governs Sessions with no explicit envelope.
 * @returns The disposer removing both registrations.
 */
export function registerActivityObjectiveTools(
  ctx: Context,
  registrationOptions: {
    defaultHardTokenEnvelope?: number
    standingMandates?: StandingMandateStore
    coordinatorReserveRatio?: number
  } = {},
): () => void {
  const coordinatorReserveRatio = registrationOptions.coordinatorReserveRatio ?? DEFAULT_COORDINATOR_RESERVE_RATIO
  if (!Number.isFinite(coordinatorReserveRatio) || coordinatorReserveRatio < 0 || coordinatorReserveRatio > MAX_COORDINATOR_RESERVE_RATIO) {
    throw new TypeError(`coordinatorReserveRatio must be between 0 and ${MAX_COORDINATOR_RESERVE_RATIO}`)
  }
  const coordinatorBudgetSummary = (envelope: NonNullable<Awaited<ReturnType<ExpenditureEnvelopeStore['get']>>>) => {
    const reservedTokens = Math.ceil(envelope.limitTokens * coordinatorReserveRatio)
    return {
      limitTokens: envelope.limitTokens,
      consumedTokens: envelope.consumedTokens,
      reservedTokens,
      availableTokens: Math.max(0, envelope.limitTokens - envelope.consumedTokens - reservedTokens),
      exhausted: envelope.exhausted,
      unknownUsage: envelope.unknownUsage,
    }
  }
  const readOnlyTargets = new Set<string>()
  const expenditureStore = new ExpenditureEnvelopeStore(ctx)
  const mandateStore = registrationOptions.standingMandates ?? new StandingMandateStore(ctx)
  ctx.effect(() => () => expenditureStore.close(), 'command-home-activity.expenditureStoreClose')
  if (registrationOptions.standingMandates === undefined) {
    ctx.effect(() => () => mandateStore.close(), 'command-home-activity.standingMandateStoreClose')
  }
  const expenditureEnvelopes = new Map<string, EnvelopeEntry>()
  const stopReadOnlyGuard = ctx.tools.guard((execution) => {
    const sessionId = execution.agent?.session.id
    if (sessionId === undefined) return
    if (expenditureEnvelopes.has(String(sessionId)) && DELEGATION_TOOL_NAMES.has(execution.name)) {
      return 'This Session is executing a responsibility with an estimated-hard expenditure envelope. Delegation is blocked because a child Session would not inherit the envelope.'
    }
    if (!readOnlyTargets.has(String(sessionId))) return
    if (DELEGATION_TOOL_NAMES.has(execution.name)) {
      return 'This Session is executing a strictly read-only objective responsibility. Delegation is blocked because a spawned agent could write outside this Session\'s guard.'
    }
    if (!WRITE_TOOL_NAMES.has(execution.name)) return
    return `This Session is executing a strictly read-only objective responsibility. Tool "${execution.name}" is blocked before dispatch; report findings without changing files.`
  })
  const observeExpenditure: { current?: ((event: ExpenditureObservation, sessionId: string, entry: EnvelopeEntry) => void) } = {}
  const stopExpenditureGuard = ctx.on('llm/stream', (options, next) =>
    governedExpenditureStream(ctx, options, next, expenditureEnvelopes, expenditureStore, (event, sessionId, entry) => {
      observeExpenditure.current?.(event, sessionId, entry)
    }, registrationOptions.defaultHardTokenEnvelope), { prepend: true })
  const releaseExpenditure = async (sessionId: string): Promise<void> => {
    const entry = expenditureEnvelopes.get(sessionId)
    let reservationId = entry?.mandateReservationId
    let consumed = entry?.envelope.consumed
    let unknownUsage = entry?.envelope.usageUnknown === true || entry?.pendingReservation === true
    if (entry === undefined) {
      const record = await expenditureStore.get(sessionId)
      reservationId = record?.mandateReservationId
      consumed = record?.consumedTokens
      unknownUsage = record?.unknownUsage === true || record?.pendingReservation === true
    }
    if (reservationId !== undefined) {
      await mandateStore.settleReservation(reservationId, {
        consumedTokens: consumed ?? 0,
        unknownUsage: unknownUsage === true,
      })
    }
    expenditureEnvelopes.delete(sessionId)
    await expenditureStore.delete(sessionId)
  }
  const stopExpenditureService = ctx.provide('sessionExpenditure', {
    authorize: async (request: {
      sessionId: string
      limitTokens: number
      coordinatorId?: string
      title?: string
      activityName?: string
      activityId?: string
    }) => {
      if (expenditureEnvelopes.has(request.sessionId)) throw new Error(`Session ${request.sessionId} already has an estimated-hard expenditure envelope.`)
      const entry: EnvelopeEntry = {
        envelope: new ExpenditureEnvelope(request.limitTokens),
        responsibilityId: '',
        ...(request.coordinatorId === undefined ? {} : { coordinatorId: request.coordinatorId }),
        ...(request.title === undefined ? {} : { title: request.title }),
        ...(request.activityName === undefined ? {} : { activityName: request.activityName }),
        ...(request.activityId === undefined ? {} : { activityId: request.activityId }),
      }
      expenditureEnvelopes.set(request.sessionId, entry)
      try {
        await persistEnvelope(expenditureStore, request.sessionId, entry)
      } catch (error: unknown) {
        expenditureEnvelopes.delete(request.sessionId)
        throw error
      }
    },
    release: async (sessionId: string) => { await releaseExpenditure(sessionId) },
  })
  const tokenTotals = new Map<string, CachedTokenUsage>()
  const readTargetTokens = async (sessionId: string, signal: AbortSignal): Promise<number> => {
    const cached = tokenTotals.get(sessionId) ?? { seq: -1, tokens: 0, last: null }
    const handle = await ctx.sessionPersistence.open(SessionId(sessionId), 'read', { signal })
    try {
      const { events } = await handle.read(cached.seq + 1, undefined, { signal })
      for (const event of events) {
        const retry = retryPosition(event)
        if (retry !== undefined) {
          if (cached.last?.turn === retry.turn && cached.last.step === retry.step) cached.last = null
        } else if (event.type === 'assistant/message' || event.type === 'assistant/attempt') {
          const usage = providerUsage(event)
          if (usage !== undefined) addUsage(cached, event.data.turn, event.data.step, usage)
        } else {
          const usage = compactionUsage(event)
          if (usage !== undefined) {
            cached.tokens += usage.inputTokens + usage.outputTokens
              + (usage.cacheReadTokens ?? 0) + (usage.cacheWriteTokens ?? 0)
          }
        }
      }
      const seq = events.at(-1)?.seq ?? cached.seq
      tokenTotals.set(sessionId, { ...cached, seq })
      return cached.tokens
    } finally {
      await handle.close()
    }
  }
  const supervisor = new StallWatchdog({
    intervalMs: 30_000,
    stallAfterMs: STALL_AFTER_MS,
    readState: async (sessionId, signal) => {
      const state = await ctx.sessionController.state({ sessionId: SessionId(sessionId) }, signal)
      let tokens: number | undefined
      try {
        tokens = await readTargetTokens(sessionId, signal)
      } catch (_error: unknown) {
        // Token usage is advisory; an unreadable log leaves the inactivity signal intact.
      }
      const expenditure = expenditureEnvelopes.get(sessionId)
      return {
        cursor: state.cursor,
        running: state.running,
        ...(tokens === undefined ? {} : { tokens }),
        ...(expenditure === undefined ? {} : {
          expenditure: { consumed: expenditure.envelope.consumed, limit: expenditure.envelope.limitTokens },
        }),
      }
    },
    onSettle: (sessionId, target) => {
      const coordinator = ctx.agents.get(target.coordinatorId)
      if (coordinator === undefined) return
      coordinator.inject(createUserMessage({
        source: { kind: 'user' },
        content: [{
          type: 'text',
          text: `Activity objective progress: target "${target.title}" (${sessionId}) has settled for "${target.activityName}". Call collect_activity_objective_results with exactly this Session id to read its attributed report. This notice is routing metadata only; it is not a completion claim.`,
        }],
      }))
    },
    onStall: (sessionId, target) => {
      const coordinator = ctx.agents.get(target.coordinatorId)
      if (coordinator === undefined) return false
      coordinator.inject(createUserMessage({
        source: { kind: 'user' },
        content: [{
          type: 'text',
          text: `Activity objective progress: target "${target.title}" (${sessionId}) has produced no new session event for more than ${Math.round(STALL_AFTER_MS / 60_000)} minutes. Do not infer completion. Collect the status, then prepare a bounded replacement responsibility with a new approval or ask the owner to cancel.`,
        }],
      }))
      return true
    },
    onExpenditure: (sessionId, target, consumedTokens, limitTokens) => {
      const coordinator = ctx.agents.get(target.coordinatorId)
      if (coordinator === undefined) return false
      coordinator.inject(createUserMessage({
        source: { kind: 'user' },
        content: [{
          type: 'text',
          text: `Activity hard-envelope review: target "${target.title}" (${sessionId}) has consumed ${consumedTokens.toLocaleString('en-US')} provider tokens against its estimated-hard envelope of ${limitTokens.toLocaleString('en-US')} for "${target.activityName}". This is a soft review threshold, not a completion or failure claim. Assess marginal value now; later requests will be refused once the envelope is exhausted.`,
        }],
      }))
      return true
    },
    onBudget: (sessionId, target, consumedTokens, tokenBudget) => {
      const coordinator = ctx.agents.get(target.coordinatorId)
      if (coordinator === undefined) return false
      coordinator.inject(createUserMessage({
        source: { kind: 'user' },
        content: [{
          type: 'text',
          text: `Activity resource notice: target "${target.title}" (${sessionId}) has consumed ${consumedTokens.toLocaleString('en-US')} provider tokens against its ${tokenBudget.toLocaleString('en-US')} budget for "${target.activityName}". This is an early warning, not a completion or failure claim. Collect the current status, then decide whether to continue, narrow the responsibility, replace it with a new approval, or ask the owner to cancel.`,
        }],
      }))
      return true
    },
  })
  observeExpenditure.current = (event, sessionId, entry) => {
    const coordinatorId = entry.coordinatorId
    if (coordinatorId === undefined) {
      if (event.kind !== 'review') return
      const owner = ctx.agents.get(SessionId(sessionId))
      if (owner === undefined || entry.reviewNotified || event.limit <= 0
        || event.consumed / event.limit < EXPENDITURE_REVIEW_RATIO) return
      entry.reviewNotified = true
      owner.inject(createUserMessage({
        source: { kind: 'user' },
        content: [{
          type: 'text',
          text: `Session hard-envelope review: this Session has consumed ${event.consumed.toLocaleString('en-US')} provider tokens against its estimated-hard envelope of ${event.limit.toLocaleString('en-US')}. This is a soft review threshold, not a completion or failure claim. Reserve enough for collection and closure; later requests will be refused once the envelope is exhausted.`,
        }],
      }))
      return
    }
    const coordinator = ctx.agents.get(SessionId(coordinatorId))
    if (coordinator === undefined) return
    const title = entry.title ?? 'target'
    const activityName = entry.activityName ?? 'objective'
    if (event.kind === 'review') {
      if (entry.reviewNotified || event.limit <= 0 || event.consumed / event.limit < EXPENDITURE_REVIEW_RATIO) return
      entry.reviewNotified = true
      supervisor.noteExpenditureNotified(sessionId)
      coordinator.inject(createUserMessage({
        source: { kind: 'user' },
        content: [{
          type: 'text',
          text: `Activity hard-envelope review: target "${title}" (${sessionId}) has consumed ${event.consumed.toLocaleString('en-US')} provider tokens against its estimated-hard envelope of ${event.limit.toLocaleString('en-US')} for "${activityName}". This is a soft review threshold, not a completion or failure claim. Assess marginal value now; later requests will be refused once the envelope is exhausted.`,
        }],
      }))
      return
    }
    if (event.kind === 'reservation-denied') {
      if (entry.denialNotified) return
      entry.denialNotified = true
      coordinator.inject(createUserMessage({
        source: { kind: 'user' },
        content: [{
          type: 'text',
          text: `Activity hard-envelope admission denied: target "${title}" (${sessionId}) could not reserve an estimated ${event.estimated.toLocaleString('en-US')} tokens with max output ${event.maxTokens.toLocaleString('en-US')} against an envelope of ${entry.envelope.limitTokens.toLocaleString('en-US')}; consumed ${entry.envelope.consumed.toLocaleString('en-US')}. No provider call was started. Do not carry out this target's remaining work in this Session unless the owner asks for that. Collect what the target produced, state what is done and what remains, then dispatch a narrower successor responsibility or ask the owner how to proceed.`,
        }],
      }))
      return
    }
    if (entry.unknownNotified) return
    entry.unknownNotified = true
    coordinator.inject(createUserMessage({
      source: { kind: 'user' },
      content: [{
        type: 'text',
        text: `Activity hard-envelope usage unavailable: target "${title}" (${sessionId}) settled without reliable provider usage for "${activityName}". Later requests are refused until the authorization state is resolved. Do not infer completion, and do not carry out this target's remaining work in this Session unless the owner asks for that.`,
      }],
    }))
  }
  const stopTargetNotifications = ctx.on('session/event', (session, event) => {
    if (event.type !== 'turn/end') return
    supervisor.settle(String(session.id))
  })

  const pursue = registerAgentScopedTool(ctx, defineTool({
    name: PURSUE,
    description: 'Fulfill one bounded owner objective across the coordinator\'s designated project Sessions. It resolves the exact configuration delta, reusing an Activity with the exact name or creating it, and reusing an idle root Session in each project Workspace or creating one when none exists; a target may explicitly request a fresh Session with a bounded knowledge handoff when retained context burden makes continuation uneconomic. It presents one exact responsibility per project as ONE approval request, and only if the owner allows it creates the missing Activity and root Sessions, links the missing Activity associations, records one durable responsibility per project, and delivers one task prompt per target. Use changeKind implementation only when the owner explicitly requests repository transformation; read-only and analysis responsibilities remain non-mutating. A read-only target is refused unless its effective Session sandbox mode is read-only (or a newly created target would use the deployment read-only default); the route never silently represents an unconfined target as enforced read-only. It never invents a target or grants authority beyond the reviewed responsibilities. The approval review may include each target Session\'s bounded title, active goal, last-activity time and running/blank/busy state from the Session list; it reads no message content. Use it instead of investigating several registered project Workspaces directly in this conversation.',
    parameters: {
      activityName: { type: 'string', required: true, description: 'Short exact Activity name derived from the objective; an existing Activity with exactly this name is reused, otherwise it is created with this objective.' },
      objective: { type: 'string', required: true, description: 'One-line objective, echoed in the approval review and recorded when the Activity is created.' },
      mandateId: { type: 'string', description: 'Optional owner-issued standing-mandate id for this exact Activity and supervising Session. When present, the supervisor must match the mandate, every target Workspace, Session and change kind must be in its scope, and the target hard envelopes are reserved from its cumulative allocation instead of requesting a new one-shot approval. The existing one-shot route remains the default when this is omitted.' },
      changeKind: { type: 'string', description: 'One of read-only, analysis, or implementation. Defaults to read-only. implementation authorizes repository file changes only inside each target\'s allowedPaths and requires at least one allowed path per target; analysis allows artifact/receipt creation only. The owner sees this authority in the one approval.' },
      targets: {
        type: 'array',
        required: true,
        description: 'One exact bounded responsibility per project Workspace root, at most four. Each entry names the absolute root and that target\'s own task and scope; different targets may carry different work.',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            path: { type: 'string', required: true, description: 'Absolute project Workspace root. Its newest idle root Session is reused by default; when it has none, one is created on approval.' },
            sessionId: { type: 'string', description: 'Optional exact root Session id in this Workspace to target instead of the automatic newest-idle selection. It must be an unarchived root Session whose cwd is this path and must not be the coordinator.' },
            freshSession: { type: 'boolean', description: 'Set true to create a new root Session for this responsibility instead of reusing an idle one. Use when retained context burden makes the current Session economically unable to continue; the new Session gets a separate hard envelope when supplied.' },
            handoff: { type: 'string', description: 'Optional single-line knowledge handoff, at most 4,000 characters, included in the fresh Session prompt. Requires freshSession: true. Use it to preserve established evidence and decisions without reconstructing them.' },
            task: { type: 'string', required: true, description: `Single-line task for this target, at most ${REVIEW_LIMITS.task} characters.` },
            expectedOutcome: { type: 'string', required: true, description: `Single-line outcome that would complete the task, at most ${REVIEW_LIMITS.expectedOutcome} characters.` },
            inScope: { type: 'array', required: true, description: `At least one single-line in-scope statement, at most ${REVIEW_LIMITS.scopeItems}.` },
            outOfScope: { type: 'array', description: `Optional single-line out-of-scope statements, at most ${REVIEW_LIMITS.scopeItems}.` },
            prerequisites: { type: 'array', description: `Optional single-line prerequisites, at most ${REVIEW_LIMITS.scopeItems}.` },
            conflictingWork: { type: 'array', description: `Optional single-line known conflicting or overlapping work, at most ${REVIEW_LIMITS.scopeItems}.` },
            allowedPaths: { type: 'array', description: 'Optional repository-relative paths or globs this target may modify. A path ending in "/" authorizes every path under that directory; a path containing "*" is a simple glob; otherwise the path must match exactly. Required, with at least one entry, when changeKind is implementation; analysis uses these only for artifacts.' },
            protectedPaths: { type: 'array', description: 'Optional repository-relative paths or globs that must not change. A change to a protected path fails verification even when the path is also allowed.' },
            verification: { type: 'array', description: 'Optional repository-relative checks or commands the target should run and report.' },
            tokenBudget: { type: 'number', description: 'Optional positive cumulative provider-token budget for this responsibility, at most 2,000,000. The supervisor observes durable provider usage every 30 seconds and sends one early budget notice at the threshold; it never cancels the target automatically.' },
            hardTokenEnvelope: { type: 'number', description: 'Optional separately authorized estimated-hard expenditure envelope in provider tokens since admission, at most 2,000,000. The route reserves estimated request pressure before each provider call in that target Session and refuses calls that cannot fit. This is an estimated containment contract, not an exact ceiling: one in-flight request may settle above its reservation, which then blocks subsequent requests. Missing usage blocks future requests.' },
          },
        },
      },
    },
    output: OUTPUT,
    async execute(args, exec) {
      const agent = requireLiveRoot(ctx, exec.agent)
      exec.signal.throwIfAborted()
      await denyActiveDelegatedTarget(ctx, agent, exec.signal)
      const activityName = singleLine(args.activityName, 'Activity name', 120)
      const objective = singleLine(args.objective, 'Objective', 2_000)
      const changeKind = objectiveChangeKind(args.changeKind)
      const existingActivity = findActivity(ctx, activityName)
      let mandate: StandingMandateSummary | undefined
      if (args.mandateId !== undefined) {
        const parsedMandateId = z.uuid().safeParse(args.mandateId)
        if (!parsedMandateId.success) throw new Error('mandateId must be a UUID.')
        mandate = await mandateStore.get(parsedMandateId.data)
        if (mandate === undefined) throw new Error(`No standing mandate has id ${parsedMandateId.data}.`)
        if (existingActivity === undefined || mandate.mandate.activityId !== String(existingActivity.id)) {
          throw new Error('A standing mandate can be used only with its exact existing Activity and Activity name.')
        }
        if (mandate.mandate.supervisorSessionId !== String(agent.session.id)) {
          throw new Error('This Session is not the supervisor authorized by the standing mandate.')
        }
        if (!mandate.active) {
          throw new Error('The standing mandate is revoked, expired, or has unknown settled usage and cannot authorize new dispatch.')
        }
      }
      const coordinator = requireCoordinatorWorkspace(ctx, agent)
      const drafts = responsibilityDrafts(args.targets, changeKind)
      const targets = await attachAll(ctx, drafts, agent.session.id)
      await assertReadOnlyAuthority(ctx, targets)
      if (mandate !== undefined) {
        const record = mandate.mandate
        if (changeKind === 'implementation' || !record.allowedChangeKinds.includes(changeKind)) {
          throw new Error(
            `The standing mandate does not authorize ${changeKind} responsibilities; `
            + `its bounded kinds are ${record.allowedChangeKinds.join(', ')}.`,
          )
        }
        if (new Set(targets.map(target => target.sessionId)).size !== targets.length) {
          throw new Error('A standing mandate may target each selected Session only once per objective.')
        }
        for (const target of targets) {
          if (target.selection !== 'explicit') {
            throw new Error(
              `Target "${target.title}" must explicitly select its Session under a standing mandate. `
              + 'Automatic or fresh Session selection could substitute a Session the owner did not authorize.',
            )
          }
          if (
            !record.workspaceIds.includes(target.workspaceId)
            || target.sessionId === null
            || !record.targetSessionIds.includes(target.sessionId)
          ) {
            throw new Error(
              `Target "${target.title}" is outside the Workspaces or Sessions selected by the standing mandate. `
              + 'A mandate requires existing selected target Sessions; it does not create new ones.',
            )
          }
          if (target.hardTokenEnvelope === undefined) {
            throw new Error(
              `The standing mandate requires an explicit hardTokenEnvelope for "${target.title}" `
              + 'so it can reserve cumulative allocation before dispatch.',
            )
          }
        }
      }
      const coordinatorEnvelope = await expenditureStore.get(agent.session.id)
      const coordinatorBudget = coordinatorEnvelope === undefined ? undefined : coordinatorBudgetSummary(coordinatorEnvelope)
      if (coordinatorBudget !== undefined) {
        if (coordinatorBudget.exhausted || coordinatorBudget.unknownUsage) {
          throw new Error('The coordinating Session has an exhausted or unverified expenditure envelope and cannot dispatch further paid work.')
        }
        let delegated = 0
        for (const target of targets) {
          if (target.hardTokenEnvelope === undefined) {
            throw new Error(`The governed coordinating Session requires an explicit hardTokenEnvelope for "${target.title}" before dispatch.`)
          }
          delegated += target.hardTokenEnvelope
        }
        const currentSessions = new Set(targets.flatMap(target => target.sessionId === null ? [] : [target.sessionId]))
        let outstanding = 0
        const counted = new Set<string>()
        for (const record of await expenditureStore.list()) {
          if (record.coordinatorId === String(agent.session.id) && !currentSessions.has(record.sessionId)) {
            outstanding += record.limitTokens
            counted.add(record.sessionId)
          }
        }
        for (const [sessionId, entry] of expenditureEnvelopes) {
          if (entry.coordinatorId === String(agent.session.id) && !currentSessions.has(sessionId) && !counted.has(sessionId)) {
            outstanding += entry.envelope.limitTokens
          }
        }
        const projected = outstanding + delegated
        if (projected > coordinatorBudget.availableTokens) {
          throw new Error(`The combined outstanding and requested target hardTokenEnvelope (${projected.toLocaleString('en-US')}) exceeds the coordinating Session's remaining authorized envelope available for target delegation (${coordinatorBudget.availableTokens.toLocaleString('en-US')} of ${coordinatorBudget.limitTokens.toLocaleString('en-US')}; ${coordinatorBudget.reservedTokens.toLocaleString('en-US')} reserved for coordinator collection and closure). Narrow the responsibility or reduce the delegated envelopes.`)
        }
      }
      const delta = configurationDelta(
        ctx, existingActivity, activityName, objective, changeKind, coordinator.id, agent.session.id, targets,
      )
      const handoffs = await sessionHandoffs(ctx, targets, exec.signal)
      const review = renderReview(objective, activityName, existingActivity, coordinator.path, targets, delta, handoffs)
        + (mandate === undefined ? '' : `\nStanding mandate: ${mandate.mandate.id} — allocation `
          + `${mandate.mandate.allocationTokens.toLocaleString('en-US')} tokens; `
          + `reserved ${mandate.reservedTokens.toLocaleString('en-US')}; `
          + `settled ${mandate.settledTokens.toLocaleString('en-US')}; `
          + `available ${mandate.availableTokens.toLocaleString('en-US')}. `
          + 'This dispatch reserves each target\'s hard envelope from that allocation before admission.')
        + (coordinatorBudget === undefined ? '' : `\nCoordinator hard envelope: ${coordinatorBudget.consumedTokens.toLocaleString('en-US')} consumed of ${coordinatorBudget.limitTokens.toLocaleString('en-US')}; ${coordinatorBudget.reservedTokens.toLocaleString('en-US')} reserved for coordinator collection and closure; ${coordinatorBudget.availableTokens.toLocaleString('en-US')} available for target delegation.`)
      const reviewedFacts = JSON.stringify([
        existingActivity ?? null, coordinator, targets, delta, mandate?.mandate.id ?? null, coordinatorBudget ?? null,
      ])

      // Trusted autonomy is an owner-selected deployment mode, never something the model can
      // assert: it is read from the Host process environment, which only the owner controls.
      let authorization = 'trusted-autonomy'
      if (mandate !== undefined) {
        authorization = 'standing-mandate'
      } else if (!trustedAutonomy()) {
        const outcome = await ctx.approval.request({
          agent,
          toolName: PURSUE,
          ...exec.callId === undefined ? {} : { callId: exec.callId },
          reason: review,
          signal: exec.signal,
        })
        if (outcome !== 'allowed-once') {
          if (ctx.approval.effectivePolicy(agent.session) === 'never') {
            const asked = await askOwnerViaQuestion(ctx, agent, review, exec.signal)
            if (asked !== true) return notAuthorized(review, outcome, ctx.approval.effectivePolicy(agent.session), asked === false)
            authorization = 'owner-question'
          } else {
            return notAuthorized(review, outcome, ctx.approval.effectivePolicy(agent.session))
          }
        } else {
          authorization = ctx.approval.delegatesTo(PURSUE) ? 'delegated-autonomy' : 'owner-approval'
        }
      }

      // Re-resolve the complete reviewed target set after the approval wait.
      // Trusted mode is still an owner deployment choice; it does not excuse ambiguity.
      requireLiveRoot(ctx, agent)
      exec.signal.throwIfAborted()
      await denyActiveDelegatedTarget(ctx, agent, exec.signal)
      const currentActivity = findActivity(ctx, activityName)
      const currentCoordinator = requireCoordinatorWorkspace(ctx, agent)
      const currentTargets = await attachAll(ctx, drafts, agent.session.id)
      const currentDelta = configurationDelta(
        ctx, currentActivity, activityName, objective, changeKind, currentCoordinator.id, agent.session.id, currentTargets,
      )
      const currentCoordinatorEnvelope = await expenditureStore.get(agent.session.id)
      const currentCoordinatorBudget = currentCoordinatorEnvelope === undefined
        ? undefined
        : coordinatorBudgetSummary(currentCoordinatorEnvelope)
      if (reviewedFacts !== JSON.stringify([
        currentActivity ?? null, currentCoordinator, currentTargets, currentDelta, mandate?.mandate.id ?? null,
        currentCoordinatorBudget ?? null,
      ])) {
        return 'Nothing was linked, recorded or prompted: the reviewed Activity, target or configuration changed. '
          + 'Prepare a fresh objective.'
      }
      let currentMandate: StandingMandateSummary | undefined
      if (mandate !== undefined) {
        currentMandate = await mandateStore.get(mandate.mandate.id)
        if (currentMandate === undefined || !currentMandate.active) {
          return 'Nothing was linked, recorded or prompted: the standing mandate is no longer active. '
            + 'Revoked, expired, or unknown-usage mandates cannot authorize new dispatch.'
        }
      }

      // The approval covers this creation and the creation of one root Session in each target
      // Workspace that had none. Both are idempotent on retry: an Activity keeps its exact name,
      // and an already-created Session is found as the single root Session next time.
      const activity = currentActivity ?? await ctx.homeActivities.create({
        name: activityName,
        objective,
        boundaries: {
          inScope: [...NEW_ACTIVITY_BOUNDARIES.inScope],
          outOfScope: [...NEW_ACTIVITY_BOUNDARIES.outOfScope],
        },
      })
      let targetSessions: Target[]
      try {
        targetSessions = await materializeTargets(ctx, currentTargets, agent.session.id)
      } catch (error: unknown) {
        return [
          `No prompt was sent: the approved Activity "${activity.name}" (${activity.id}) is saved, but every target Session could not be established.`,
          `Cause: ${error instanceof Error ? error.message : 'unknown failure'}`,
          'Inspect the registered Workspaces before preparing a fresh objective; any Session already created is reusable, and no responsibility was recorded.',
        ].join('\n')
      }

      const applied = await applyDelta(ctx, activity, currentCoordinator.id, agent.session.id, targetSessions)
      const dispatched: AcceptedTarget[] = []
      const recorded: string[] = []
      let interruption: string | undefined
      for (const reviewed of targetSessions) {
        exec.signal.throwIfAborted()
        if (targetSessionIsArchived(ctx, reviewed.sessionId)) {
          interruption = `Target ${reviewed.title} became archived before dispatch; no responsibility was recorded for it and remaining prompts were not sent.`
          break
        }
        let target = reviewed
        validateReceiptTarget(ctx, activity, currentCoordinator.id, agent.session.id, reviewed)
        let state = await ctx.sessionController.state({ sessionId: SessionId(target.sessionId) }, exec.signal)
        if (state.running || (state.queue?.length ?? 0) > 0 || state.pendingInput.length > 0) {
          if (reviewed.selection === 'explicit') {
            interruption = `Target ${reviewed.title} is busy. The explicitly selected Session ${reviewed.sessionId} was not replaced with a fallback; no responsibility was recorded for it. Reuse that Session when it is idle, or prepare a new objective without sessionId to allow automatic selection. Remaining prompts were not sent.`
            break
          }
          const alternateCandidates = reviewed.alternatives
          let selectedFallback: string | undefined
          for (const alternative of alternateCandidates) {
            if (targetSessionIsArchived(ctx, alternative)) continue
            const candidate = { ...reviewed, sessionId: alternative }
            // An approved fallback need not already be linked to the Activity.
            validateReceiptTarget(ctx, activity, currentCoordinator.id, agent.session.id, candidate, false)
            const alternativeId = SessionId(alternative)
            const header = ctx.agents.get(alternativeId)?.session.header
              ?? (await ctx.sessionPersistence.stat(alternativeId))?.header
            if (header?.id !== alternativeId || header.origin === 'subagent' || header.cwd !== candidate.path) continue
            const candidateState = await ctx.sessionController.state({ sessionId: SessionId(alternative) }, exec.signal)
            if (!candidateState.running && (candidateState.queue?.length ?? 0) === 0 && candidateState.pendingInput.length === 0) {
              selectedFallback = alternative
              break
            }
          }
          if (selectedFallback === undefined) {
            interruption = `Target ${reviewed.title} is busy and no reviewed fallback idle Session is available; no responsibility was recorded for it and remaining prompts were not sent.${alternateCandidates.length === 0 ? '' : ' The reviewed fallback identities were also busy.'}`
            break
          }
          target = { ...reviewed, sessionId: selectedFallback }
          if (targetSessionIsArchived(ctx, selectedFallback)) {
            interruption = `Reviewed fallback for ${target.title} became archived; remaining prompts were not sent.`
            break
          }
          await assertReadOnlyAuthority(ctx, [target])
          await ctx.homeActivityAssociations.linkSession(activity.id, SessionId(selectedFallback))
          validateReceiptTarget(ctx, activity, currentCoordinator.id, agent.session.id, target)
          state = await ctx.sessionController.state({ sessionId: SessionId(selectedFallback) }, exec.signal)
          if (state.running || (state.queue?.length ?? 0) > 0 || state.pendingInput.length > 0) {
            interruption = `Reviewed fallback for ${target.title} became busy; remaining prompts were not sent.`
            break
          }
        }
        let baseline: RepositoryEvidence | undefined
        if (target.changeKind !== 'read-only') {
          try {
            baseline = await captureRepositoryEvidence(target.path)
          } catch (error: unknown) {
            interruption = `No prompt was sent to ${target.title}: a complete repository baseline could not be captured (${error instanceof Error ? error.message : 'unknown failure'}).`
            break
          }
        }
        // Capture can take time; do not queue into a Session that became busy during it.
        state = await ctx.sessionController.state({ sessionId: SessionId(target.sessionId) }, exec.signal)
        if (state.running || (state.queue?.length ?? 0) > 0 || state.pendingInput.length > 0) {
          interruption = `Target ${target.title} became busy before dispatch; remaining prompts were not sent.`
          break
        }
        if (targetSessionIsArchived(ctx, target.sessionId)) {
          interruption = `Target ${target.title} became archived before dispatch; no responsibility was recorded for it and remaining prompts were not sent.`
          break
        }
        let tokenBaseline: number | undefined
        if (target.tokenBudget !== undefined) {
          try {
            tokenBaseline = await readTargetTokens(target.sessionId, exec.signal)
          } catch (error: unknown) {
            if (exec.signal.aborted) throw error
            interruption = `No prompt was sent to ${target.title}: the token baseline could not be read (${error instanceof Error ? error.message : 'unknown failure'}).`
            break
          }
        }
        supervisor.watch(target.sessionId, {
          coordinatorId: agent.session.id,
          title: target.title,
          activityName: activity.name,
        }, state.cursor, Date.now(), target.tokenBudget, tokenBaseline ?? 0)
        let mandateReservationId: string | undefined
        if (currentMandate !== undefined) {
          let priorTargetEnvelope = expenditureEnvelopes.has(target.sessionId)
          if (!priorTargetEnvelope) {
            try {
              priorTargetEnvelope = (await expenditureStore.get(target.sessionId)) !== undefined
            } catch (error: unknown) {
              interruption = `No prompt was sent to ${target.title}: the existing target expenditure state `
                + `could not be read (${error instanceof Error ? error.message : 'unknown failure'}).`
              break
            }
          }
          if (priorTargetEnvelope) {
            interruption = `No prompt was sent to ${target.title}: that target already has an open or durable `
              + 'expenditure envelope. Collect or release it before dispatching under a standing mandate; the route '
              + 'will not overwrite prior containment or an outstanding mandate reservation.'
            break
          }
          if (target.hardTokenEnvelope === undefined) {
            interruption = `No prompt was sent to ${target.title}: the standing mandate requires an explicit `
              + 'hardTokenEnvelope so allocation can be reserved before admission.'
            break
          }
          try {
            const reservation = await mandateStore.reserve({
              mandateId: currentMandate.mandate.id,
              targetSessionId: target.sessionId,
              amountTokens: target.hardTokenEnvelope,
            })
            mandateReservationId = reservation.id
          } catch (error: unknown) {
            interruption = `No prompt was sent to ${target.title}: the standing mandate could not reserve `
              + `cumulative allocation (${error instanceof Error ? error.message : 'unknown failure'}).`
            break
          }
        }
        if (target.hardTokenEnvelope !== undefined) {
          expenditureEnvelopes.set(target.sessionId, {
            envelope: new ExpenditureEnvelope(target.hardTokenEnvelope),
            responsibilityId: '',
            coordinatorId: String(agent.session.id),
            title: target.title,
            activityName: activity.name,
            activityId: String(activity.id),
            ...(currentMandate === undefined ? {} : { mandateId: currentMandate.mandate.id }),
            ...(mandateReservationId === undefined ? {} : { mandateReservationId }),
          })
          const pendingEnvelope = expenditureEnvelopes.get(target.sessionId)
          if (pendingEnvelope !== undefined) {
            try {
              await persistEnvelope(expenditureStore, target.sessionId, pendingEnvelope)
            } catch (error: unknown) {
              expenditureEnvelopes.delete(target.sessionId)
              supervisor.retract(target.sessionId)
              if (mandateReservationId !== undefined) {
                await mandateStore.settleReservation(mandateReservationId, {
                  consumedTokens: 0,
                  unknownUsage: false,
                }).catch(() => undefined)
              }
              interruption = `No prompt was sent to ${target.title}: the durable expenditure authorization `
                + `could not be recorded (${error instanceof Error ? error.message : 'unknown failure'}).`
              break
            }
          }
        } else {
          expenditureEnvelopes.delete(target.sessionId)
          try {
            await expenditureStore.delete(target.sessionId)
          } catch (error: unknown) {
            supervisor.retract(target.sessionId)
            interruption = `No prompt was sent to ${target.title}: the prior durable expenditure state `
              + `could not be cleared (${error instanceof Error ? error.message : 'unknown failure'}).`
            break
          }
        }
        if (target.changeKind === 'read-only') readOnlyTargets.add(target.sessionId)
        else readOnlyTargets.delete(target.sessionId)
        let delivery: Awaited<ReturnType<typeof deliver>>
        try {
          delivery = await deliver(ctx, activity, agent, target, baseline, exec.signal, currentMandate?.mandate.id)
        } catch (error: unknown) {
          readOnlyTargets.delete(target.sessionId)
          try {
            await releaseExpenditure(target.sessionId)
          } catch (_releaseError: unknown) {
            // The delivery failure below is the primary interruption; the durable state remains fail-closed.
          }
          supervisor.retract(target.sessionId)
          interruption = `No prompt was sent to ${target.title}: ${error instanceof Error ? error.message : 'unknown failure'}.`
          break
        }
        if (delivery.kind !== 'accepted') {
          if (delivery.kind === 'uncertain') {
            // The prompt may have been admitted. Keep the envelope and supervision until
            // collection or an explicit intervention reconciles the responsibility.
          } else {
            readOnlyTargets.delete(target.sessionId)
            try {
              await releaseExpenditure(target.sessionId)
            } catch (error: unknown) {
              supervisor.retract(target.sessionId)
              const deliveryOutcome = delivery.kind === 'admission-unavailable'
                ? `Prompt not sent to ${target.title}: ${delivery.reason}.`
                : `Prompt admission was not established for ${target.title}; the responsibility records the rejection.`
              interruption = `${deliveryOutcome} Cleanup also failed: the prior durable expenditure state could not be cleared (${error instanceof Error ? error.message : 'unknown failure'}).`
              break
            }
            supervisor.retract(target.sessionId)
          }
        } else {
          const envelopeEntry = expenditureEnvelopes.get(target.sessionId)
          if (envelopeEntry !== undefined) {
            envelopeEntry.responsibilityId = delivery.responsibilityId
            try {
              await persistEnvelope(expenditureStore, target.sessionId, envelopeEntry)
            } catch (_error: unknown) {
              envelopeEntry.persistenceFailed = true
            }
          }
        }
        let mandateLinkFailed = false
        if (mandateReservationId !== undefined && delivery.kind !== 'admission-unavailable') {
          try {
            await mandateStore.linkReservation(mandateReservationId, String(delivery.responsibilityId))
          } catch (error: unknown) {
            interruption = `Prompt handling for ${target.title} reached ${delivery.kind}, but the standing-mandate reservation could not be linked to its responsibility (${error instanceof Error ? error.message : 'unknown failure'}). Inspect the mandate reservations before continuing; no further prompts were sent.`
            mandateLinkFailed = true
          }
        }
        if (delivery.kind === 'admission-unavailable') {
          interruption = `Prompt not sent to ${target.title}: ${delivery.reason}. Inspect the responsibility ledger before retrying. Remaining prompts were not sent.`
          break
        }
        recorded.push(`${target.title} — responsibility ${delivery.responsibilityId}`)
        if (delivery.kind === 'not-admitted') {
          interruption = `Prompt admission was not established for ${target.title}; the responsibility records the rejection and remaining prompts were not sent.`
          break
        }
        if (delivery.kind === 'uncertain') {
          interruption = `Delivery to ${target.title} is uncertain; its responsibility records the attempt with an uncertain settlement. Inspect the exact target Session before retrying, and do not repeat the dispatch.`
          break
        }
        dispatched.push({
          ...target,
          allowedPaths: [...target.allowedPaths],
          protectedPaths: [...target.protectedPaths],
          verification: [...target.verification],
          ...(target.tokenBudget === undefined ? {} : { tokenBudget: target.tokenBudget }),
          ...(target.hardTokenEnvelope === undefined ? {} : { hardTokenEnvelope: target.hardTokenEnvelope }),
          ...(target.tokenBudget === undefined ? {} : { tokenBaseline: tokenBaseline ?? 0 }),
          baselinePathCount: baseline?.entries.length ?? 0,
          responsibilityId: delivery.responsibilityId,
          requestId: delivery.requestId,
          afterSeq: state.cursor,
        })
        if (mandateLinkFailed) break
      }
      if (currentMandate !== undefined) {
        currentMandate = await mandateStore.get(currentMandate.mandate.id) ?? currentMandate
      }
      const receipt: ObjectiveReceipt = {
        activityId: String(activity.id),
        coordinatorSessionId: String(agent.session.id),
        coordinatorWorkspaceId: currentCoordinator.id,
        targets: dispatched,
      }
      return [
        `Objective authorization (${authorization}): ${activity.name}`,
        ...(currentMandate === undefined ? [] : [`Standing mandate: ${currentMandate.mandate.id} — cumulative allocation ${currentMandate.mandate.allocationTokens.toLocaleString('en-US')} tokens; reserved ${currentMandate.reservedTokens.toLocaleString('en-US')}; settled ${currentMandate.settledTokens.toLocaleString('en-US')}; available ${currentMandate.availableTokens.toLocaleString('en-US')}.`]),
        `Objective: ${objective}`,
        applied.length === 0 ? 'Configuration: already complete; nothing new was linked.' : `Configuration applied: ${applied.join('; ')}.`,
        ...(recorded.length === 0 ? [] : ['Durable responsibilities recorded:', ...recorded.map(item => `- ${item}`)]),
        // The interruption precedes the receipt because the receipt must stay the last line, which
        // is what makes it recoverable through the same result whether or not every target admitted.
        ...(interruption === undefined ? [] : [interruption]),
        'Prompt admission confirmed for:',
        ...dispatched.map(target => `- ${target.title} — ${target.sessionId}`),
        ...(dispatched.length === 0 ? ['No confirmed target admission.'] : [
          interruption === undefined
            ? 'Collect the attributed results using exactly the confirmed Session ids above.'
            : 'Collect the admitted results using exactly the confirmed Session ids above; the interruption above is not part of the receipt.',
          RECEIPT_PREFIX + JSON.stringify(receipt),
        ]),
      ].join('\n')
    },
  }), ({ agent }) => isCandidate(ctx, agent))

  const collect = registerAgentScopedTool(ctx, defineTool({
    name: COLLECT,
    description: 'Recover bounded assistant results attributable to a native objective dispatch receipt in this coordinating Session. Only Session ids named by such a receipt are allowed, and a repeated target resolves to its newest receipt. It records the observed target state and any attributed report as durable responsibility facts. By default it returns immediately with current status; use waitMs only for a bounded explicit wait. Settled targets wake the coordinator with a progress notice. Results are self-reports, not independent verification.',
    parameters: {
      sessionIds: { type: 'array', required: true, description: 'Exact target Session ids named by a native objective receipt of this coordinator.' },
      waitMs: { type: 'number', description: 'Optional short bounded wait per target before returning status; defaults to 0 and is capped at 10 seconds. Use the progress notice for longer work.' },
      timeoutMs: { type: 'number', description: 'Deprecated alias for waitMs, also capped at 10 seconds.' },
    },
    output: OUTPUT,
    async execute(args, exec) {
      const agent = requireLiveRoot(ctx, exec.agent)
      exec.signal.throwIfAborted()
      const receipts = objectiveReceipts(agent.session.snapshotEvents(), agent.session.id)
      const requested = stringList(args.sessionIds)
      if (requested.length === 0 || requested.length > MAX_TARGETS || new Set(requested).size !== requested.length) {
        throw new Error('Collect only confirmed Session ids named by a native objective receipt in this coordinator.')
      }
      const located = requested.map((id) => {
        const candidates = receiptTargetsFor(receipts, id)
        const newest = candidates[0]
        if (newest === undefined) {
          throw new Error(receipts.length === 0
            ? 'Collect only confirmed Session ids named by a native objective receipt in this coordinator. This coordinator has no objective receipt.'
            : `No receipt among the most recent ${MAX_RECEIPTS} this coordinator produced names that Session. Collect only ids from a recent native objective receipt; older admitted work is not collectable here.`)
        }
        // A newer objective to the same target must not strand the earlier one: prefer the
        // newest receipt whose responsibility still has no recorded report.
        const unreported = candidates.find(candidate => !hasRecordedReport(ctx, candidate.receipt.activityId, candidate.target))
        return unreported ?? newest
      })
      const activities = new Map<string, Activity>()
      for (const { receipt } of located) {
        if (activities.has(receipt.activityId)) continue
        const activity = ctx.homeActivities.get(ActivityId(receipt.activityId))
        if (activity === undefined) throw new Error(`The receipt Activity ${receipt.activityId} is no longer available.`)
        activities.set(receipt.activityId, activity)
      }
      for (const { receipt, target } of located) {
        const activity = requireRecordedActivity(activities, receipt.activityId)
        validateReceiptTarget(ctx, activity, receipt.coordinatorWorkspaceId, agent.session.id, target)
      }
      const waitMs = typeof args.waitMs === 'number'
        ? Math.min(Math.max(args.waitMs, 0), MAX_COLLECT_WAIT_MS)
        : typeof args.timeoutMs === 'number'
          ? Math.min(Math.max(args.timeoutMs, 0), MAX_COLLECT_WAIT_MS)
          : 0
      const sections: string[] = []
      let reportedCount = 0
      for (const { receipt, target } of located) {
        const activity = requireRecordedActivity(activities, receipt.activityId)
        const sessionId = SessionId(target.sessionId)
        const header = ctx.agents.get(sessionId)?.session.header ?? (await ctx.sessionPersistence.stat(sessionId))?.header
        if (header?.id !== sessionId || header.origin === 'subagent' || header.cwd !== target.path) {
          throw new Error('The receipt target no longer matches its root Session.')
        }
        const observed = await ctx.sessionController.state({ sessionId }, exec.signal)
        const observationWarning = await recordObservation(ctx, activity.id, target, observed)
        const value = waitMs > 0
          ? await ctx.sessionController.wait({ sessionId, timeoutMs: waitMs, afterSeq: target.afterSeq, maxMessages: 1 }, exec.signal)
          : undefined
        // Waiting alone does not show that the report belongs to the admitted request. Recheck
        // scope, then inspect a bounded native event slice for that exact request and turn.
        validateReceiptTarget(ctx, activity, receipt.coordinatorWorkspaceId, agent.session.id, target)
        const handle = await ctx.sessionPersistence.open(sessionId, 'read', { signal: exec.signal })
        try {
          if (handle.header.id !== sessionId || handle.header.origin === 'subagent' || handle.header.cwd !== target.path) {
            throw new Error('The receipt target no longer matches its root Session.')
          }
          const { events } = await handle.read(target.afterSeq + 1, MAX_REPORT_EVENTS, { signal: exec.signal })
          const reportWindowLimited = events.length >= MAX_REPORT_EVENTS
          const report = objectiveReportDetail(events, target.requestId)
          const reconciled = report === undefined
            ? ctx.homeActivityResponsibilities.get(activity.id, target.responsibilityId as ActivityResponsibilityId)
              ?.facts.findLast(fact => fact.kind === 'reported' && String(fact.promptRequestId) === target.requestId)
            : undefined
          const baselineSummary = await summarizeTargetBaseline(ctx, ActivityId(receipt.activityId), target)
          const lines = [`## ${target.title} — Session ${sessionId} — responsibility ${target.responsibilityId}`, `Observed state at collection: ${describeState(observed)}.`]
          if (report === undefined && reconciled?.kind === 'reported') {
            reportedCount += 1
            readOnlyTargets.delete(target.sessionId)
            await releaseExpenditure(target.sessionId)
            lines.push(`Owner-reconciled continuation report: ${reconciled.summary}`)
            lines.push('Source: the owner reconciled this responsibility from a later completed continuation turn in this target Session, so the summary comes from that turn rather than the admitted prompt. Its source events remain in the Session log. This is still a target self-report, not independent verification.')
          } else if (report === undefined) {
            const after = await ctx.sessionController.state({ sessionId }, exec.signal)
            const settledIdle = !after.running && (after.queue?.length ?? 0) === 0 && after.pendingInput.length === 0
            if (settledIdle) {
              await releaseExpenditure(target.sessionId)
            }
            const latestStatus = ctx.homeActivityResponsibilities
              .listTargetStatusReports(ActivityId(receipt.activityId), target.responsibilityId as ActivityResponsibilityId)
              .findLast(item => String(item.promptRequestId) === target.requestId)
            const readyStatus = settledIdle && latestStatus?.status === 'ready' ? latestStatus : undefined
            if (readyStatus !== undefined) {
              lines.push(`Target-reported ready result (source event ${readyStatus.sourceEventSeq}; self-report): ${boundedReport(readyStatus.summary, MAX_RESULT_CHARS)}`)
              lines.push('This recovered status is not an attributable completed result, not a completion record, and not independent verification.')
            } else {
              const lastEventTime = events.at(-1)?.time ?? 0
              const stalled = !reportWindowLimited && after.running && (after.queue?.length ?? 0) === 0
                && after.pendingInput.length === 0 && lastEventTime > 0
                && Date.now() - lastEventTime > STALL_AFTER_MS
              lines.push(stalled
                ? `Target appears stalled: no session event for more than ${Math.round(STALL_AFTER_MS / 60_000)} minutes while running. Do not infer completion. Prepare a bounded replacement responsibility with a new approval, or ask the owner to cancel the target.`
                : after.running || (after.queue?.length ?? 0) > 0 || after.pendingInput.length > 0
                  ? 'Target is still running; no completed result yet. A progress notice will arrive when it settles; otherwise call collect again. Do not inspect or replace its work without evidence.'
                  : `No attributable completed result (${value?.reason ?? 'status-only'}); inspect the exact target before deciding whether more work is needed.`)
              if (latestStatus !== undefined) {
                lines.push(`Target-reported ${latestStatus.status} status (source event ${latestStatus.sourceEventSeq}; self-report): ${boundedReport(latestStatus.summary, MAX_RESULT_CHARS)}`)
                lines.push('This recovered status is not a completed turn, not a completion record, and not independent verification.')
              }
            }
            const turnsStarted = events.filter(event => event.type === 'turn/start').length
            const turnsEnded = events.filter(event => event.type === 'turn/end').length
            const lastEnd = events.findLast(event => event.type === 'turn/end')
            const lastEndReason = lastEnd?.type === 'turn/end' ? lastEnd.data.reason.kind : undefined
            const turnState = turnsStarted > turnsEnded
              ? 'the newest turn has no turn/end event, so it did not finish (interrupted or still running)'
              : lastEndReason !== undefined && lastEndReason !== 'completed'
                ? `the newest turn ended with reason "${lastEndReason}", so it did not complete`
                : 'every observed turn ended, so the missing report is not an interruption'
            lines.push(`Target turn state from ${turnsStarted} observed turn(s): ${turnState}.`)
            if (reportWindowLimited) {
              lines.push(`The bounded report window reached its ${MAX_REPORT_EVENTS.toLocaleString('en-US')}-event limit. This window may be incomplete and is not proof that no report exists; inspect the exact target or prepare a bounded follow-up responsibility.`)
            }
          } else {
            const reportWarning = await recordReport(ctx, activity.id, target, report)
            reportedCount += 1
            readOnlyTargets.delete(target.sessionId)
            await releaseExpenditure(target.sessionId)
            lines.push(formatReport(report))
            if (target.changeKind === 'implementation') {
              lines.push('Implementation is a target self-report, not independent verification. Inspect the exact working tree and the listed verification before declaring the objective accomplished.')
            }
            if (target.changeKind === 'read-only' && events.some(event => event.type === 'tool/call' && WRITE_TOOL_NAMES.has(event.data.name))) {
              lines.push('Authority warning: a strictly read-only target invoked a file-write tool. Inspect the target working tree and do not treat the objective as accomplished without resolving this.')
            }
            let observedTokens: number | undefined
            try {
              observedTokens = await readTargetTokens(target.sessionId, exec.signal)
            } catch (_error: unknown) {
              // Resource accounting is advisory; the report remains usable without it.
            }
            if (observedTokens !== undefined) {
              const consumed = observedTokens - (target.tokenBaseline ?? 0)
              lines.push(target.tokenBudget === undefined
                ? `Observed provider tokens: ${observedTokens.toLocaleString('en-US')} total in this Session.`
                : `Observed provider tokens: ${observedTokens.toLocaleString('en-US')} total, ${consumed.toLocaleString('en-US')} since admission against a ${target.tokenBudget.toLocaleString('en-US')} budget.`)
            }
            if (reportWarning !== undefined) lines.push(reportWarning)
          }
          lines.push(describeTargetBaseline(baselineSummary))
          if (observationWarning !== undefined) lines.push(observationWarning)
          sections.push(lines.join('\n'))
        } finally {
          await handle.close()
        }
      }
      return `Progress: ${reportedCount} of ${located.length} targets have an attributable report at collection.\n\n${sections.join('\n\n')}`
    },
  }), ({ agent }) => isCandidate(ctx, agent))

  const interrupt = registerAgentScopedTool(ctx, defineTool({
    name: INTERRUPT,
    description: 'Cancel the current turn of one running target named by a native objective receipt in this coordinating Session. Use it when a budget or stall notice shows that continuing is unlikely to produce useful progress. It records no completion or failure judgment; the turn ends aborted, and collection may report that aborted state without recording a completed responsibility report, so the coordinator must reconcile or replace it. It cannot cancel a Session no recent receipt names and cannot change the target\'s permissions.',
    parameters: {
      sessionId: { type: 'string', required: true, description: 'Exact target Session id named by a native objective receipt of this coordinator.' },
      reason: { type: 'string', required: true, description: 'One-line reason for the intervention, shown in the result.' },
    },
    output: OUTPUT,
    async execute(args, exec) {
      const agent = requireLiveRoot(ctx, exec.agent)
      exec.signal.throwIfAborted()
      const reason = singleLine(args.reason, 'Intervention reason', 500)
      const receipts = objectiveReceipts(agent.session.snapshotEvents(), agent.session.id)
      const candidates = receiptTargetsFor(receipts, args.sessionId)
      const located = candidates.find(candidate => !hasRecordedReport(ctx, candidate.receipt.activityId, candidate.target))
        ?? candidates[0]
      if (located === undefined) {
        throw new Error('Interrupt only a Session named by a recent native objective receipt in this coordinator.')
      }
      const activity = ctx.homeActivities.get(ActivityId(located.receipt.activityId))
      if (activity === undefined) throw new Error('The receipt Activity is no longer available.')
      validateReceiptTarget(ctx, activity, located.receipt.coordinatorWorkspaceId, agent.session.id, located.target)
      const sessionId = SessionId(located.target.sessionId)
      const header = ctx.agents.get(sessionId)?.session.header ?? (await ctx.sessionPersistence.stat(sessionId))?.header
      if (header?.id !== sessionId || header.origin === 'subagent' || header.cwd !== located.target.path) {
        throw new Error('The receipt target no longer matches its root Session.')
      }
      const state = await ctx.sessionController.state({ sessionId }, exec.signal)
      if (!state.running) {
        return `Intervention not requested for ${located.target.title} (${sessionId}): the target is not running. Reason supplied: ${reason}`
      }
      const handle = await ctx.sessionPersistence.open(sessionId, 'read', { signal: exec.signal })
      try {
        const { events } = await handle.read(located.target.afterSeq + 1, 4_096, { signal: exec.signal })
        const turnStart = events.findLast(event => event.type === 'turn/start')
        const admitted = turnStart !== undefined && events.some(event =>
          event.type === 'user/message'
          && event.seq > turnStart.seq
          && event.data.source.kind === 'user'
          && 'rpcId' in event.data.source
          && String(event.data.source.rpcId) === located.target.requestId)
        if (!admitted) {
          return `Intervention not requested for ${located.target.title} (${sessionId}): the running turn does not contain this responsibility's admitted prompt. Reason supplied: ${reason}`
        }
      } finally {
        await handle.close()
      }
      ctx.sessionController.cancel({ sessionId })
      await releaseExpenditure(String(sessionId))
      return `Intervention requested for ${located.target.title} (${sessionId}) under ${activity.name}: ${reason}. Cancellation was admitted; the turn ends aborted. Collection may report the aborted state without recording a completed responsibility report, so reconcile or replace the responsibility. This is not a completion or failure judgment.`
    },
  }), ({ agent }) => isCandidate(ctx, agent))

  const verify = registerAgentScopedTool(ctx, defineTool({
    name: RECORD_VERIFICATION,
    description: 'Record independent verification evidence for one target report already collected from a native objective receipt in this coordinating Session. Use it after inspecting the exact target working tree, diff, and checks; it records what was detected and whether the responsibility appears accomplished. The evidence is attributed to this coordinator Session and remains separate from the target self-report. It does not accept or decline the result on the owner\'s behalf and does not dispatch work.',
    parameters: {
      sessionId: { type: 'string', required: true, description: 'Exact target Session id named by a native objective receipt of this coordinator.' },
      responsibilityId: { type: 'string', description: 'Exact responsibility id from collection; required when this Session has multiple reported responsibilities.' },
      result: { type: 'string', required: true, description: 'One of passed, failed, inconclusive, or unavailable.' },
      source: { type: 'string', required: true, description: 'Short description of the verification source, such as git diff and focused pytest.' },
      summary: { type: 'string', required: true, description: 'Bounded description of what was detected, including any scope conflict.' },
      changedPaths: { type: 'array', description: 'Optional coordinator-observed paths for read-only verification. Write-authorized work uses host-captured evidence, not this list.' },
      reference: { type: 'string', description: 'Optional file, command, or session-log reference.' },
    },
    output: OUTPUT,
    async execute(args, exec) {
      const agent = requireLiveRoot(ctx, exec.agent)
      exec.signal.throwIfAborted()
      const result = args.result
      if (result !== 'passed' && result !== 'failed' && result !== 'inconclusive' && result !== 'unavailable') {
        throw new Error('Verification result must be passed, failed, inconclusive, or unavailable.')
      }
      const source = singleLine(args.source, 'Verification source', 240)
      const summary = singleLine(args.summary, 'Verification summary', 2_000)
      const reference = args.reference === undefined ? undefined : singleLine(args.reference, 'Verification reference', 2_048)
      const receipts = objectiveReceipts(agent.session.snapshotEvents(), agent.session.id)
      const candidates = receiptTargetsFor(receipts, args.sessionId)
        .filter(candidate => hasRecordedReport(ctx, candidate.receipt.activityId, candidate.target))
      if (args.responsibilityId === undefined && candidates.length > 1) {
        throw new Error('Multiple reported responsibilities use this Session; supply the exact responsibilityId.')
      }
      const located = candidates.find(candidate => args.responsibilityId === undefined
        || candidate.target.responsibilityId === args.responsibilityId)
      if (located === undefined) {
        throw new Error('Record verification only for a target report collected from a recent native objective receipt.')
      }
      const activity = ctx.homeActivities.get(ActivityId(located.receipt.activityId))
      if (activity === undefined) throw new Error('The receipt Activity is no longer available.')
      validateReceiptTarget(ctx, activity, located.receipt.coordinatorWorkspaceId, agent.session.id, located.target)
      let detectedPaths = located.target.changeKind === 'read-only' ? allowedPathList(args.changedPaths, 'Verification changedPaths', false) : []
      let effectiveResult: VerificationResult = result
      let evidenceDiagnostic = ''
      let baselinePreExisting = 0
      if (located.target.changeKind !== 'read-only') {
        try {
          const baseline = ctx.homeActivityResponsibilities.getObjectiveBaseline(
            activity.id, located.target.responsibilityId as ActivityResponsibilityId,
          )
          if (baseline === undefined || baseline.root !== located.target.path) {
            throw new Error('Complete dispatch-time baseline unavailable; legacy or interrupted work cannot establish a successful comparison.')
          }
          baselinePreExisting = baseline.entries.length
          const current = await captureRepositoryEvidence(located.target.path)
          if (baseline.head !== current.head) {
            effectiveResult = 'failed'
            evidenceDiagnostic = 'Repository HEAD changed after dispatch; no commit or checkout change was authorized.'
            detectedPaths = []
          } else {
            detectedPaths = compareRepositoryEvidence(baseline, current)
          }
        } catch (error: unknown) {
          if (effectiveResult !== 'failed') effectiveResult = 'unavailable'
          evidenceDiagnostic = `Repository evidence unavailable: ${error instanceof Error ? error.message : 'unknown failure'}`
          detectedPaths = []
        }
      }
      const classified = classifyDetectedPaths(located.target, detectedPaths)
      const outside = classified.outside
      const protectedChanges = classified.protectedChanged
      if (outside.length > 0 || protectedChanges.length > 0) {
        effectiveResult = 'failed'
        evidenceDiagnostic = `Scope violation: outside the authorized paths ${JSON.stringify(outside)}; protected paths ${JSON.stringify(protectedChanges)}.`
      } else if (located.target.changeKind === 'implementation' && effectiveResult === 'passed' && detectedPaths.length === 0) {
        effectiveResult = 'inconclusive'
        evidenceDiagnostic = 'No changes since dispatch; a no-op does not establish implementation accomplishment.'
      }
      const durableSummary = evidenceDiagnostic.length === 0 ? summary
        : `${evidenceDiagnostic.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ')} | ${summary}`.slice(0, 2_000)
      const history = ctx.homeActivityResponsibilities.get(
        activity.id,
        located.target.responsibilityId as ActivityResponsibilityId,
      )
      const report = history?.facts.findLast(fact =>
        fact.kind === 'reported' && String(fact.promptRequestId) === located.target.requestId)
      if (report === undefined || report.kind !== 'reported') {
        throw new Error('Record verification only after the target report for this exact request exists.')
      }
      const verification = await ctx.homeActivityResponsibilities.recordVerification({
        activityId: activity.id,
        responsibilityId: located.target.responsibilityId as ActivityResponsibilityId,
        requestId: activityResponsibilityRequestId(randomUUID()),
        reportFactId: report.id,
        actor: { kind: 'dsh-session', sessionId: agent.session.id },
        evidence: {
          source,
          result: effectiveResult,
          summary: durableSummary,
          observedAt: new Date().toISOString(),
          ...(reference === undefined ? {} : { reference }),
        },
      })
      return `Verification recorded for ${located.target.title} (${located.target.sessionId}), responsibility ${located.target.responsibilityId}: ${verification.evidence.result}. ${durableSummary} ${detectedPaths.length} path(s) differ from the dispatch baseline; ${outside.length} outside authorized paths; ${protectedChanges.length} protected; ${baselinePreExisting} path(s) were already dirty at dispatch; any content change to them is included in the detected paths above. The comparison covers visible, non-ignored worktree paths only: Git metadata (such as .git/config and hooks) and ignored files are not fingerprinted. This is coordinator-recorded evidence, separate from the target self-report; it does not record owner acceptance.`
    },
  }), ({ agent }) => isCandidate(ctx, agent))

  return () => {
    supervisor.dispose()
    stopTargetNotifications()
    stopReadOnlyGuard()
    stopExpenditureGuard()
    stopExpenditureService()
    expenditureEnvelopes.clear()
    pursue()
    collect()
    interrupt()
    verify()
  }
}

/** One target Session's runtime handoff state, used only to make the approval review legible. */
interface SessionHandoff {
  readonly running: boolean
  readonly busy: boolean
  readonly blank: boolean
  readonly title?: string
  readonly goal?: string
  readonly updatedAt?: number
}

interface GoalReader {
  get(agent: Agent): { readonly objective?: string } | undefined
}

interface SandboxPolicyReader {
  resolve(request: { readonly session?: Agent['session'] }): { readonly mode: string }
}

/** Refuse read-only dispatch unless the effective sandbox actually confines it. */
async function assertReadOnlyAuthority(ctx: Context, targets: readonly PlannedTarget[]): Promise<void> {
  const policy = ctx.get('sandboxPolicy') as SandboxPolicyReader | undefined
  for (const target of targets) {
    if (target.changeKind !== 'read-only') continue
    if (target.sessionId === null) {
      if (target.freshSession && ctx.get('permissionPresets') !== undefined) continue
      if (policy?.resolve({}).mode !== 'read-only') {
        throw new Error(`Read-only responsibility in "${target.title}" cannot be dispatched: a new Session would use the deployment sandbox mode "${policy?.resolve({}).mode ?? 'unknown'}", not read-only.`)
      }
      continue
    }
    const live = ctx.agents.get(SessionId(target.sessionId))
    const stored = live === undefined ? await storedSandboxMode(ctx, SessionId(target.sessionId)) : undefined
    if (stored?.kind === 'unreadable') {
      throw new Error(`Read-only responsibility in "${target.title}" cannot be dispatched: target Session ${target.sessionId} state is unreadable, so its sandbox mode cannot be established.`)
    }
    const mode = live === undefined
      ? (stored?.kind === 'mode' ? stored.mode : policy?.resolve({}).mode)
      : policy?.resolve({ session: live.session }).mode
    if (mode !== 'read-only') {
      throw new Error(`Read-only responsibility in "${target.title}" cannot be dispatched: target Session ${target.sessionId} resolves to sandbox mode "${mode ?? 'unknown'}". Select a read-only Session or reclassify the responsibility.`)
    }
  }
}

async function storedSandboxMode(ctx: Context, sessionId: SessionId): Promise<
  | { kind: 'mode'; mode: string }
  | { kind: 'absent' }
  | { kind: 'unreadable' }
> {
  const handle = await ctx.sessionPersistence.open(sessionId, 'read').catch(() => undefined)
  if (handle === undefined) return { kind: 'unreadable' }
  try {
    let offset = 0
    let mode: string | undefined
    for (;;) {
      const { events } = await handle.read(offset, 5_000)
      if (events.length === 0) return mode === undefined ? { kind: 'absent' } : { kind: 'mode', mode }
      for (const event of events) {
        const candidate = event as { type: string; data?: { mode?: string } }
        if (candidate.type === 'sandbox/mode' && typeof candidate.data?.mode === 'string') mode = candidate.data.mode
      }
      offset = (events[events.length - 1]?.seq ?? offset) + 1
    }
  } catch {
    return { kind: 'unreadable' }
  } finally {
    await handle.close()
  }
}

/** Resolve every draft path to exactly one reused root Session or one planned creation. */
async function attachAll(ctx: Context, drafts: readonly ResponsibilityDraft[], coordinatorId: SessionId): Promise<PlannedTarget[]> {
  const resolved = await resolveTargets(ctx, drafts.map(draft => draft.path), coordinatorId)
  return Promise.all(resolved.map(async (target, index) => {
    const draft = drafts[index]
    if (draft === undefined) throw new Error('Every resolved target requires one responsibility.')
    const { requestedSessionId, ...responsibility } = draft
    if (responsibility.freshSession) {
      const selectedHeader = target.sessionId === null
        ? undefined
        : ctx.agents.get(SessionId(target.sessionId))?.session.header
          ?? (await ctx.sessionPersistence.stat(SessionId(target.sessionId)))?.header
      return {
        ...target,
        ...responsibility,
        sessionId: null,
        selection: 'created' as const,
        alternatives: [],
        ...(selectedHeader?.agentPreset === undefined ? {} : { agentPreset: selectedHeader.agentPreset }),
      }
    }
    if (requestedSessionId === undefined) return { ...target, ...responsibility }
    const sessionId = SessionId(requestedSessionId)
    if (sessionId === coordinatorId) throw new Error(`The target Session in "${target.title}" cannot be the coordinating Session.`)
    const header = ctx.agents.get(sessionId)?.session.header ?? (await ctx.sessionPersistence.stat(sessionId))?.header
    if (header?.id !== sessionId || header.origin === 'subagent' || header.cwd !== target.path) {
      throw new Error(`The requested Session in "${target.title}" is not a root Session at that Workspace path.`)
    }
    if (ctx.workspaceRegistry.get(WorkspaceId(target.workspaceId))?.sessionIds.includes(sessionId) !== true) {
      throw new Error(`The requested Session in "${target.title}" is not a member of that Workspace.`)
    }
    if (ctx.workspaceRegistry.archivedSessionIds.includes(sessionId)) {
      throw new Error(`The requested Session in "${target.title}" is archived and cannot receive a new objective.`)
    }
    return {
      ...target,
      ...responsibility,
      sessionId: requestedSessionId,
      selection: 'explicit' as const,
      alternatives: [...new Set([
        ...(target.sessionId === null ? [] : [target.sessionId]),
        ...target.alternatives,
      ])].filter(id => id !== requestedSessionId).slice(0, 2),
    }
  }))
}

/** Read only the target Sessions' runtime handoff state and list projection for the approval review. */
async function sessionHandoffs(
  ctx: Context,
  targets: readonly PlannedTarget[],
  signal?: AbortSignal,
): Promise<ReadonlyMap<string, SessionHandoff>> {
  const handoffs = new Map<string, SessionHandoff>()
  const summaries = await ctx.sessionController.list({}, signal ?? new AbortController().signal).catch((_error: unknown) => undefined)
  for (const target of targets) {
    if (target.sessionId === null) continue
    const sessionId = SessionId(target.sessionId)
    const summary = summaries?.items.find(item => String(item.sessionId) === target.sessionId)
    const state = await ctx.sessionController.state(
      { sessionId }, signal ?? new AbortController().signal,
    ).catch((_error: unknown) => undefined)
    const live = ctx.agents.get(sessionId)
    const title = summary?.projections?.values.title
    const goal = live === undefined ? undefined : (ctx.get('goals') as GoalReader | undefined)?.get(live)?.objective
    const running = state?.running ?? summary?.running ?? live?.status === 'running'
    const busy = running
      || (state?.queue?.length ?? 0) > 0
      || (state?.pendingInput.length ?? 0) > 0
    handoffs.set(target.sessionId, {
      running,
      busy,
      blank: summary?.blank ?? await sessionIsBlank(ctx, sessionId),
      ...(typeof title === 'string' && title.trim() ? { title: title.trim() } : {}),
      ...(typeof goal === 'string' && goal.trim() ? { goal: goal.trim() } : {}),
      ...(summary === undefined ? {} : { updatedAt: summary.updatedAt }),
    })
  }
  return handoffs
}

/** Create one ordinary root Session only for each target the owner approved without an existing one. */
async function materializeTargets(
  ctx: Context,
  planned: readonly PlannedTarget[],
  coordinatorId: SessionId,
): Promise<Target[]> {
  const targets: Target[] = []
  for (const target of planned) {
    if (target.sessionId !== null) {
      targets.push({ ...target, sessionId: target.sessionId })
      continue
    }
    const created = await ctx.sessionController.create({
      workspaceId: WorkspaceId(target.workspaceId),
      ...(target.agentPreset === undefined ? {} : { agentPreset: target.agentPreset }),
    })
    if (created.sessionId === coordinatorId) {
      throw new Error(`The new root Session in "${target.title}" resolved to the coordinating Session.`)
    }
    const header = ctx.agents.get(created.sessionId)?.session.header ?? (await ctx.sessionPersistence.stat(created.sessionId))?.header
    if (header?.id !== created.sessionId || header.origin === 'subagent' || header.cwd !== target.path) {
      throw new Error(`The new root Session in "${target.title}" does not match its Workspace root.`)
    }
    if (target.changeKind === 'read-only') {
      const presets = ctx.get('permissionPresets') as PermissionPresetReader | undefined
      const createdSession = ctx.sessions.get(created.sessionId)
      if (presets === undefined || createdSession === undefined) {
        throw new Error(`The new root Session in "${target.title}" cannot be constrained to read-only authority.`)
      }
      presets.set(createdSession, 'read-only')
      const policy = ctx.get('sandboxPolicy') as SandboxPolicyReader | undefined
      if (policy?.resolve({ session: createdSession }).mode !== 'read-only') {
        throw new Error(`The new root Session in "${target.title}" did not resolve to the read-only sandbox after applying its preset.`)
      }
    }
    targets.push({ ...target, sessionId: String(created.sessionId) })
  }
  return targets
}

/** One bounded responsibility per project, validated before any target is resolved or shown.
 * @param value - model-supplied per-project responsibility entries.
 * @param changeKind - authority shared by every target in this objective.
 * @returns The drafts in the order supplied.
 * @throws {Error} when an entry is missing, exceeds a review bound, or is not single-line.
 */
function responsibilityDrafts(value: readonly unknown[], changeKind: ChangeKind): ResponsibilityDraft[] {
  if (value.length === 0) throw new Error('Name at least one project with one bounded responsibility.')
  if (value.length > MAX_TARGETS) throw new Error(`Name at most ${MAX_TARGETS} projects.`)
  return value.map((entry, index) => {
    if (typeof entry !== 'object' || entry === null) throw new Error(`Target ${index + 1} must be an object.`)
    const record = entry as Record<string, unknown>
    const allowedPaths = allowedPathList(record.allowedPaths, `Target ${index + 1} allowedPaths`, changeKind === 'implementation')
    const draft: ResponsibilityDraft = {
      path: singleLine(record.path, `Target ${index + 1} path`, 1_024),
      task: singleLine(record.task, `Target ${index + 1} task`, REVIEW_LIMITS.task),
      expectedOutcome: singleLine(record.expectedOutcome, `Target ${index + 1} expectedOutcome`, REVIEW_LIMITS.expectedOutcome),
      inScope: scopeList(record.inScope, `Target ${index + 1} inScope`, true),
      outOfScope: scopeList(record.outOfScope, `Target ${index + 1} outOfScope`, false),
      prerequisites: scopeList(record.prerequisites, `Target ${index + 1} prerequisites`, false),
      conflictingWork: scopeList(record.conflictingWork, `Target ${index + 1} conflictingWork`, false),
      changeKind,
      allowedPaths,
      protectedPaths: allowedPathList(record.protectedPaths, `Target ${index + 1} protectedPaths`, false),
      verification: scopeList(record.verification, `Target ${index + 1} verification`, false),
      tokenBudget: tokenBudgetValue(record.tokenBudget, index + 1),
      hardTokenEnvelope: hardTokenEnvelopeValue(record.hardTokenEnvelope, index + 1),
      requestedSessionId: record.sessionId === undefined || record.sessionId === null
        ? undefined
        : singleLine(record.sessionId, `Target ${index + 1} sessionId`, 256),
      freshSession: record.freshSession === true,
      handoff: record.handoff === undefined || record.handoff === null
        ? undefined
        : singleLine(record.handoff, `Target ${index + 1} handoff`, 4_000),
    }
    const authorization = durableAuthorization(draft)
    if (draft.freshSession && draft.requestedSessionId !== undefined) {
      throw new Error(`Target ${index + 1} cannot request a fresh Session and an exact sessionId together.`)
    }
    if (draft.handoff !== undefined && !draft.freshSession) {
      throw new Error(`Target ${index + 1} handoff requires freshSession: true.`)
    }
    if (authorization.inScope.length > 32 || authorization.outOfScope.length > 32) {
      throw new Error(`Target ${index + 1} exceeds the durable authorization scope limit of 32 statements; narrow or split it before approval.`)
    }
    return draft
  })
}

/** Resolve the shared authority from the model's optional choice; read-only is the safe default. */
function objectiveChangeKind(value: unknown): ChangeKind {
  if (value === undefined || value === null) return 'read-only'
  if (value === 'read-only' || value === 'analysis' || value === 'implementation') return value
  throw new Error('changeKind must be read-only, analysis, or implementation.')
}

/** Validate an optional responsibility token budget. */
function tokenBudgetValue(value: unknown, index: number): number | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0 || value > 2_000_000) {
    throw new Error(`Target ${index} tokenBudget must be a positive integer no greater than 2,000,000.`)
  }
  return value
}

/** Validate an optional separately authorized estimated-hard envelope. */
function hardTokenEnvelopeValue(value: unknown, index: number): number | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0 || value > 2_000_000) {
    throw new Error(`Target ${index} hardTokenEnvelope must be a positive integer no greater than 2,000,000.`)
  }
  return value
}

/** Validate repository-relative implementation paths; absolute paths and traversal are refused. */
function allowedPathList(value: unknown, field: string, required: boolean): string[] {
  if (value === undefined || value === null) {
    if (required) throw new Error(`${field} must name at least one repository-relative path.`)
    return []
  }
  if (!Array.isArray(value)) throw new Error(`${field} must be an array of repository-relative paths.`)
  const items = value.map((item, index) => singleLine(item, `${field}[${index + 1}]`, 512))
  if (items.length === 0 && required) throw new Error(`${field} must name at least one repository-relative path.`)
  if (items.length > 16) throw new Error(`${field} must not exceed 16 paths.`)
  for (const item of items) {
    if (item.startsWith('/') || /^[A-Za-z]:/u.test(item) || item.split(/[\\/]/u).includes('..')) {
      throw new Error(`${field} must contain repository-relative paths without parent traversal; "${item}" is not one.`)
    }
    if (item === '.' || item === './') throw new Error(`${field} must name a narrower path than the repository root.`)
  }
  return items
}

/** Match one changed repository-relative path against an authorized path or simple glob. */
function matchesAllowedPath(allowed: string, changed: string): boolean {
  const pattern = allowed.replace(/\\/gu, '/').replace(/^\.\//u, '')
  const path = changed.replace(/\\/gu, '/').replace(/^\.\//u, '')
  if (pattern === '**') return true
  if (pattern.endsWith('/**')) {
    const prefix = pattern.slice(0, -3)
    return path === prefix || path.startsWith(`${prefix}/`)
  }
  if (pattern.endsWith('/')) {
    const prefix = pattern.replace(/\/+$/u, '')
    return prefix.length > 0 && (path === prefix || path.startsWith(`${prefix}/`))
  }
  if (!pattern.includes('*')) return path === pattern
  const expression = pattern
    .split('')
    .map(character => character === '*' ? '[^/]*' : /[\\^$.*+?()[\]{}|]/u.test(character) ? `\\${character}` : character)
    .join('')
  return new RegExp(`^${expression}$`, 'u').test(path)
}

function singleLine(value: unknown, field: string, maximum: number): string {
  if (typeof value !== 'string') throw new Error(`${field} must be a string.`)
  const trimmed = value.trim()
  if (trimmed === '') throw new Error(`${field} must not be empty.`)
  if (/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(trimmed)) throw new Error(`${field} must be one line without control or formatting characters; the review shows it verbatim.`)
  if (trimmed.length > maximum) throw new Error(`${field} must not exceed ${maximum} characters; the review shows it verbatim.`)
  return trimmed
}

function scopeList(value: unknown, field: string, required: boolean): string[] {
  if (value === undefined || value === null) {
    if (required) throw new Error(`${field} must name at least one statement.`)
    return []
  }
  if (!Array.isArray(value)) throw new Error(`${field} must be an array of single-line statements.`)
  const items = value.map((item, index) => singleLine(item, `${field}[${index + 1}]`, REVIEW_LIMITS.scopeStatement))
  if (items.length === 0 && required) throw new Error(`${field} must name at least one statement.`)
  if (items.length > REVIEW_LIMITS.scopeItems) throw new Error(`${field} must not exceed ${REVIEW_LIMITS.scopeItems} statements.`)
  return items
}

/** What one target delivery established, after its durable facts were written. */
type Delivery =
  | {
    readonly kind: 'accepted'
    readonly responsibilityId: ActivityResponsibilityId
    readonly requestId: string
  }
  | { readonly kind: 'not-admitted'; readonly responsibilityId: ActivityResponsibilityId }
  | { readonly kind: 'uncertain'; readonly responsibilityId: ActivityResponsibilityId }
  | { readonly kind: 'admission-unavailable'; readonly reason: string }

/**
 * Record the durable proposal and owner authorization, then attempt exactly one prompt.
 * The attempt is settled for every reachable outcome, so an unsettled attempt means the
 * process stopped between the two writes.
 */
async function deliver(
  ctx: Context,
  activity: Activity,
  agent: Agent,
  target: Target,
  baseline: RepositoryEvidence | undefined,
  signal: AbortSignal,
  mandateId?: string,
): Promise<Delivery> {
  let responsibilityId: ActivityResponsibilityId
  let requestId: string
  try {
    const recorded = await recordResponsibility(ctx, activity, agent, target, baseline, mandateId)
    responsibilityId = recorded.responsibilityId
    requestId = recorded.requestId
  } catch (error: unknown) {
    return {
      kind: 'admission-unavailable',
      reason: `the durable responsibility or baseline could not be established; no prompt was delivered, but earlier facts may remain (${error instanceof Error ? error.message : 'unknown error'})`,
    }
  }
  let admitted: boolean
  try {
    const result = await ctx.sessionController.prompt({
      requestId: requestId as SessionRequestId,
      sessionId: SessionId(target.sessionId),
      mode: 'queue',
      content: [promptPart(renderTask(activity, target, responsibilityId, mandateId))],
    }, signal)
    admitted = result.accepted === true
  } catch (_error: unknown) {
    await settleQuietly(ctx, activity.id, responsibilityId, requestId, 'uncertain')
    return { kind: 'uncertain', responsibilityId }
  }
  if (!admitted) {
    await settleQuietly(ctx, activity.id, responsibilityId, requestId, 'not-admitted', 'Prompt admission was not established.')
    return { kind: 'not-admitted', responsibilityId }
  }
  await settleQuietly(ctx, activity.id, responsibilityId, requestId, 'accepted')
  return { kind: 'accepted', responsibilityId, requestId }
}

/** Make the authorized scope and its enforcement boundary explicit in the durable proposal. */
function durableAuthorization(target: ResponsibilityDraft, mandateId?: string): { inScope: string[]; outOfScope: string[] } {
  const inScope = [...target.inScope]
  const outOfScope = [...target.outOfScope]
  if (mandateId !== undefined) {
    inScope.push(`Authority: owner-issued standing mandate ${mandateId}; this responsibility is confirmed within its bounded scope`)
  }
  if (target.changeKind === 'implementation') {
    inScope.push('Authority: implementation; only the listed paths may change')
    for (const path of target.allowedPaths) inScope.push(`Authorized implementation path: ${path}`)
    for (const path of target.protectedPaths) inScope.push(`Protected path (must not change): ${path}`)
    inScope.push('Enforcement boundary: instruction within the target Session; path-level filesystem enforcement is not added')
    outOfScope.push('No commit, push, merge, deploy, publish, or permission change')
  } else if (target.changeKind === 'analysis') {
    inScope.push('Authority: analysis artifacts only')
    for (const path of target.allowedPaths) inScope.push(`Authorized analysis path: ${path}`)
    inScope.push('Enforcement boundary: instruction within the target Session; product code remains out of scope')
  }
  return { inScope, outOfScope }
}

/** Write the durable proposal and its owner authorization before any prompt is delivered. */
async function recordResponsibility(
  ctx: Context,
  activity: Activity,
  agent: Agent,
  target: Target,
  baseline: RepositoryEvidence | undefined,
  mandateId?: string,
): Promise<{ responsibilityId: ActivityResponsibilityId; requestId: string }> {
  const authorization = durableAuthorization(target, mandateId)
  const proposal = await ctx.homeActivityResponsibilities.createProposal({
    activityId: activity.id,
    requestId: activityResponsibilityRequestId(randomUUID()),
    coordinatingSessionId: agent.session.id,
    target: { workspaceId: WorkspaceId(target.workspaceId), sessionId: SessionId(target.sessionId) },
    task: target.task,
    inScope: authorization.inScope,
    outOfScope: authorization.outOfScope,
    expectedOutcome: target.expectedOutcome,
    prerequisites: target.prerequisites,
    conflictingWork: target.conflictingWork,
  })
  await ctx.homeActivityResponsibilities.confirm({
    activityId: activity.id,
    responsibilityId: proposal.responsibilityId,
    requestId: activityResponsibilityRequestId(randomUUID()),
    proposalFactId: proposal.id,
    proposal: proposal.proposal,
    // The one-shot approval, the owner-issued standing mandate, or the owner-selected
    // trusted deployment mode is the owner's authorization for this proposal. None is a
    // Client-read principal; the proposal records the mandate identity in its scope.
    principal: { kind: 'owner' },
  })
  if (baseline !== undefined) {
    await ctx.homeActivityResponsibilities.saveObjectiveBaseline(activity.id, proposal.responsibilityId, target.path, baseline)
  }
  const requestId = randomUUID()
  await ctx.homeActivityResponsibilities.beginDispatch({
    activityId: activity.id,
    responsibilityId: proposal.responsibilityId,
    promptRequestId: activityResponsibilityRequestId(requestId),
  })
  return { responsibilityId: proposal.responsibilityId, requestId }
}

async function settleQuietly(
  ctx: Context,
  activityId: ActivityId,
  responsibilityId: ActivityResponsibilityId,
  requestId: string,
  outcome: 'accepted' | 'not-admitted' | 'uncertain',
  diagnostic?: string,
): Promise<void> {
  try {
    await ctx.homeActivityResponsibilities.settleDispatch({
      activityId,
      responsibilityId,
      promptRequestId: activityResponsibilityRequestId(requestId),
      outcome,
      ...(diagnostic === undefined ? {} : { diagnostic }),
    })
  } catch (_error: unknown) {
    // The attempt stays unsettled, which is exactly what an incomplete durable record means.
  }
}

/** Record the passive target state; an unavailable durable write is reported, not hidden.
 * @returns a warning when the observation could not be recorded.
 */
async function recordObservation(
  ctx: Context,
  activityId: ActivityId,
  target: AcceptedTarget,
  state: SessionState,
): Promise<string | undefined> {
  try {
    await ctx.homeActivityResponsibilities.recordObservation({
      activityId,
      responsibilityId: target.responsibilityId as ActivityResponsibilityId,
      requestId: activityResponsibilityRequestId(randomUUID()),
      observedAt: new Date().toISOString(),
      observation: {
        status: 'available',
        cursor: state.cursor,
        agentAvailable: state.active,
        active: state.active,
        running: state.running,
        queueAvailable: state.queue !== null,
        pendingInput: state.pendingInput,
      },
    })
    return undefined
  } catch (_error: unknown) {
    return 'The target observation could not be recorded as a durable responsibility fact; this report is delivered from the Session log only.'
  }
}

/** Record one attributed report unless the same admitted turn was already recorded.
 * @returns a warning when the report could not be recorded.
 */
async function recordReport(
  ctx: Context,
  activityId: ActivityId,
  target: AcceptedTarget,
  report: ObjectiveReportDetail,
): Promise<string | undefined> {
  const responsibilityId = target.responsibilityId as ActivityResponsibilityId
  try {
    const history = ctx.homeActivityResponsibilities.get(activityId, responsibilityId)
    if (history?.facts.some(fact => fact.kind === 'reported' && String(fact.promptRequestId) === target.requestId)) return undefined
    await ctx.homeActivityResponsibilities.recordReport({
      activityId,
      responsibilityId,
      requestId: activityResponsibilityRequestId(randomUUID()),
      promptRequestId: activityResponsibilityRequestId(target.requestId),
      sourceEventSeqs: report.sourceEventSeqs,
      summary: report.ledgerSummary,
      reportedAt: new Date().toISOString(),
    })
    return undefined
  } catch (_error: unknown) {
    return 'This report could not be recorded as a durable responsibility fact; it is delivered from the Session log only.'
  }
}

/** Bounded path-level comparison between the dispatch baseline and the current tree. */
export interface TargetBaselineSummary {
  /** Read-only work has no host baseline; available and unavailable are write-authorized outcomes. */
  readonly kind: 'read-only' | 'available' | 'unavailable'
  /** Paths already dirty at dispatch; owner work that is never attributed to the responsibility. */
  readonly preExistingCount: number
  /** Bounded example of the dispatch-time dirty paths. */
  readonly preExisting: readonly string[]
  /** Paths dirty now but clean at dispatch. */
  readonly added: readonly string[]
  /** Paths dirty at dispatch and clean now. */
  readonly restored: readonly string[]
  /** Paths dirty in both sets; content changes require the fingerprint comparison. */
  readonly both: readonly string[]
  /** Added paths outside the authorized list. */
  readonly outside: readonly string[]
  /** Added paths intersecting the protected list. */
  readonly protectedChanged: readonly string[]
  /** Whether HEAD moved since dispatch, which prevents attribution. */
  readonly headMoved: boolean
  /** Why the comparison is unavailable. */
  readonly reason?: string
}

/** Classify a dirty path set against the dispatch-time path set.
 * @param before - Sorted dirty paths captured before dispatch.
 * @param after - Sorted dirty paths captured now.
 * @returns Paths added, restored, and still dirty in both sets.
 */
export function classifyPathDelta(
  before: readonly string[],
  after: readonly string[],
): { added: string[]; restored: string[]; both: string[] } {
  const previous = new Set(before)
  const current = new Set(after)
  return {
    added: after.filter(path => !previous.has(path)),
    restored: before.filter(path => !current.has(path)),
    both: after.filter(path => previous.has(path)),
  }
}

/** Classify detected changes against the authorized and protected paths.
 * @param target - Authorized scope of the accepted responsibility.
 * @param detected - Paths detected by the host comparison.
 * @returns Detected paths with the unauthorized and protected subsets.
 */
export function classifyDetectedPaths(
  target: { readonly allowedPaths: readonly string[]; readonly protectedPaths: readonly string[] },
  detected: readonly string[],
): { changed: string[]; outside: string[]; protectedChanged: string[] } {
  return {
    changed: [...detected],
    outside: detected.filter(path => !target.allowedPaths.some(allowed => matchesAllowedPath(allowed, path))),
    protectedChanged: detected.filter(path => target.protectedPaths.some(protectedPath => matchesAllowedPath(protectedPath, path))),
  }
}

async function summarizeTargetBaseline(
  ctx: Context,
  activityId: ActivityId,
  target: AcceptedTarget,
): Promise<TargetBaselineSummary> {
  const empty = {
    preExistingCount: 0, preExisting: [], added: [], restored: [], both: [],
    outside: [], protectedChanged: [], headMoved: false,
  }
  if (target.changeKind === 'read-only') return { kind: 'read-only', ...empty }
  try {
    const baseline = ctx.homeActivityResponsibilities.getObjectiveBaseline(
      activityId, target.responsibilityId as ActivityResponsibilityId,
    )
    if (baseline === undefined || baseline.root !== target.path) {
      throw new Error('no complete dispatch-time baseline is stored for this responsibility')
    }
    const current = await captureDirtyPathSet(target.path)
    const delta = classifyPathDelta(baseline.entries.map(entry => entry.path), current.paths)
    const headMoved = baseline.head !== current.head
    const classified = headMoved ? { outside: [], protectedChanged: [] } : classifyDetectedPaths(target, delta.added)
    return {
      kind: 'available',
      preExistingCount: baseline.entries.length,
      preExisting: baseline.entries.slice(0, MAX_BASELINE_EXAMPLES).map(entry => entry.path),
      ...delta,
      outside: classified.outside,
      protectedChanged: classified.protectedChanged,
      headMoved,
    }
  } catch (error: unknown) {
    return {
      kind: 'unavailable',
      ...empty,
      reason: error instanceof Error ? error.message : 'unknown failure',
    }
  }
}

/** Render the bounded path-level comparison for one collected target.
 * @param summary - Host comparison for this target.
 * @returns One model-facing line that never includes stored hashes.
 */
export function describeTargetBaseline(summary: TargetBaselineSummary): string {
  if (summary.kind === 'read-only') {
    return 'Host baseline comparison: not captured for read-only work; the target report and your own inspection remain the evidence.'
  }
  if (summary.kind === 'unavailable') {
    const reason = (summary.reason ?? 'unknown failure').replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ').slice(0, MAX_BASELINE_REASON_CHARS)
    return `Host baseline comparison unavailable: ${reason}. Do not treat missing evidence as no change.`
  }
  const examples = summary.preExisting.length === 0 ? ''
    : ` (${summary.preExisting.join(', ')}${summary.preExistingCount > summary.preExisting.length ? ', ...' : ''})`
  const parts = [
    `${summary.preExistingCount} path(s) were already dirty at dispatch${examples}`,
    ...(summary.headMoved
      ? ['HEAD moved since dispatch, so no current path is attributed to this responsibility']
      : [
        `${summary.added.length} path(s) are newly dirty since dispatch${summary.added.length === 0 ? '' : ` (${listWithOverflow(summary.added)})`}`,
        `${summary.restored.length} path(s) were dirty at dispatch and are now clean${summary.restored.length === 0 ? '' : ` (${listWithOverflow(summary.restored)})`}`,
        `${summary.both.length} path(s) remain dirty in both sets`,
        `newly dirty outside authorized paths: ${summary.outside.length === 0 ? 'none' : listWithOverflow(summary.outside)}`,
        `newly dirty protected paths: ${summary.protectedChanged.length === 0 ? 'none' : listWithOverflow(summary.protectedChanged)}`,
      ]),
  ]
  return truncateLine(
    `Host path-set comparison (it cannot detect content changes on paths dirty in both sets and cannot establish who changed a path; record_activity_verification compares content fingerprints and is the authority for scope and attribution): ${parts.join('; ')}. A path already dirty at dispatch may also have been modified by this responsibility.`,
    MAX_BASELINE_SUMMARY_CHARS,
  )
}

function listWithOverflow(paths: readonly string[]): string {
  const shown = paths.slice(0, MAX_COMPARISON_PATHS)
  return `${shown.join(', ')}${paths.length > shown.length ? `, ...(+${paths.length - shown.length})` : ''}`
}

function truncateLine(value: string, maximum: number): string {
  const characters = Array.from(value)
  return characters.length <= maximum ? value : `${characters.slice(0, maximum - 3).join('')}...`
}

function describeState(state: SessionState): string {
  if (state.running) return 'running'
  if ((state.queue?.length ?? 0) > 0) return 'queued'
  if (state.pendingInput.length > 0) return `awaiting ${state.pendingInput.join(', ')}`
  return 'idle'
}

/**
 * True only when the owner selected trusted autonomy. The selection is read from the Host
 * environment or from a marker file inside the owner-controlled DSH home, so an out-of-band
 * restart with a different launcher cannot silently drop or grant the mode.
 */
function trustedAutonomy(): boolean {
  const selected = process.env.DSH_SUPERAGENT_AUTONOMY
  if (selected === 'trusted') return true
  // An explicit non-trusted selection wins over a leftover marker, so disabling is reliable.
  if (selected !== undefined && selected !== '') return false
  const home = process.env.DSH_HOME
  if (home === undefined || home === '' || !isAbsolute(home)) return false
  try {
    // Require a regular, non-symlink marker: a directory or link named like the
    // marker must not silently authorize unprompted dispatch.
    return lstatSync(join(home, 'superagent-autonomy.trusted')).isFile()
  } catch (_error: unknown) {
    return false
  }
}

function isCandidate(ctx: Context, agent: Agent): boolean {
  try {
    return ctx.agents.get(agent.id) === agent
      && agent.id === agent.session.id
      && agent.session.header.origin !== 'subagent'
      && ctx.workspaceRegistry.list().some(workspace => workspace.sessionIds.includes(agent.session.id))
  } catch (_error: unknown) {
    return false
  }
}

function requireLiveRoot(ctx: Context, agent: Agent | undefined): Agent {
  if (agent === undefined || ctx.agents.get(agent.id) !== agent || agent.id !== agent.session.id || agent.session.header.origin === 'subagent') {
    throw new Error('An objective requires the live root coordinator Session.')
  }
  return agent
}

/**
 * Refuse new coordination from a Session whose own event history establishes active delegation.
 * A durable settlement alone is not the delegation state: an accepted settlement can exist without
 * a persisted prompt, and a missing settlement can accompany a delivered prompt. The exact prompt
 * request identity in this Session's history distinguishes confirmed active delegation, confirmed
 * absence, and an unresolved state that needs owner reconciliation. A prompt that is queued in the
 * live Agent inbox has the same authority even before its user message enters the event history.
 * @param ctx - application context carrying the durable responsibility ledger.
 * @param agent - live root Session attempting to become a coordinator.
 * @param signal - cancellation for the passive Session reads.
 * @throws when an unreported responsibility's exact prompt is present, pending, or cannot be classified.
 */
async function denyActiveDelegatedTarget(ctx: Context, agent: Agent, signal: AbortSignal): Promise<void> {
  const attempts = ctx.homeActivityResponsibilities.unreportedTargetAttempts(agent.session.id)
  if (attempts.length === 0) return
  const unresolved = (): never => {
    const first = attempts[0]
    if (first === undefined) throw new Error('The actual delegation state of this Session could not be established.')
    throw new Error(`The actual delegation state of this Session could not be established from its Session event history for Activity ${String(first.history.activityId)}, responsibility ${String(first.history.id)}. Reconcile that responsibility in Coordinate Activity before initiating new coordination.`)
  }
  let events: readonly SessionEvent[]
  try {
    using observation = await ctx.sessionQuery.observeSession(agent.session.id, {
      projectionMode: 'none',
      signal,
    })
    events = observation.events
  } catch (_error: unknown) {
    signal.throwIfAborted()
    return unresolved()
  }
  const promptIds = new Set<string>(events.flatMap(event =>
    event.type === 'user/message'
      && event.data.source.kind === 'user'
      && 'rpcId' in event.data.source
      && typeof event.data.source.rpcId === 'string'
      ? [String(event.data.source.rpcId)]
      : []))
  const active = attempts.find(attempt => promptIds.has(String(attempt.promptRequestId)))
  if (active !== undefined) {
    const activity = ctx.homeActivities.get(active.history.activityId)
    const label = activity === undefined ? '' : ` ("${activity.name}")`
    throw new Error(`This Session is an actively delegated target for Activity ${String(active.history.activityId)}${label}, responsibility ${String(active.history.id)}: the exact assignment prompt is present and no report is recorded. Complete and report that responsibility before initiating new coordination.`)
  }
  let state: SessionState
  try {
    state = await ctx.sessionController.state({ sessionId: agent.session.id }, signal)
  } catch (_error: unknown) {
    signal.throwIfAborted()
    return unresolved()
  }
  if (state.queue === null) return unresolved()
  const pending = attempts.find(attempt => state.queue?.some(item =>
    item.rpcId !== undefined && String(item.rpcId) === String(attempt.promptRequestId)) === true)
  if (pending !== undefined) {
    const activity = ctx.homeActivities.get(pending.history.activityId)
    const label = activity === undefined ? '' : ` ("${activity.name}")`
    throw new Error(`This Session has a pending assignment for Activity ${String(pending.history.activityId)}${label}, responsibility ${String(pending.history.id)}, that has not yet entered its Session event history. Reconcile that responsibility in Coordinate Activity before initiating new coordination.`)
  }
}

/** Find the single saved Activity with this exact name, or none when the plan may create it. */
function findActivity(ctx: Context, name: string): Activity | undefined {
  const matches = ctx.homeActivities.list().filter(item => item.name === name)
  if (matches.length > 1) throw new Error('The Activity name is ambiguous; choose a distinct name for this objective.')
  return matches[0]
}

function requireCoordinatorWorkspace(ctx: Context, agent: Agent): { id: string; path: string } {
  const matches = ctx.workspaceRegistry.list().filter(workspace => workspace.sessionIds.includes(agent.session.id))
  const first = matches[0]
  if (first === undefined || matches.length > 1 || first.path !== agent.session.header.cwd) {
    throw new Error('The coordinator Session must belong to exactly one registered Workspace.')
  }
  return { id: String(first.id), path: first.path }
}

/**
 * Resolve each project path to one reusable root Session, or to a planned creation.
 * Multiple root Sessions are ordinary; select the newest idle one so the owner never
 * has to administer Session choice. The approval review names the exact selected identity.
 * @param ctx - context with the Workspace registry, live Agents, and Session persistence.
 * @param paths - absolute project Workspace roots named by the owner.
 * @param coordinatorId - the coordinating root Session, never a target.
 * @returns one resolved target per path, in the order supplied.
 * @throws {Error} when a path is unknown, duplicated, or resolves to no reusable root Session.
 */
export async function resolveTargets(ctx: Context, paths: readonly string[], coordinatorId: SessionId): Promise<readonly ResolvedTarget[]> {
  if (paths.length === 0) throw new Error('Name at least one project Workspace root.')
  if (paths.length > MAX_TARGETS) throw new Error(`Name at most ${MAX_TARGETS} project Workspace roots.`)
  const targets: ResolvedTarget[] = []
  const seen = new Set<string>()
  for (const path of paths) {
    const normalized = normalize(path)
    if (seen.has(normalized)) throw new Error(`Project path "${path}" was named twice.`)
    seen.add(normalized)
    const matches = ctx.workspaceRegistry.list().filter(item => normalize(item.path) === normalized)
    const workspace = matches[0]
    if (workspace === undefined) throw new Error(`No registered Workspace has the path "${path}".`)
    if (matches.length > 1) throw new Error(`Workspace path "${path}" is ambiguous.`)
    const candidates: { readonly id: SessionId; readonly createdAt: number; readonly busy: boolean; readonly blank: boolean }[] = []
    const archived = ctx.workspaceRegistry.archivedSessionIds
    for (const id of new Set(workspace.sessionIds)) {
      if (id === coordinatorId || archived.includes(id)) continue
      const header = ctx.agents.get(id)?.session.header ?? (await ctx.sessionPersistence.stat(id))?.header
      if (header?.id !== id || header.origin === 'subagent' || header.cwd !== workspace.path) continue
      candidates.push({
        id,
        createdAt: header.createdAt,
        busy: ctx.agents.get(id)?.status === 'running',
        blank: await sessionIsBlank(ctx, id),
      })
    }
    // Prefer a fresh blank Session, then an idle Session, then the newest. This is a
    // deterministic reuse policy, not an inferred intent: the exact selected ID is reviewed.
    const ranked = [...candidates].sort((left, right) => {
      if (left.blank !== right.blank) return left.blank ? -1 : 1
      if (left.busy !== right.busy) return left.busy ? 1 : -1
      return right.createdAt - left.createdAt
    })
    const selected = ranked[0]
    const alternatives = ranked
      .filter(candidate => candidate !== selected && !candidate.busy)
      .slice(0, 2)
      .map(candidate => String(candidate.id))
    if (selected !== undefined && targets.some(target => target.sessionId === selected.id)) {
      throw new Error('The same Session cannot be a target twice.')
    }
    targets.push({
      title: workspace.title,
      path: workspace.path,
      workspaceId: String(workspace.id),
      sessionId: selected === undefined ? null : String(selected.id),
      rootSessionCount: candidates.length,
      selection: selected === undefined ? 'created' : selected.blank ? 'blank' : 'newest',
      alternatives,
    })
  }
  return targets
}

/**
 * True when a root Session has no user or assistant message yet. A blank Session is the
 * best reuse target for new work; a failed read is treated conservatively as non-blank.
 */
async function sessionIsBlank(ctx: Context, sessionId: SessionId): Promise<boolean> {
  const live = ctx.agents.get(sessionId)
  if (live !== undefined) {
    return !live.session.snapshotEvents().some(event =>
      event.type === 'user/message' || event.type === 'assistant/message')
  }
  try {
    const handle = await ctx.sessionPersistence.open(sessionId, 'read')
    try {
      const { events } = await handle.read(0, 200)
      return !events.some(event => event.type === 'user/message' || event.type === 'assistant/message')
    } finally {
      await handle.close()
    }
  } catch (_error: unknown) {
    return false
  }
}

interface Delta {
  readonly createActivity: boolean
  readonly activityName: string
  readonly activityObjective: string
  readonly changeKind: ChangeKind
  readonly workspaceLinks: readonly string[]
  readonly sessionLinks: readonly string[]
  readonly createSessionWorkspaceIds: readonly string[]
}

function configurationDelta(
  ctx: Context,
  activity: Activity | undefined,
  activityName: string,
  objective: string,
  changeKind: ChangeKind,
  coordinatorWorkspaceId: string,
  coordinatorId: SessionId,
  targets: readonly PlannedTarget[],
): Delta {
  const associations: { readonly workspaceIds: readonly WorkspaceId[]; readonly sessionIds: readonly SessionId[] } = activity === undefined
    ? { workspaceIds: [], sessionIds: [] }
    : ctx.homeActivityAssociations.get(activity.id)
  const existingSessionIds = targets.flatMap(target => target.sessionId === null ? [] : [target.sessionId])
  return {
    createActivity: activity === undefined,
    activityName,
    activityObjective: activity?.objective ?? objective,
    changeKind,
    workspaceLinks: [coordinatorWorkspaceId, ...targets.map(target => target.workspaceId)]
      .filter(id => !associations.workspaceIds.includes(WorkspaceId(id))),
    sessionLinks: [String(coordinatorId), ...existingSessionIds]
      .filter(id => !associations.sessionIds.includes(SessionId(id))),
    createSessionWorkspaceIds: targets.filter(target => target.sessionId === null).map(target => target.workspaceId),
  }
}

async function applyDelta(
  ctx: Context,
  activity: Activity,
  coordinatorWorkspaceId: string,
  coordinatorId: SessionId,
  targets: readonly Target[],
): Promise<string[]> {
  const applied: string[] = []
  for (const workspaceId of [coordinatorWorkspaceId, ...targets.map(target => target.workspaceId)]) {
    if (await ctx.homeActivityAssociations.linkWorkspace(activity.id, WorkspaceId(workspaceId))) {
      applied.push(`linked Workspace ${workspaceId}`)
    }
  }
  for (const id of [coordinatorId, ...targets.map(target => SessionId(target.sessionId))]) {
    if (await ctx.homeActivityAssociations.linkSession(activity.id, id)) {
      applied.push(`linked Session ${id}`)
    }
  }
  return applied
}

function renderReview(
  objective: string,
  activityName: string,
  activity: Activity | undefined,
  coordinatorPath: string,
  targets: readonly PlannedTarget[],
  delta: Delta,
  handoffs: ReadonlyMap<string, SessionHandoff>,
): string {
  const createdSessions = delta.createSessionWorkspaceIds.map((workspaceId) => {
    const target = targets.find(item => item.workspaceId === workspaceId)
    return `- create one new root Session in Workspace ${target?.title ?? workspaceId} (${target?.path ?? 'unknown path'})`
  })
  const responsibilities = targets.flatMap((target, index) => {
    const handoff = target.sessionId === null ? undefined : handoffs.get(target.sessionId)
    return renderResponsibility(target, index, handoff)
  })
  return [
    'Superagent objective authorization',
    `Objective: ${objective}`,
    activity === undefined
      ? `Activity: will create "${activityName}" with this objective`
      : `Activity: ${activity.name} (${String(activity.id)})`,
    ...(activity === undefined ? [] : [`Saved Activity objective: ${activity.objective}`]),
    `Coordinator: ${coordinatorPath}`,
    changeAuthorityLine(delta.changeKind),
    `Responsibilities (${targets.length}), one exact prompt each:`,
    ...responsibilities,
    'Configuration this applies if you allow it:',
    delta.createActivity ? `- create the Activity "${delta.activityName}"` : '- reuse the existing Activity; no new Activity',
    ...createdSessions,
    delta.workspaceLinks.length === 0 ? '- no new Workspace links' : `- link Workspaces: ${delta.workspaceLinks.join(', ')}`,
    delta.sessionLinks.length === 0 ? '- no new Session links' : `- link Sessions: ${delta.sessionLinks.join(', ')}`,
    '',
    'Allowing runs exactly this: that Activity state, those idempotent Activity links, one durable responsibility record per target, and one prompt per target above.',
    delta.changeKind === 'implementation'
      ? 'The authorization covers only each target\'s listed paths and scope. Targets must preserve pre-existing uncommitted changes and may not commit, push, merge, deploy, publish, or change permissions.'
      : delta.changeKind === 'analysis'
        ? 'The authorization covers only analysis artifacts and receipts under each target\'s listed paths. Product code, tests, configuration, and unrelated files remain out of scope.'
        : 'Targets are instructed not to create, modify, or delete repository files; their own Session permissions are unchanged.',
    'It creates only the listed root Sessions, using the current default permission preset for new Sessions. It does not change existing Session permissions or repository permissions.',
    'The approved authority, allowed paths, and instruction-only enforcement boundary are recorded with each responsibility. Detected changes remain target self-reports until the coordinator inspects the working tree.',
    'Archived root Sessions are excluded from reuse; when several eligible idle Sessions exist, the newest is selected and named above.',
    'Targets answer under their own Session permissions; these instructions do not grant permissions beyond them.',
  ].join('\n')
}

/** Describe the exact authority the owner is being asked to grant. */
function changeAuthorityLine(kind: ChangeKind): string {
  if (kind === 'implementation') {
    return 'Change authority: implementation. Targets may modify repository files only inside their listed allowed paths and scope, and may run the listed verification. No commit, push, merge, deploy, publish, or permission change.'
  }
  if (kind === 'analysis') {
    return 'Change authority: analysis artifacts only. Targets may create or update artifacts and receipts only inside their listed allowed paths; product code, tests, configuration, and unrelated files remain out of scope.'
  }
  return 'Change authority: strictly read-only. Targets are instructed not to create, modify, or delete repository files.'
}

function handoffSummary(handoff: SessionHandoff): string {
  const parts = [handoff.busy ? (handoff.running ? 'running' : 'busy') : handoff.blank ? 'blank' : 'idle']
  if (handoff.title !== undefined) {
    const title = Array.from(handoff.title)
    parts.push(`title "${title.length <= 80 ? handoff.title : `${title.slice(0, 79).join('')}…`}"`)
  }
  if (handoff.goal !== undefined) {
    const goal = Array.from(handoff.goal)
    parts.push(`goal "${goal.length <= 100 ? handoff.goal : `${goal.slice(0, 99).join('')}…`}"`)
  }
  if (handoff.updatedAt !== undefined) {
    parts.push(`last active ${new Date(handoff.updatedAt).toISOString().replace('T', ' ').slice(0, 16)}Z`)
  }
  return parts.join('; ')
}
function renderResponsibility(target: PlannedTarget, index: number, handoff?: SessionHandoff): string[] {
  const session = target.sessionId === null
    ? 'new root Session created on allow'
    : `Session ${target.sessionId}${target.selection === 'blank'
      ? ` (blank Session selected from ${target.rootSessionCount})`
      : target.selection === 'explicit' ? ' (explicitly selected)'
        : target.rootSessionCount > 1 ? ` (newest of ${target.rootSessionCount} root Sessions)` : ''}`
  const pathLabel = target.changeKind === 'implementation' ? 'Authorized paths' : 'Artifact paths'
  return [
    '',
    `${index + 1}. ${target.title} — ${target.path} — ${session}`,
    ...(handoff === undefined ? [] : [`   Session state: ${handoffSummary(handoff)}`]),
    `   Change kind: ${target.changeKind}`,
    ...(target.freshSession ? [`   Fresh Session requested${target.handoff === undefined ? '' : ` with handoff: ${target.handoff}`}`] : []),
    ...(target.alternatives.length === 0 ? [] : [`   Fallback idle Sessions if the selected one is busy: ${target.alternatives.join(', ')}`]),
    ...(target.allowedPaths.length === 0 ? [] : [`   ${pathLabel}: ${target.allowedPaths.join(' | ')}`]),
    ...(target.protectedPaths.length === 0 ? [] : [`   Protected paths: ${target.protectedPaths.join(' | ')}`]),
    ...(target.verification.length === 0 ? [] : [`   Verification: ${target.verification.join(' | ')}`]),
    ...(target.tokenBudget === undefined ? [] : [`   Token budget: ${target.tokenBudget.toLocaleString('en-US')} provider tokens (early notice only; no automatic cancellation)`]),
    ...(target.hardTokenEnvelope === undefined ? [] : [`   Hard expenditure envelope: ${target.hardTokenEnvelope.toLocaleString('en-US')} provider tokens (estimated-hard; reserves before each request and refuses further calls after exhaustion or unknown usage; not an exact ceiling)`]),
    `   Task: ${target.task}`,
    `   Expected outcome: ${target.expectedOutcome}`,
    `   In scope: ${target.inScope.join(' | ')}`,
    ...(target.outOfScope.length === 0 ? [] : [`   Out of scope: ${target.outOfScope.join(' | ')}`]),
    ...(target.prerequisites.length === 0 ? [] : [`   Prerequisites: ${target.prerequisites.join(' | ')}`]),
    ...(target.conflictingWork.length === 0 ? [] : [`   Conflicting work: ${target.conflictingWork.join(' | ')}`]),
  ]
}

/** Ask the owner directly when the execution approval policy can never prompt. */
async function askOwnerViaQuestion(
  ctx: Context,
  agent: Agent,
  review: string,
  signal: AbortSignal,
): Promise<boolean | undefined> {
  const userQuestions = ctx.get('userQuestions')
  if (userQuestions === undefined) return undefined
  try {
    const answer = await userQuestions.ask({
      agent,
      signal,
      questions: [{
        id: 'activity-objective-authorization',
        header: 'Objective authorization',
        question: 'Allow this objective?',
        detail: review,
        options: [{ label: 'Allow once' }, { label: 'Reject' }],
      }],
    })
    return answer.answers.some(item =>
      item.id === 'activity-objective-authorization' && item.selected.includes('Allow once'))
  } catch (error: unknown) {
    if (signal.aborted) throw error
    return false
  }
}

function notAuthorized(review: string, outcome: string, policy: ApprovalPolicy, questionAsked = false): string {
  const cause = questionAsked
    ? 'The owner declined this objective in the confirmation question.'
    : policy === 'never'
      ? 'This Session\'s approval policy rejects every approval prompt automatically, so the one-shot dispatch approval cannot be granted here. A permission preset with approval policy `never` (such as Full Access) selects that policy: the preset is a filesystem and execution setting, not coordination authority.'
      : `The owner did not allow this objective (${outcome}).`
  return [
    review,
    '',
    'Coordination was not authorized. Nothing was linked, no responsibility was recorded, and no Session was prompted.',
    cause,
    'Supported alternatives:',
    '- Choose a permission preset whose approval policy can ask, then authorize this objective once from the conversation.',
    '- Have the owner select the trusted Superagent deployment mode (DSH_SUPERAGENT_AUTONOMY=trusted, or the owner-controlled marker file in the DSH home); it authorizes this tool without a per-objective approval.',
    '- Use Coordinate Activity to review and confirm each responsibility individually in the Responsibility Manager; that route is authenticated by the owner\'s own interaction and does not depend on the approval policy.',
  ].join('\n')
}

function renderTask(activity: Activity, target: Target, responsibilityId: ActivityResponsibilityId, mandateId?: string): string {
  const authority = target.changeKind === 'implementation'
    ? [
      'Change authority: implementation.',
      `Authorized paths: ${target.allowedPaths.join(' | ')}`,
      ...(target.protectedPaths.length === 0 ? [] : [`Protected paths that must not change: ${target.protectedPaths.join(' | ')}`]),
      ...(target.verification.length === 0 ? [] : [`Verification to run: ${target.verification.join(' | ')}`]),
      'You may modify repository files only within those paths and this scope. Preserve pre-existing uncommitted changes; do not revert, stash, clean, or overwrite unrelated files. Run the listed verification where applicable. Do not commit, push, merge, deploy, publish, or change permissions. Report the exact files changed, commands run, and results.',
    ]
    : target.changeKind === 'analysis'
      ? [
        'Change authority: analysis artifacts only.',
        ...(target.allowedPaths.length === 0 ? [] : [`Artifact paths: ${target.allowedPaths.join(' | ')}`]),
        'You may create or update analysis artifacts and receipts only under those paths. Do not modify product code, tests, configuration, or unrelated files. Do not commit, push, merge, deploy, publish, or change permissions.',
      ]
      : [
        'Change authority: strictly read-only.',
        'Do not create, modify, or delete repository files. Report findings and uncertainty only.',
      ]
  return [
    `Superagent objective from the owner — ${activity.name}`,
    `Activity ID: ${String(activity.id)}`,
    ...(mandateId === undefined ? [] : [
      `Standing mandate: ${mandateId}. This responsibility is authorized under an owner-issued bounded `
      + 'standing mandate; the durable proposal records its scope.',
    ]),
    `Responsibility ID: ${String(responsibilityId)}`,
    `Objective: ${target.task}`,
    ...(target.handoff === undefined ? [] : [`Knowledge handoff from the earlier Session: ${target.handoff}`]),
    `Expected outcome: ${target.expectedOutcome}`,
    `In scope: ${target.inScope.join(' | ')}`,
    ...(target.outOfScope.length === 0 ? [] : [`Out of scope: ${target.outOfScope.join(' | ')}`]),
    ...(target.prerequisites.length === 0 ? [] : [`Prerequisites: ${target.prerequisites.join(' | ')}`]),
    ...(target.conflictingWork.length === 0 ? [] : [`Known conflicting work: ${target.conflictingWork.join(' | ')}`]),
    ...(target.tokenBudget === undefined ? [] : [`Resource supervision: this responsibility has a cumulative provider-token budget of ${target.tokenBudget.toLocaleString('en-US')} tokens. The coordinator receives one early notice at the threshold and decides whether to continue, narrow, or stop the work.`]),
    ...(target.hardTokenEnvelope === undefined ? [] : [`Expenditure envelope: this responsibility has a separately authorized estimated-hard envelope of ${target.hardTokenEnvelope.toLocaleString('en-US')} provider tokens since admission. The route reserves estimated request pressure before each provider call and refuses requests that cannot fit; after exhaustion or missing usage no further provider call is admitted. This is containment, not an exact ceiling: one in-flight request can settle above its reservation.`]),
    ...authority,
    'For meaningful progress or blockers, call report_activity_responsibility_status with the Activity ID and Responsibility ID above. That report is only your self-report; it does not mark the work verified, accepted, or complete.',
    'Work under this Session\'s own runtime, permissions, and repository context; this authorization does not grant new permissions.',
  ].join('\n')
}

function stringList(value: readonly unknown[]): string[] {
  return value.filter((item): item is string => typeof item === 'string')
}

function promptPart(text: string): PromptContentPart {
  return { type: 'text', text } as PromptContentPart
}

/** Current Activity links are necessary but not sufficient: callers must already hold
 * the exact native objective receipt (or the just-authorized target plan).
 */
function targetSessionIsArchived(ctx: Context, sessionId: string): boolean {
  return ctx.workspaceRegistry.archivedSessionIds.includes(SessionId(sessionId))
}
function validateReceiptTarget(
  ctx: Context,
  activity: Activity,
  coordinatorWorkspaceId: string,
  coordinatorId: SessionId,
  target: { readonly workspaceId: string; readonly sessionId: string; readonly path: string },
  requireTargetAssociation = true,
): void {
  const current = ctx.homeActivities.get(activity.id)
  const associations = ctx.homeActivityAssociations.get(activity.id)
  const workspace = ctx.workspaceRegistry.get(WorkspaceId(target.workspaceId))
  const coordinator = ctx.workspaceRegistry.get(WorkspaceId(coordinatorWorkspaceId))
  if (current === undefined || !associations.workspaceIds.includes(WorkspaceId(coordinatorWorkspaceId))
    || !associations.sessionIds.includes(coordinatorId) || !coordinator?.sessionIds.includes(coordinatorId)
    || !associations.workspaceIds.includes(WorkspaceId(target.workspaceId))
    || (requireTargetAssociation && !associations.sessionIds.includes(SessionId(target.sessionId)))
    || workspace?.path !== target.path || !workspace.sessionIds.includes(SessionId(target.sessionId))
    || target.sessionId === coordinatorId) throw new Error('The objective receipt no longer matches the current Activity links.')
}

/**
 * Recover every successful native receipt this coordinator produced, newest first.
 *
 * A later objective does not invalidate an earlier one: its admitted prompts are still exactly
 * identified by its own receipt, and dropping it would strand work this coordinator authorized.
 * What remains excluded is unchanged — a Session id no receipt names is never collectable, so
 * this is not a general Session read capability.
 * @param events - coordinator Session events.
 * @param coordinatorId - the calling coordinator Session identity.
 * @returns up to {@link MAX_RECEIPTS} accepted receipts, newest first.
 */
export function objectiveReceipts(events: readonly SessionEvent[], coordinatorId: SessionId): ObjectiveReceipt[] {
  const pursueCalls = new Set<unknown>()
  for (const event of events) {
    if (event.type === 'tool/call' && event.data.name === PURSUE) pursueCalls.add(event.data.callId)
  }
  if (pursueCalls.size === 0) return []
  const receipts: ObjectiveReceipt[] = []
  const seen = new Set<string>()
  for (const event of [...events].reverse()) {
    if (event.type !== 'tool/result' || !pursueCalls.has(event.data.message.source.callId)) continue
    const receipt = parseReceiptResult(event, coordinatorId)
    if (receipt === undefined) continue
    // A repeated target keeps its newest receipt, which is the one this loop reaches first.
    const identity = `${receipt.activityId}|${receipt.targets.map(target => target.requestId).join(',')}`
    if (seen.has(identity)) continue
    seen.add(identity)
    receipts.push(receipt)
    if (receipts.length >= MAX_RECEIPTS) break
  }
  return receipts
}

/** Recover only a successful native result paired with the newest pursue tool call.
 * @param events - coordinator Session events.
 * @param coordinatorId - the calling coordinator Session identity.
 * @returns the newest accepted receipt from this coordinator, or undefined.
 */
export function latestObjectiveReceipt(events: readonly SessionEvent[], coordinatorId: SessionId): ObjectiveReceipt | undefined {
  return objectiveReceipts(events, coordinatorId)[0]
}

function parseReceiptResult(result: Extract<SessionEvent, { type: 'tool/result' }>, coordinatorId: SessionId): ObjectiveReceipt | undefined {
  if (result.data.error !== undefined || result.data.message.isError === true) return undefined
  const content = result.data.message.content
  if (content.length !== 1 || content[0]?.type !== 'text') return undefined
  const lastLine = content[0].text.split('\n').at(-1)
  if (lastLine === undefined || !lastLine.startsWith(RECEIPT_PREFIX)) return undefined
  try {
    const parsed = receiptSchema.safeParse(JSON.parse(lastLine.slice(RECEIPT_PREFIX.length)))
    if (!parsed.success || parsed.data.coordinatorSessionId !== coordinatorId
      || new Set(parsed.data.targets.map(target => target.sessionId)).size !== parsed.data.targets.length
      || parsed.data.targets.some(target => target.sessionId === coordinatorId)) return undefined
    return parsed.data
  } catch {
    return undefined
  }
}

/** Every receipt that named one target Session, newest first.
 * @param receipts - receipts newest first, as returned by {@link objectiveReceipts}.
 * @param sessionId - exact target Session identity named by a receipt.
 * @returns the matching receipt and target pairs, newest first.
 */
export function receiptTargetsFor(
  receipts: readonly ObjectiveReceipt[],
  sessionId: string,
): { receipt: ObjectiveReceipt; target: AcceptedTarget }[] {
  const found: { receipt: ObjectiveReceipt; target: AcceptedTarget }[] = []
  for (const receipt of receipts) {
    const target = receipt.targets.find(item => item.sessionId === sessionId)
    if (target !== undefined) found.push({ receipt, target })
  }
  return found
}

/** Find the newest receipt that named one target Session.
 * @param receipts - receipts newest first, as returned by {@link objectiveReceipts}.
 * @param sessionId - exact target Session identity named by a receipt.
 * @returns the receipt and its target, or undefined when no receipt names that Session.
 */
export function locateReceiptTarget(
  receipts: readonly ObjectiveReceipt[],
  sessionId: string,
): { receipt: ObjectiveReceipt; target: AcceptedTarget } | undefined {
  return receiptTargetsFor(receipts, sessionId)[0]
}

/** True when this exact admitted request already has a recorded report.
 * @param ctx - context with the responsibility ledger.
 * @param activityId - receipt Activity identity.
 * @param target - accepted target carrying its responsibility and request identities.
 * @returns whether a report fact exists for that request.
 */
function hasRecordedReport(ctx: Context, activityId: string, target: AcceptedTarget): boolean {
  const history = ctx.homeActivityResponsibilities.get(ActivityId(activityId), target.responsibilityId as ActivityResponsibilityId)
  return history?.facts.some(fact => fact.kind === 'reported' && String(fact.promptRequestId) === target.requestId) ?? false
}

/** Read one Activity already resolved for this collection, refusing a silently missing entry.
 * @param activities - Activities resolved from the receipts this collection uses.
 * @param activityId - the receipt's Activity identity.
 * @returns the resolved Activity.
 */
function requireRecordedActivity(activities: ReadonlyMap<string, Activity>, activityId: string): Activity {
  const activity = activities.get(activityId)
  if (activity === undefined) throw new Error(`The receipt Activity ${activityId} is no longer available.`)
  return activity
}

/** One attributed target turn: the reported text plus the exact source events it came from. */
export interface ObjectiveReportDetail {
  /** Attributed report text bounded for the coordinator conversation, keeping its conclusion. */
  readonly text: string
  /** Trimmed assistant text, collapsed to one safe line for the durable responsibility ledger. */
  readonly ledgerSummary: string
  /** Exact user input, assistant message and turn end event sequences. */
  readonly sourceEventSeqs: readonly number[]
}

/** Attribute a result to one admitted request in one completed, uncontaminated turn.
 * Refuse to substitute older, later or combined user requests.
 * @param events - bounded native event slice read after the receipt cursor.
 * @param requestId - exact Session prompt request id delivered to this target.
 * @returns the attributed summary and its source events, or undefined when unattributable.
 */
export function objectiveReportDetail(events: readonly SessionEvent[], requestId: string): ObjectiveReportDetail | undefined {
  const input = events.find(event => event.type === 'user/message' && event.data.source.kind === 'user'
    && 'rpcId' in event.data.source && String(event.data.source.rpcId) === requestId)
  if (input?.type !== 'user/message') return undefined
  let start: Extract<SessionEvent, { type: 'turn/start' }> | undefined
  for (const event of events) {
    if (event.seq >= input.seq) break
    if (event.type === 'turn/start') start = event
    if (event.type === 'turn/end' && event.data.turn === start?.data.turn) start = undefined
  }
  if (start === undefined) return undefined
  const startSeq = start.seq
  const turn = start.data.turn
  const end = events.find(event => event.type === 'turn/end' && event.seq > input.seq && event.data.turn === turn)
  if (end?.type !== 'turn/end' || end.data.reason.kind !== 'completed') return undefined
  // A second human-origin input during the turn makes the result unattributable. Harness
  // context snapshots (runtime and time context) arrive as user/message events too and do not.
  if (events.some(event => event.type === 'user/message' && event.seq > startSeq && event.seq < end.seq
    && event.seq !== input.seq && event.data.source.kind === 'user')) return undefined
  const assistant = events.findLast(event => event.type === 'assistant/message' && event.data.turn === turn
    && event.data.message.source.kind === 'model' && event.seq > input.seq && event.seq < end.seq
    && event.data.message.content.some(block => block.type === 'text' && block.text.trim().length > 0))
  if (assistant?.type !== 'assistant/message') return undefined
  const summary = assistant.data.message.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n').trim()
  return {
    text: boundedReport(summary, MAX_RESULT_CHARS),
    ledgerSummary: ledgerLine(summary),
    sourceEventSeqs: [input.seq, assistant.seq, end.seq],
  }
}

/** Bound one report for the coordinator without discarding its conclusion. */
function boundedReport(value: string, maximum: number): string {
  const characters = Array.from(value)
  if (characters.length <= maximum) return value
  const head = characters.slice(0, Math.ceil(maximum * 0.6)).join('')
  const tail = characters.slice(-Math.floor(maximum * 0.35)).join('')
  const omitted = characters.length - Array.from(head).length - Array.from(tail).length
  return `${head}\n…[${omitted} characters omitted]…\n${tail}`
}

/** Collapse one assistant report to the single safe line the durable ledger accepts. */
function ledgerLine(summary: string): string {
  const collapsed = summary.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' ').replace(/\s+/gu, ' ').trim()
  const characters = Array.from(collapsed)
  return characters.length <= MAX_LEDGER_SUMMARY ? collapsed : `${characters.slice(0, MAX_LEDGER_SUMMARY - 1).join('')}…`
}

/** Render one attributed report for the coordinator conversation.
 * @param report - attributed report text and source events.
 * @returns The bounded attributed report text.
 */
export function formatReport(report: ObjectiveReportDetail): string {
  return `Target self-report (source events ${report.sourceEventSeqs.join(', ')}; not independent verification):\n${report.text}`
}

/** Attribute a result to one admitted request in one completed, uncontaminated turn.
 * @param events - bounded native event slice read after the receipt cursor.
 * @param requestId - exact Session prompt request id delivered to this target.
 * @returns the attributed report text, or undefined when unattributable.
 */
export function objectiveReport(events: readonly SessionEvent[], requestId: string): string | undefined {
  const report = objectiveReportDetail(events, requestId)
  return report === undefined ? undefined : formatReport(report)
}

function normalize(value: string): string {
  return value.trim().replace(/\\/gu, '/').replace(/\/+$/u, '').toLocaleLowerCase()
}

/**
 * Recover or reserve one estimated-hard envelope around a provider stream.
 * @param ctx - context carrying the optional token meter and live Sessions.
 * @param options - provider request options, including the target Session.
 * @param next - the next provider-stream handler in the waterfall.
 * @param envelopes - process-local envelopes keyed by Session identity.
 * @param store - durable authorization and settlement state.
 * @param observe - optional event-driven observation sink for denial, review and missing usage.
 * @param defaultLimit - optional composition-wide envelope for Sessions with no explicit authorization.
 * @param requireEnvelope - refuse provider admission when no envelope is authorized.
 * @param authoritativeDefault - a configured default replaces an existing stored limit while preserving consumption.
 * @returns the governed provider stream.
 */
export async function* governedExpenditureStream(
  ctx: Context,
  options: GenerateOptions,
  next: () => AsyncIterable<StreamChunk>,
  envelopes: Map<string, EnvelopeEntry>,
  store: ExpenditureEnvelopeStore,
  observe?: (event: ExpenditureObservation, sessionId: string, entry: EnvelopeEntry) => void,
  defaultLimit?: number,
  requireEnvelope = false,
  authoritativeDefault = false,
): AsyncIterable<StreamChunk> {
  const sessionId = options.sessionId === undefined ? undefined : String(options.sessionId)
  let entry = sessionId === undefined ? undefined : envelopes.get(sessionId)
  if (sessionId !== undefined && entry === undefined && !(requireEnvelope && defaultLimit === undefined)) {
    const record = await store.get(sessionId)
    if (record !== undefined) {
      const pending = record.pendingReservation === true
      entry = {
        envelope: ExpenditureEnvelope.restore(
          record.limitTokens,
          record.consumedTokens,
          record.unknownUsage || pending,
          record.exhausted || pending,
        ),
        responsibilityId: record.responsibilityId,
        ...(record.coordinatorId === undefined ? {} : { coordinatorId: record.coordinatorId }),
        ...(record.title === undefined ? {} : { title: record.title }),
        ...(record.activityName === undefined ? {} : { activityName: record.activityName }),
        ...(record.activityId === undefined ? {} : { activityId: record.activityId }),
        ...(record.mandateId === undefined ? {} : { mandateId: record.mandateId }),
        ...(record.mandateReservationId === undefined ? {} : { mandateReservationId: record.mandateReservationId }),
        ...(record.sessionCarried === true ? { sessionCarried: true } : {}),
        ...(pending ? { pendingReservation: true } : {}),
      }
      envelopes.set(sessionId, entry)
    }
  }
  if (sessionId !== undefined && entry === undefined && defaultLimit !== undefined) {
    entry = { envelope: new ExpenditureEnvelope(defaultLimit), responsibilityId: '' }
    envelopes.set(sessionId, entry)
    try {
      await persistEnvelope(store, sessionId, entry)
    } catch (error: unknown) {
      envelopes.delete(sessionId)
      throw error
    }
  }
  if (
    sessionId !== undefined && entry !== undefined && defaultLimit !== undefined
    && authoritativeDefault && entry.sessionCarried !== true && entry.envelope.limitTokens !== defaultLimit
  ) {
    const previous = entry.envelope
    entry = {
      ...entry,
      envelope: ExpenditureEnvelope.restore(
        defaultLimit, previous.consumed, previous.usageUnknown,
        previous.usageUnknown ? previous.isExhausted : false,
      ),
    }
    envelopes.set(sessionId, entry)
    try {
      await persistEnvelope(store, sessionId, entry)
    } catch (error: unknown) {
      envelopes.delete(sessionId)
      throw error
    }
  }
  if (entry === undefined || sessionId === undefined) {
    if (requireEnvelope) {
      throw new Error('No estimated-hard expenditure envelope is authorized for this Session; no provider call is admitted.')
    }
    yield* next()
    return
  }
  if (entry.persistenceFailed === true) {
    throw new Error('The estimated-hard expenditure enforcement state could not be persisted; no provider call is admitted.')
  }
  const meter = ctx.get('tokenMeter') as TokenMeterReader | undefined
  const session = ctx.sessions.get(SessionId(sessionId))
  const estimated = meter !== undefined && session !== undefined
    ? meter.measure(session).totalTokens
    : Math.ceil(JSON.stringify({
      messages: options.messages,
      ...(options.tools === undefined ? {} : { tools: options.tools }),
      ...(options.toolHistory === undefined ? {} : { toolHistory: options.toolHistory }),
    }).length / 4)
  let reservation: ReturnType<ExpenditureEnvelope['reserve']>
  try {
    reservation = entry.envelope.reserve(estimated, options.maxTokens ?? 0)
  } catch (error: unknown) {
    if (entry.activityId !== undefined && entry.responsibilityId !== '' && entry.statusReported !== true) {
      const targetSession = ctx.sessions.get(SessionId(sessionId))
      try {
        await ctx.homeActivityResponsibilities.recordTargetStatusReport({
          activityId: ActivityId(entry.activityId),
          responsibilityId: entry.responsibilityId as ActivityResponsibilityId,
          callerSessionId: SessionId(sessionId),
          sourceEventSeq: targetSession?.seq ?? 0,
          status: 'blocked',
          summary: `Hard-envelope admission denied: estimated ${estimated} tokens, max output ${options.maxTokens ?? 0}, consumed ${entry.envelope.consumed} of ${entry.envelope.limitTokens}; no provider call started.`,
        })
        entry.statusReported = true
      } catch (_error: unknown) {
        // The denial remains enforced even when the explanatory status cannot be recorded.
      }
    }
    observe?.({ kind: 'reservation-denied', estimated, maxTokens: options.maxTokens ?? 0 }, sessionId, entry)
    throw error
  }
  entry.pendingReservation = true
  try {
    await persistEnvelope(store, sessionId, entry)
  } catch (error: unknown) {
    entry.envelope.release(reservation)
    entry.pendingReservation = false
    entry.persistenceFailed = true
    throw error
  }
  let stream: AsyncIterable<StreamChunk>
  try {
    stream = next()
  } catch (error: unknown) {
    entry.envelope.release(reservation)
    entry.pendingReservation = false
    try {
      await persistEnvelope(store, sessionId, entry)
    } catch {
      entry.persistenceFailed = true
    }
    throw error
  }
  let usage: EnvelopeUsage | undefined
  let started = false
  try {
    for await (const chunk of stream) {
      started = true
      if (chunk.type === 'usage') usage = chunk.usage
      yield chunk
    }
  } finally {
    if (started) {
      entry.envelope.settle(reservation, usage)
      entry.pendingReservation = false
      try {
        await persistEnvelope(store, sessionId, entry)
      } catch (_error: unknown) {
        entry.persistenceFailed = true
      }
      observe?.({ kind: 'review', consumed: entry.envelope.consumed, limit: entry.envelope.limitTokens }, sessionId, entry)
      if (entry.envelope.usageUnknown) {
        observe?.({ kind: 'usage-unavailable', consumed: entry.envelope.consumed, limit: entry.envelope.limitTokens }, sessionId, entry)
      }
    } else {
      entry.envelope.release(reservation)
      entry.pendingReservation = false
      try {
        await persistEnvelope(store, sessionId, entry)
      } catch (_error: unknown) {
        entry.persistenceFailed = true
      }
    }
  }
}

/**
 * Persist the current authorization and settled state of one envelope.
 * @param store - durable envelope store receiving the record.
 * @param sessionId - Session whose envelope is being saved.
 * @param entry - current authorization and settled state.
 */
export async function persistEnvelope(store: ExpenditureEnvelopeStore, sessionId: string, entry: EnvelopeEntry): Promise<void> {
  await store.put({
    sessionId,
    responsibilityId: entry.responsibilityId || 'pending',
    limitTokens: entry.envelope.limitTokens,
    consumedTokens: entry.envelope.consumed,
    unknownUsage: entry.envelope.usageUnknown,
    exhausted: entry.envelope.isExhausted,
    ...(entry.pendingReservation === true ? { pendingReservation: true } : {}),
    ...(entry.sessionCarried === true ? { sessionCarried: true } : {}),
    updatedAt: new Date().toISOString(),
    ...(entry.coordinatorId === undefined ? {} : { coordinatorId: entry.coordinatorId }),
    ...(entry.title === undefined ? {} : { title: entry.title }),
    ...(entry.activityName === undefined ? {} : { activityName: entry.activityName }),
    ...(entry.activityId === undefined ? {} : { activityId: entry.activityId }),
    ...(entry.mandateId === undefined ? {} : { mandateId: entry.mandateId }),
    ...(entry.mandateReservationId === undefined ? {} : { mandateReservationId: entry.mandateReservationId }),
  })
}
