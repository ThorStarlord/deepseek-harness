import type { Agent } from '@deepseek-ai/dsh-agent'
import type { UserMessage } from '@deepseek-ai/dsh-llm'

/**
 * Release one settled claim-bound strategic request.
 *
 * Both strategic lifecycles keep a request in the pending map until its claiming
 * turn has ended and no save is in flight, so model tool calls stay blocked for
 * exactly as long as the request can still act.
 * @param pending - per-Session pending requests.
 * @param sessionId - Session whose request may be released.
 * @param request - the request being settled.
 * @param outstanding - whether another operation still owns the request, such as an approved coordinator call.
 */
export function releaseSettledRequest<K, R extends { readonly turnEnded: boolean; readonly saveStarted: boolean }>(
  pending: Map<K, R>,
  sessionId: K,
  request: R,
  outstanding = false,
): void {
  if (request.turnEnded && !request.saveStarted && !outstanding && pending.get(sessionId) === request) pending.delete(sessionId)
}

/** Whether one unknown value is a plain JSON object.
 * @param value - candidate parsed JSON value.
 * @returns true for a non-array object.
 */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Whether one queued message is this plugin's own strategic instruction.
 * @param message - queued user message under inspection.
 * @param prefix - instruction prefix that names the request.
 * @param requestId - pattern matching the request-id line that follows the prefix.
 * @returns true when the message carries the live request identity.
 */
export function isQueuedStrategicMessage(
  message: { readonly content: readonly { readonly type: string; readonly text?: string }[] },
  prefix: string,
  requestId: RegExp,
): boolean {
  return message.content.some(block => block.type === 'text' && typeof block.text === 'string'
    && block.text.startsWith(prefix)
    // The queued instruction is multi-line; validate only its request-id line.
    && requestId.test(block.text.slice(prefix.length).split('\n', 1).join('')))
}

/** Drop expired strategic requests that no turn or save still owns.
 *
 * A claimed request is canceled in place so its claiming turn keeps its guard;
 * an unclaimed one is removed from the inbox because nothing will ever claim it.
 * The caller decides when a canceled claimed request may also be released.
 * @param pending - per-Session pending requests.
 * @param onSettled - invoked after the sweep so drained registration can settle.
 * @param settle - caller-owned release rule for a canceled claimed request.
 */
export function sweepExpiredRequests<K, R extends {
  readonly expiresAt: number
  readonly saveStarted: boolean
  readonly saved: boolean
  readonly claimedTurn?: number | undefined
  cancelled: boolean
  readonly removeMessage: () => void
}>(
  pending: Map<K, R>,
  onSettled: () => void,
  settle: (sessionId: K, request: R) => void,
): void {
  const now = Date.now()
  for (const [sessionId, request] of pending) {
    if (request.expiresAt > now || request.saveStarted || request.saved) continue
    if (request.claimedTurn !== undefined) {
      request.cancelled = true
      settle(sessionId, request)
      continue
    }
    request.removeMessage()
    pending.delete(sessionId)
  }
  onSettled()
}

/** Remove queued strategic instructions that no pending request owns.
 *
 * A reloaded or restarted Host can hold an instruction whose guard is gone, so the
 * sweep runs at registration and on every Agent creation.
 * @param agent - live Agent whose inbox is swept.
 * @param hasRequest - whether this Session still owns a pending request.
 * @param matches - recogniser for this capability's own queued instruction.
 */
export function removeOrphanedInstructions(
  agent: Agent,
  hasRequest: boolean,
  matches: (message: UserMessage) => boolean,
): void {
  if (hasRequest) return
  for (const message of [...agent.inbox.nextStep, ...agent.inbox.nextTurn]) {
    if (matches(message)) agent.inbox.remove(message.id)
  }
}
