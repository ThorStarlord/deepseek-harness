import { describe, expect, it } from 'vitest'
import { ExpenditureEnvelopeStore, type ExpenditureEnvelopeRecord } from '../src/expenditure-store.ts'

function storeHarness() {
  const rows = new Map<string, ExpenditureEnvelopeRecord>()
  let opens = 0
  const ctx = {
    storageDomain: {
      async open() {
        opens += 1
        return {
          table: () => ({
            get: (key: string) => rows.get(key),
            put: (key: string, value: ExpenditureEnvelopeRecord) => { rows.set(key, value) },
            delete: (key: string) => { rows.delete(key) },
          }),
          async close() {},
        }
      },
    },
  }
  return { store: new ExpenditureEnvelopeStore(ctx as never), rows, opens: () => opens }
}

const record: ExpenditureEnvelopeRecord = {
  sessionId: 'session-test',
  responsibilityId: 'responsibility-test',
  limitTokens: 1_000,
  consumedTokens: 400,
  unknownUsage: false,
  exhausted: false,
  updatedAt: '2026-12-13T00:00:00.000Z',
}

describe('ExpenditureEnvelopeStore', () => {
  it('persists and reads one envelope through the shared domain', async () => {
    const test = storeHarness()
    await test.store.put(record)
    expect(await test.store.get('session-test')).toEqual(record)
    expect(test.opens()).toBe(4)
  })

  it('reopens fresh domains for later reads and writes', async () => {
    const test = storeHarness()
    await test.store.put(record)
    await test.store.delete('session-test')
    expect(await test.store.get('session-test')).toBeUndefined()
    expect(test.opens()).toBe(6)
  })
})

it('retries a failed domain open instead of memoizing the rejection', async () => {
  let attempts = 0
  const ctx = {
    storageDomain: {
      async open() {
        attempts += 1
        if (attempts === 1) throw new Error('storage unavailable')
        return {
          table: () => ({ get: () => undefined, put: () => undefined, delete: () => undefined }),
          async close() {},
        }
      },
    },
  }
  const store = new ExpenditureEnvelopeStore(ctx as never)
  await expect(store.get('session-test')).rejects.toThrow(/storage unavailable/)
  await expect(store.get('session-test')).resolves.toBeUndefined()
  expect(attempts).toBe(3)
  await store.close()
})

it('serializes writes and closes the domain', async () => {
  const test = storeHarness()
  const later = { ...record, consumedTokens: 700 }
  await Promise.all([test.store.put(record), test.store.put(later)])
  expect(await test.store.get('session-test')).toMatchObject({ consumedTokens: 700 })
  await test.store.close()
})
it('continues the write queue after one failed write', async () => {
  let writes = 0
  const ctx = {
    storageDomain: {
      async open() {
        return {
          table: () => ({
            get: () => undefined,
            put: () => { writes += 1; if (writes === 1) throw new Error('write failed') },
            delete: () => undefined,
          }),
          async close() {},
        }
      },
    },
  }
  const store = new ExpenditureEnvelopeStore(ctx as never)
  await expect(store.put(record)).rejects.toThrow(/write failed/)
  await store.put(record)
  expect(writes).toBe(2)
  await store.close()
})

it('sees a later write from another store instance on the next read', async () => {
  const rows = new Map<string, ExpenditureEnvelopeRecord>()
  const ctx = {
    storageDomain: {
      async open() {
        const snapshot = new Map(rows)
        return {
          table: () => ({
            get: (key: string) => snapshot.get(key),
            put: (key: string, value: ExpenditureEnvelopeRecord) => { snapshot.set(key, value); rows.set(key, value) },
            delete: (key: string) => { snapshot.delete(key); rows.delete(key) },
          }),
          async close() {},
        }
      },
    },
  }
  const first = new ExpenditureEnvelopeStore(ctx as never)
  const second = new ExpenditureEnvelopeStore(ctx as never)
  await first.put(record)
  expect((await first.get('session-test'))?.consumedTokens).toBe(400)
  await second.put({ ...record, consumedTokens: 700, updatedAt: '2026-12-13T00:00:01.000Z' })
  expect((await first.get('session-test'))?.consumedTokens).toBe(700)
})
