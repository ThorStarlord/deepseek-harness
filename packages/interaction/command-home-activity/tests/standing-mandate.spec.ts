import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { StandingMandateError, StandingMandateStore, type StandingMandateRecord, type StandingMandateReservationRecord } from '../src/standing-mandate.ts'

const NOW = new Date('2026-12-15T16:00:00.000Z')
const EXPIRES = '2026-12-15T18:00:00.000Z'
const ACTIVITY = '10000000-0000-4000-8000-000000000001'
const WORKSPACE = '20000000-0000-4000-8000-000000000002'
const SUPERVISOR = 'session-supervisor'
const TARGET = 'session-target'

function harness() {
  const mandates = new Map<string, StandingMandateRecord>()
  const reservations = new Map<string, StandingMandateReservationRecord>()
  let opens = 0
  const ctx = {
    storageDomain: {
      async open() {
        opens += 1
        return {
          table: (name: string) => name === 'mandates'
            ? {
              get: (key: string) => mandates.get(key),
              put: (key: string, value: StandingMandateRecord) => { mandates.set(key, value) },
              delete: (key: string) => { mandates.delete(key) },
              entries: () => [...mandates.entries()],
            }
            : {
              get: (key: string) => reservations.get(key),
              put: (key: string, value: StandingMandateReservationRecord) => { reservations.set(key, value) },
              delete: (key: string) => { reservations.delete(key) },
              entries: () => [...reservations.entries()],
            },
          async close() {},
        }
      },
    },
  }
  return { store: new StandingMandateStore(ctx as never), mandates, reservations, opens: () => opens, ctx }
}

function issue(store: StandingMandateStore, allocationTokens = 1_000) {
  return store.create({
    activityId: ACTIVITY,
    label: 'Bounded supervision',
    supervisorSessionId: SUPERVISOR,
    workspaceIds: [WORKSPACE],
    targetSessionIds: [TARGET],
    allowedChangeKinds: ['read-only', 'analysis'],
    allocationTokens,
    expiresAt: EXPIRES,
  }, NOW)
}

