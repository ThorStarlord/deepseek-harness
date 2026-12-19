/** Local rc.4 Session-creation helper for home-activity tests. @module */
import type { Context } from '@deepseek-ai/cordis'
import { createLiveSession, type LiveSessionOptions } from '@deepseek-ai/dsh-agent-loop-testkit'
import type { SessionId } from '@deepseek-ai/dsh-session'

/** Create and publish a live Session on `ctx`; needs `MemorySessionDataService` mounted beside `SessionStore`. */
export function createTestSession(
  ctx: Context,
  id: SessionId,
  options?: Omit<LiveSessionOptions, 'id'>,
): ReturnType<typeof createLiveSession> {
  return createLiveSession(ctx, { id, ...options })
}
