/** Supervision of admitted objective targets: settlement notices, inactivity stalls, and token-budget notices. */
import type { SessionId } from '@deepseek-ai/dsh-session'
import { observeProgress, type ProgressClock } from './progress-clock.ts'

/** Routing facts a supervised target keeps for its coordinator. */
export interface SupervisedTarget {
  /** Coordinating root Session that receives every notice. */
  readonly coordinatorId: SessionId
  /** Target title shown in a notice. */
  readonly title: string
  /** Activity name shown in a settlement notice. */
  readonly activityName: string
}

/** Fraction of an estimated-hard envelope that triggers one coordinator review notice. */
/** Fraction of a hard envelope that triggers the supplementary review notice. */
export const EXPENDITURE_REVIEW_RATIO = 0.8

/** Minimal target observation the watchdog needs. */
export interface SupervisedTargetState {
  /** Latest native Session cursor. */
  readonly cursor: number
  /** Whether the target is running. */
  readonly running: boolean
  /** Cumulative provider-reported tokens observed for the target, when readable. */
  readonly tokens?: number
  /** Estimated-hard envelope state, when one was authorized. */
  readonly expenditure?: { readonly consumed: number; readonly limit: number }
}

/** External effects one watchdog instance depends on. */
export interface StallWatchdogOptions {
  /** Interval between observations in milliseconds. */
  readonly intervalMs: number
  /** Inactivity interval after which one stall notice is warranted. */
  readonly stallAfterMs: number
  /** Read one target's native state; rejection is treated as a transient read failure. */
  readonly readState: (sessionId: string, signal: AbortSignal) => Promise<SupervisedTargetState>
  /** Called once when a supervised target's turn ends. */
  readonly onSettle: (sessionId: string, target: SupervisedTarget) => void
  /** Called at most once per inactivity interval while a target remains running.
   * @returns True when the notice was delivered; false re-arms the next interval.
   */
  readonly onStall: (sessionId: string, target: SupervisedTarget) => boolean
  /** Called at most once when a target's consumed token total reaches its budget.
   * @returns True when the notice was delivered; false retries on the next observation.
   */
  readonly onBudget?: (sessionId: string, target: SupervisedTarget, consumedTokens: number, tokenBudget: number) => boolean
  /** Called once when an estimated-hard envelope reaches its review threshold.
   * @returns True when the notice was delivered; false retries on the next observation.
   */
  readonly onExpenditure?: (sessionId: string, target: SupervisedTarget, consumedTokens: number, limitTokens: number) => boolean
}

interface SupervisedEntry {
  readonly target: SupervisedTarget
  readonly progress: ProgressClock
  readonly tokenBudget: number | undefined
  readonly tokenBaseline: number
  budgetNotified: boolean
  expenditureNotified: boolean
  checking: boolean
}

/**
 * Track admitted targets from prompt admission until their turn ends.
 *
 * Only the newest supervision of a Session is live: replacing or settling an entry makes any
 * in-flight observation stale, so a late state read can never notify for a target that was
 * already settled or re-admitted. Stall notices are routing metadata, never completion claims.
 */
export class StallWatchdog {
  private readonly entries = new Map<string, SupervisedEntry>()
  private readonly timer: ReturnType<typeof setInterval>
  private disposed = false

  /** @param options - Observation interval, inactivity interval, and external effects. */
  constructor(private readonly options: StallWatchdogOptions) {
    this.timer = setInterval(() => { void this.tick() }, options.intervalMs)
    this.timer.unref()
  }

  /** Begin supervision at the target's current cursor.
   * @param sessionId - Exact admitted target Session.
   * @param target - Routing facts for notices.
   * @param cursor - Cursor observed when the prompt was admitted.
   * @param now - Admission time in milliseconds, the origin of the first inactivity interval.
   * @param tokenBudget - Optional cumulative provider-token budget for this responsibility.
   * @param tokenBaseline - Provider tokens already observed in the target before admission.
   */
  watch(
    sessionId: string,
    target: SupervisedTarget,
    cursor: number,
    now = Date.now(),
    tokenBudget?: number,
    tokenBaseline = 0,
  ): void {
    if (this.disposed) return
    this.entries.set(sessionId, {
      target,
      progress: { cursor, lastProgressAt: now, notified: false },
      tokenBudget,
      tokenBaseline,
      budgetNotified: false,
      expenditureNotified: false,
      checking: false,
    })
  }

  /** Mark the 80% review notice as already emitted by an event-driven observation.
   * @param sessionId - Target Session whose notice was emitted.
   */
  noteExpenditureNotified(sessionId: string): void {
    const entry = this.entries.get(sessionId)
    if (entry !== undefined) entry.expenditureNotified = true
  }

  /** Stop supervising one target; a later turn end is not a settlement for it.
   * @param sessionId - Target Session to forget.
   * @returns True when a settlement notice was emitted.
   */
  settle(sessionId: string): boolean {
    const entry = this.entries.get(sessionId)
    if (entry === undefined) return false
    this.entries.delete(sessionId)
    this.options.onSettle(sessionId, entry.target)
    return true
  }

  /** Forget one target without emitting a settlement notice, for an admission that failed.
   * @param sessionId - Target Session whose supervision must end silently.
   */
  retract(sessionId: string): void {
    this.entries.delete(sessionId)
  }

  /** Observe every supervised target once.
   * @param now - Observation time in milliseconds.
   * @returns Completion after every started observation settles.
   */
  async tick(now = Date.now()): Promise<void> {
    const started: Promise<void>[] = []
    for (const [sessionId, entry] of this.entries) {
      if (entry.checking) continue
      entry.checking = true
      started.push(this.observe(sessionId, entry, now))
    }
    await Promise.all(started)
  }

  /** Stop observing and drop every target without emitting notices. */
  dispose(): void {
    this.disposed = true
    clearInterval(this.timer)
    this.entries.clear()
  }

  private async observe(sessionId: string, entry: SupervisedEntry, now: number): Promise<void> {
    try {
      const state = await this.options.readState(sessionId, AbortSignal.timeout(5_000))
      if (this.entries.get(sessionId) !== entry) return
      if (state.running && !entry.budgetNotified && entry.tokenBudget !== undefined && state.tokens !== undefined
        && state.tokens - entry.tokenBaseline >= entry.tokenBudget) {
        const onBudget = this.options.onBudget
        if (onBudget === undefined) {
          entry.budgetNotified = true
        } else if (onBudget(sessionId, entry.target, state.tokens - entry.tokenBaseline, entry.tokenBudget)) {
          entry.budgetNotified = true
          return
        }
      }
      if (state.running && !entry.expenditureNotified && state.expenditure !== undefined
        && state.expenditure.limit > 0 && state.expenditure.consumed / state.expenditure.limit >= EXPENDITURE_REVIEW_RATIO) {
        const onExpenditure = this.options.onExpenditure
        if (onExpenditure === undefined) {
          entry.expenditureNotified = true
        } else if (onExpenditure(sessionId, entry.target, state.expenditure.consumed, state.expenditure.limit)) {
          entry.expenditureNotified = true
          return
        }
      }
      if (!observeProgress(entry.progress, state.cursor, state.running, now, this.options.stallAfterMs)) return
      if (!this.options.onStall(sessionId, entry.target)) entry.progress.notified = false
    } catch (_error: unknown) {
      // A transient state read failure is not a stall claim; the next interval retries.
    } finally {
      entry.checking = false
    }
  }
}