describe('StandingMandateStore', () => {
  it('issues one active mandate per Activity and lists its bounded terms', async () => {
    const test = harness()
    const mandate = await issue(test.store)
    expect(mandate).toMatchObject({
      activityId: ACTIVITY,
      supervisorSessionId: SUPERVISOR,
      workspaceIds: [WORKSPACE],
      targetSessionIds: [TARGET],
      allowedChangeKinds: ['read-only', 'analysis'],
      allocationTokens: 1_000,
      principal: { kind: 'owner' },
    })
    const summary = await test.store.get(mandate.id, NOW)
    expect(summary).toMatchObject({ availableTokens: 1_000, reservedTokens: 0, settledTokens: 0, active: true })
    await expect(issue(test.store)).rejects.toMatchObject({ code: 'duplicate-active' })
  })

  it('serializes concurrent reservations so cumulative allocation cannot be oversubscribed', async () => {
    const test = harness()
    const mandate = await issue(test.store, 100)
    const results = await Promise.allSettled([
      test.store.reserve({ mandateId: mandate.id, targetSessionId: TARGET, amountTokens: 60 }, NOW),
      test.store.reserve({ mandateId: mandate.id, targetSessionId: TARGET, amountTokens: 60 }, NOW),
    ])
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1)
    const rejected = results.find(result => result.status === 'rejected')
    expect(rejected?.status === 'rejected' ? rejected.reason : undefined).toBeInstanceOf(StandingMandateError)
    expect((await test.store.get(mandate.id, NOW))?.availableTokens).toBe(40)
  })

  it('persists reservations across a new store instance and settles once', async () => {
    const test = harness()
    const mandate = await issue(test.store, 500)
    const reservation = await test.store.reserve({ mandateId: mandate.id, targetSessionId: TARGET, amountTokens: 300 }, NOW)
    const reopened = new StandingMandateStore(test.ctx as never)
    expect((await reopened.get(mandate.id, NOW))?.reservedTokens).toBe(300)
    await test.store.settleReservation(reservation.id, { consumedTokens: 210, unknownUsage: false }, NOW)
    await test.store.settleReservation(reservation.id, { consumedTokens: 999, unknownUsage: true }, NOW)
    const settled = await test.store.get(mandate.id, NOW)
    expect(settled).toMatchObject({ reservedTokens: 0, settledTokens: 210, availableTokens: 290, unknownUsage: false, active: true })
  })

  it('rejects new reservations after revocation but still permits settlement', async () => {
    const test = harness()
    const mandate = await issue(test.store, 500)
    const first = await test.store.reserve({ mandateId: mandate.id, targetSessionId: TARGET, amountTokens: 200 }, NOW)
    await test.store.revoke(mandate.id, NOW)
    await expect(test.store.reserve({ mandateId: mandate.id, targetSessionId: TARGET, amountTokens: 10 }, NOW)).rejects.toMatchObject({ code: 'inactive' })
    await test.store.settleReservation(first.id, { consumedTokens: 50, unknownUsage: false }, NOW)
    const summary = await test.store.get(mandate.id, NOW)
    expect(summary).toMatchObject({ active: false, settledTokens: 50, availableTokens: 450 })
    expect(summary?.mandate.revokedAt).toBe(NOW.toISOString())
  })

  it('refuses expired mandates and unknown-usage mandates', async () => {
    const test = harness()
    const expired = await issue(test.store, 100)
    await expect(test.store.reserve({ mandateId: expired.id, targetSessionId: TARGET, amountTokens: 10 }, new Date('2026-12-15T19:00:00.000Z'))).rejects.toMatchObject({ code: 'inactive' })
    const expiringSummary = await test.store.get(expired.id, new Date('2026-12-15T19:00:00.000Z'))
    expect(expiringSummary?.active).toBe(false)
    await test.store.revoke(expired.id, new Date('2026-12-15T19:00:00.000Z'))

    const fresh = await issue(test.store, 100)
    const reservation = await test.store.reserve({ mandateId: fresh.id, targetSessionId: TARGET, amountTokens: 20 }, new Date('2026-12-15T17:00:00.000Z'))
    await test.store.settleReservation(reservation.id, { consumedTokens: 20, unknownUsage: true }, new Date('2026-12-15T17:00:00.000Z'))
    await expect(test.store.reserve({ mandateId: fresh.id, targetSessionId: TARGET, amountTokens: 1 }, new Date('2026-12-15T17:00:00.000Z'))).rejects.toMatchObject({ code: 'unknown-usage' })
    expect((await test.store.get(fresh.id, new Date('2026-12-15T17:00:00.000Z')))?.active).toBe(false)
  })

  it('rejects oversubscription and unknown reservations with actionable errors', async () => {
    const test = harness()
    const mandate = await issue(test.store, 100)
    await expect(test.store.reserve({ mandateId: mandate.id, targetSessionId: TARGET, amountTokens: 101 }, NOW)).rejects.toMatchObject({ code: 'oversubscribed' })
    await expect(test.store.reserve({ mandateId: mandate.id, targetSessionId: 'session-outside', amountTokens: 1 }, NOW)).rejects.toMatchObject({ code: 'invalid-input' })
    await expect(test.store.settleReservation('30000000-0000-4000-8000-000000000003', { consumedTokens: 1, unknownUsage: false }, NOW)).rejects.toMatchObject({ code: 'unknown-reservation' })
    await expect(test.store.revoke('40000000-0000-4000-8000-000000000005', NOW)).rejects.toMatchObject({ code: 'unknown-mandate' })
  })

  it('links a reservation once and refuses conflicting responsibility attribution', async () => {
    const test = harness()
    const mandate = await issue(test.store, 100)
    const reservation = await test.store.reserve({ mandateId: mandate.id, targetSessionId: TARGET, amountTokens: 20 }, NOW)
    expect((await test.store.linkReservation(reservation.id, 'responsibility-a'))?.responsibilityId).toBe('responsibility-a')
    expect((await test.store.linkReservation(reservation.id, 'responsibility-a'))?.responsibilityId).toBe('responsibility-a')
    await expect(test.store.linkReservation(reservation.id, 'responsibility-b')).rejects.toMatchObject({ code: 'invalid-input' })
  })

  it('enforces one exclusive-owner Host lock and recovers a stale owner lock', async () => {
    const test = harness()
    const root = mkdtempSync(join(tmpdir(), 'dsh-standing-mandate-lock-'))
    const lockPath = join(root, 'standing-mandate-host.lock')
    const first = new StandingMandateStore(test.ctx as never, { exclusiveOwnerLockPath: lockPath })
    try {
      expect(() => new StandingMandateStore(test.ctx as never, { exclusiveOwnerLockPath: lockPath })).toThrow(/Another DSH Host/)
      await first.close()
      expect(() => readFileSync(lockPath, 'utf8')).toThrow()
      writeFileSync(lockPath, JSON.stringify({ pid: 4_000_000, token: 'stale' }), 'utf8')
      const recovered = new StandingMandateStore(test.ctx as never, { exclusiveOwnerLockPath: lockPath })
      expect((JSON.parse(readFileSync(lockPath, 'utf8')) as { pid: number }).pid).toBe(process.pid)
      await recovered.close()
    } finally {
      await first.close()
      rmSync(root, { recursive: true, force: true })
    }
  })
})
