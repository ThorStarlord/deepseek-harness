import { describe, expect, it } from 'vitest'
import { governedExpenditureStream } from '../src/objective-dispatch.ts'
import type { ExpenditureEnvelopeRecord } from '../src/expenditure-store.ts'

function fakeContext() {
  return {
    get: () => undefined,
    sessions: { get: () => undefined },
  }
}

function fakeStore(initial: ExpenditureEnvelopeRecord) {
  const rows = new Map<string, ExpenditureEnvelopeRecord>()
  rows.set(initial.sessionId, initial)
  let reads = 0
  const store = {
    async get(sessionId: string) {
      reads += 1
      return rows.get(sessionId)
    },
    async put(record: ExpenditureEnvelopeRecord) {
      rows.set(record.sessionId, record)
    },
    async delete(sessionId: string) {
      rows.delete(sessionId)
    },
  }
  return { store, rows, reads: () => reads }
}

const options = {
  sessionId: 'session-envelope',
  messages: [{ role: 'user', content: [{ type: 'text', text: 'hello' }] }],
}

function stream(chunks: readonly unknown[]): AsyncIterable<never> {
  return (async function* () {
    for (const chunk of chunks) yield chunk
  })() as AsyncIterable<never>
}

async function consume(source: AsyncIterable<unknown>): Promise<void> {
  for await (const _chunk of source) { /* consume */ }
}

describe('governed expenditure restart recovery', () => {
  it('blocks a fresh request from settled state recovered after restart', async () => {
    const test = fakeStore({
      sessionId: 'session-envelope',
      responsibilityId: 'responsibility-envelope',
      limitTokens: 100,
      consumedTokens: 50,
      unknownUsage: false,
      exhausted: false,
      updatedAt: '2026-12-13T00:00:00.000Z',
    })
    let invocations = 0
    const next = () => {
      invocations += 1
      return stream([
        { type: 'usage', usage: { inputTokens: 60, outputTokens: 0 } },
        { type: 'finish', reason: { kind: 'completed' } },
      ])
    }
    await consume(governedExpenditureStream(fakeContext() as never, options as never, next, new Map(), test.store as never))
    expect(invocations).toBe(1)
    expect(test.rows.get('session-envelope')?.consumedTokens).toBe(110)

    const reopened = new Map()
    await expect(consume(governedExpenditureStream(fakeContext() as never, options as never, next, reopened as never, test.store as never)))
      .rejects.toThrow(/blocked/i)
    expect(invocations).toBe(1)
    expect(test.reads()).toBeGreaterThanOrEqual(2)
  })

  it('refuses a recovered envelope whose usage is unknown', async () => {
    const test = fakeStore({
      sessionId: 'session-envelope',
      responsibilityId: 'responsibility-envelope',
      limitTokens: 100,
      consumedTokens: 10,
      unknownUsage: true,
      exhausted: false,
      updatedAt: '2026-12-13T00:00:00.000Z',
    })
    let invocations = 0
    const next = () => {
      invocations += 1
      return stream([{ type: 'finish', reason: { kind: 'completed' } }])
    }
    await expect(consume(governedExpenditureStream(fakeContext() as never, options as never, next, new Map(), test.store as never)))
      .rejects.toThrow(/blocked/i)
    expect(invocations).toBe(0)
  })
})

it('refuses to invoke the provider when durable state cannot be read', async () => {
  const store = {
    async get() {
      throw new Error('storage unavailable')
    },
    async put() {},
    async delete() {},
  }
  let invocations = 0
  const next = () => {
    invocations += 1
    return stream([{ type: 'finish', reason: { kind: 'completed' } }])
  }
  await expect(consume(governedExpenditureStream(fakeContext() as never, options as never, next, new Map() as never, store as never)))
    .rejects.toThrow(/storage unavailable/)
  expect(invocations).toBe(0)
})

it('passes through when no durable envelope exists', async () => {
  let invocations = 0
  const store = {
    get: async () => undefined,
    put: async () => undefined,
    delete: async () => undefined,
  }
  const next = () => {
    invocations += 1
    return stream([{ type: 'finish', reason: { kind: 'completed' } }])
  }
  await consume(governedExpenditureStream(fakeContext() as never, options as never, next, new Map() as never, store as never))
  expect(invocations).toBe(1)
})

it('releases a reservation when next throws synchronously', async () => {
  const record = {
    sessionId: 'session-envelope', responsibilityId: 'responsibility-envelope',
    limitTokens: 1_000, consumedTokens: 0, unknownUsage: false, exhausted: false,
    updatedAt: '2026-12-13T00:00:00.000Z',
  }
  let writes = 0
  const records: Array<Record<string, unknown>> = []
  const store = {
    get: async () => record,
    put: async (record: Record<string, unknown>) => { writes += 1; records.push(record) },
    delete: async () => undefined,
  }
  const next = () => { throw new Error('provider unavailable') }
  await expect(consume(governedExpenditureStream(fakeContext() as never, options as never, next, new Map() as never, store as never)))
    .rejects.toThrow(/provider unavailable/)
  expect(writes).toBe(2)
  expect(records[0]?.pendingReservation).toBe(true)
  expect(records.at(-1)?.pendingReservation).toBeUndefined()
  expect(records.at(-1)?.unknownUsage).toBe(false)
})

it('releases a reservation for an empty provider stream', async () => {
  const record = {
    sessionId: 'session-envelope', responsibilityId: 'responsibility-envelope',
    limitTokens: 1_000, consumedTokens: 0, unknownUsage: false, exhausted: false,
    updatedAt: '2026-12-13T00:00:00.000Z',
  }
  const store = {
    get: async () => record,
    put: async () => undefined,
    delete: async () => undefined,
  }
  const next = () => stream([])
  await consume(governedExpenditureStream(fakeContext() as never, options as never, next, new Map() as never, store as never))
})
