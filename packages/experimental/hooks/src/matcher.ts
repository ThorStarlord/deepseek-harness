import type { HookEventContext, HookRule } from './types.ts'

function normalizePath(value: string): string {
  return value.replace(/\\/g, '/').replace(/^\.\//, '')
}

/**
 * Check whether a {@link HookRule} matches the given {@link HookEventContext}.
 * @param rule - declarative hook rule.
 * @param eventCtx - runtime event context.
 * @returns `true` when the rule is enabled, targets the event, and satisfies all match criteria.
 */
export function matchesHookRule(rule: HookRule, eventCtx: HookEventContext): boolean {
  if (!rule.enabled || rule.on !== eventCtx.event) return false
  if (eventCtx.event === 'schedule') return eventCtx.scheduleRuleId === rule.id
  const { match } = rule

  if (match.tool !== undefined) {
    if (!eventCtx.toolName || !match.tool.includes(eventCtx.toolName)) return false
  }

  if (match.pathPrefix !== undefined) {
    const prefix = normalizePath(match.pathPrefix)
    const paths = eventCtx.toolPaths ?? []
    const matched = paths.some((p) => {
      const normalized = normalizePath(p)
      return normalized.startsWith(prefix) || normalized.includes(`/${prefix}`)
    })
    if (!matched) return false
  }

  if (match.succeeded !== undefined) {
    if (eventCtx.succeeded !== match.succeeded) return false
  }

  if (match.minPriorFailuresInTurn !== undefined) {
    if ((eventCtx.priorFailuresInTurn ?? 0) < match.minPriorFailuresInTurn) return false
  }

  if (match.userMessagePattern !== undefined) {
    if (!eventCtx.latestUserMessage || !match.userMessagePattern.test(eventCtx.latestUserMessage)) {
      return false
    }
  }

  return true
}

/**
 * In-memory per-session guard tracking turn failure counts, per-turn/per-session
 * deduplication, cooldown timestamps, and per-turn firing caps.
 */
export class HookExecutionTracker {
  readonly #turnFired = new Map<string, Set<string>>()
  readonly #turnCount = new Map<string, number>()
  readonly #sessionFired = new Map<string, Set<string>>()
  readonly #lastFiredAt = new Map<string, number>()
  readonly #turnFailures = new Map<string, number>()

  /**
   * Record a tool execution outcome for a `(sessionId, turn)` pair and return
   * the number of failures that had occurred *before* this execution.
   * @param sessionId - session identifier.
   * @param turn - turn number.
   * @param succeeded - whether the current tool call succeeded.
   * @returns prior failure count in this turn.
   */
  recordToolOutcome(sessionId: string, turn: number, succeeded: boolean): number {
    const key = `${sessionId}:${turn}`
    const prior = this.#turnFailures.get(key) ?? 0
    if (!succeeded) {
      this.#turnFailures.set(key, prior + 1)
    }
    return prior
  }

  /**
   * Check whether a rule is allowed to fire under `oncePerTurn`, `oncePerSession`,
   * `cooldownMs`, and `maxHooksPerTurn`.
   * @param sessionId - session identifier.
   * @param turn - turn number.
   * @param rule - candidate rule.
   * @param maxHooksPerTurn - configured per-turn cap.
   * @param nowMs - current timestamp in milliseconds.
   * @returns `true` if the rule may fire.
   */
  canFire(
    sessionId: string,
    turn: number,
    rule: HookRule,
    maxHooksPerTurn: number,
    nowMs: number = Date.now(),
  ): boolean {
    const turnKey = `${sessionId}:${turn}`
    if ((this.#turnCount.get(turnKey) ?? 0) >= maxHooksPerTurn) return false
    if (rule.oncePerTurn && this.#turnFired.get(turnKey)?.has(rule.id)) return false
    if (rule.oncePerSession && this.#sessionFired.get(sessionId)?.has(rule.id)) return false
    if (rule.cooldownMs !== undefined) {
      const last = this.#lastFiredAt.get(`${sessionId}:${rule.id}`)
      if (last !== undefined && nowMs - last < rule.cooldownMs) return false
    }
    return true
  }

  /**
   * Record that a rule has fired for `(sessionId, turn)`.
   * @param sessionId - session identifier.
   * @param turn - turn number.
   * @param ruleId - fired rule id.
   * @param nowMs - current timestamp in milliseconds.
   */
  markFired(sessionId: string, turn: number, ruleId: string, nowMs: number = Date.now()): void {
    const turnKey = `${sessionId}:${turn}`
    let turnSet = this.#turnFired.get(turnKey)
    if (!turnSet) {
      turnSet = new Set()
      this.#turnFired.set(turnKey, turnSet)
    }
    turnSet.add(ruleId)
    this.#turnCount.set(turnKey, (this.#turnCount.get(turnKey) ?? 0) + 1)

    let sessionSet = this.#sessionFired.get(sessionId)
    if (!sessionSet) {
      sessionSet = new Set()
      this.#sessionFired.set(sessionId, sessionSet)
    }
    sessionSet.add(ruleId)
    this.#lastFiredAt.set(`${sessionId}:${ruleId}`, nowMs)
  }

  /**
   * Clear all tracked state for a disposed session.
   * @param sessionId - session identifier to evict.
   */
  clearSession(sessionId: string): void {
    this.#sessionFired.delete(sessionId)
    const prefix = `${sessionId}:`
    for (const key of this.#turnFired.keys()) {
      if (key.startsWith(prefix)) this.#turnFired.delete(key)
    }
    for (const key of this.#turnCount.keys()) {
      if (key.startsWith(prefix)) this.#turnCount.delete(key)
    }
    for (const key of this.#lastFiredAt.keys()) {
      if (key.startsWith(prefix)) this.#lastFiredAt.delete(key)
    }
    for (const key of this.#turnFailures.keys()) {
      if (key.startsWith(prefix)) this.#turnFailures.delete(key)
    }
  }
}
