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
