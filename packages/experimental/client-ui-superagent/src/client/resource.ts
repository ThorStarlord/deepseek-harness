/** Session resource provider for the docked right-Sidebar Superagent chat tab. */
import type { ISessions, SessionReference } from '@deepseek-ai/dsh-api-session-controller/client'
import type { ResourceProvider } from '@deepseek-ai/dsh-client-resources/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { RemoteError, remoteErrorOf } from '@deepseek-ai/dsh-typert-protocol'

/** Resource prefix for the docked Superagent chat; the remainder is the encoded Session ID. */
export const SUPERAGENT_ADDRESS = 'dsh-resource://superagent/session/'

declare module '@deepseek-ai/dsh-api-session-controller/client' {
  interface SessionReferenceSourceMap {
    superagent: unknown
  }
}

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface ResourceProtocolMap {
    superagent: SessionReference
  }
}

/**
 * Build the canonical Sidebar resource address for a Superagent Session.
 * @param id - durable Superagent Session identity.
 * @returns canonical Sidebar resource address.
 */
export function superagentAddress(id: SessionId): string {
  return `${SUPERAGENT_ADDRESS}${encodeURIComponent(id)}`
}

/**
 * Parse a Superagent resource address at the input boundary.
 * @param address - candidate resource address.
 * @returns decoded Session identity, or `undefined` for malformed or foreign addresses.
 */
export function parseSuperagentAddress(address: string): SessionId | undefined {
  if (!address.startsWith(SUPERAGENT_ADDRESS)) return undefined
  const encoded = address.slice(SUPERAGENT_ADDRESS.length)
  if (encoded === '' || /[/?#]/u.test(encoded)) return undefined
  try {
    return decodeURIComponent(encoded) as SessionId
  } catch (_invalidEncoding) {
    return undefined
  }
}

/**
 * Retain the Superagent Session with its `conversation` facet while its right-Sidebar tab is mounted.
 * @param sessions - ordinary Session reference owner.
 * @returns the resource provider for `superagent` addresses.
 */
export function superagentResourceProvider(
  sessions: Pick<ISessions, 'retain'>,
): ResourceProvider<'superagent'> {
  return {
    protocol: 'superagent',
    async *open(address, { signal }) {
      const id = parseSuperagentAddress(address)
      if (id === undefined) {
        yield { ok: false, error: new RemoteError('gateway/bad-request', `superagent: invalid resource address "${address}"`, {}) }
        return
      }
      if (signal.aborted) return
      try {
        const ref = await sessions.retain(id, { source: 'superagent', facets: { conversation: true } })
        if (signal.aborted) {
          ref.release()
          return
        }
        try {
          yield { ok: true, value: ref }
          await new Promise<void>((resolve) => {
            signal.addEventListener('abort', () => { resolve() }, { once: true })
          })
        } finally {
          ref.release()
        }
      } catch (error) {
        yield {
          ok: false,
          error: remoteErrorOf(error) ?? new RemoteError(
            'gateway/internal',
            `superagent: could not retain session "${id}": ${error instanceof Error ? error.message : String(error)}`,
            {},
          ),
        }
      }
    },
  }
}
