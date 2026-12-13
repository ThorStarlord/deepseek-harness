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
    expect(test.opens()).toBe(1)
  })

  it('reuses one domain open for later writes and deletes', async () => {
    const test = storeHarness()
    await test.store.put(record)
    await test.store.delete('session-test')
    expect(await test.store.get('session-test')).toBeUndefined()
    expect(test.opens()).toBe(1)
  })
})
