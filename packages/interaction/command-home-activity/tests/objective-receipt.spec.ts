import { expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { SessionId, type SessionEvent } from '@deepseek-ai/dsh-session'
import { latestObjectiveReceipt, locateReceiptTarget, objectiveReceipts, objectiveReport, objectiveReportDetail, receiptTargetsFor, resolveTargets } from '../src/objective-dispatch.ts'

const coordinator = SessionId('coordinator')
const requestId = '12345678-1234-4234-8234-123456789abc'
const responsibilityId = '87654321-4321-4321-8321-cba987654321'
const receipt = {
  activityId: 'activity', coordinatorSessionId: coordinator, coordinatorWorkspaceId: 'coordinator-workspace',
  targets: [{
    title: 'Consumer', path: 'C:/Projects/Consumer', workspaceId: 'workspace', sessionId: 'target',
    responsibilityId, requestId, afterSeq: 0, changeKind: 'read-only', allowedPaths: [], protectedPaths: [], verification: [], baselinePathCount: 0,
  }],
}
const event = (type: string, seq: number, data: object): SessionEvent => ({ type, seq, data, time: 0 } as SessionEvent)
const call = event('tool/call', 1, { name: 'pursue_activity_objective', callId: 'call' })
const result = (value: unknown = receipt, callId = 'call') => event('tool/result', 2, {
  message: { source: { callId }, content: [{ type: 'text', text: 'Accepted objective prompt receipt: ' + JSON.stringify(value) }] },
})

it('reads a legacy receipt that still carries the removed baseline arrays', () => {
  const legacy = {
    ...receipt,
    targets: [{
      ...receipt.targets[0],
      baselineDirtyPaths: ['owner.txt'],
      baselineHashes: { 'owner.txt': 'a'.repeat(64) },
    }],
  }
  const parsed = latestObjectiveReceipt([call, result(legacy)], coordinator)
  expect(parsed?.targets[0]?.baselinePathCount).toBe(0)
  expect(parsed?.targets[0]).not.toHaveProperty('baselineDirtyPaths')
  expect(parsed?.targets[0]).not.toHaveProperty('baselineHashes')
})

it('requires the exact paired native receipt in the current coordinator', () => {
  expect(latestObjectiveReceipt([call, result()], coordinator)).toEqual(receipt)
  expect(latestObjectiveReceipt([result()], coordinator)).toBeUndefined()
  expect(latestObjectiveReceipt([call, result(receipt, 'other')], coordinator)).toBeUndefined()
  expect(latestObjectiveReceipt([call, result({ ...receipt, coordinatorSessionId: 'foreign' })], coordinator)).toBeUndefined()
})

it('keeps an older receipt usable after a later call that never returned a receipt', () => {
  const interrupted = event('tool/call', 3, { name: 'pursue_activity_objective', callId: 'new' })
  expect(latestObjectiveReceipt([call, result(), interrupted], coordinator)).toEqual(receipt)
})

it('keeps earlier admitted work collectable and resolves a repeated target to its newest receipt', () => {
  const newer = {
    ...receipt,
    activityId: 'activity-2',
    targets: [{
      ...receipt.targets[0],
      responsibilityId: '11111111-2222-4333-8444-555555555555',
      requestId: '99999999-8888-4777-8666-555555555555',
      afterSeq: 42,
    }],
  }
  const laterCall = event('tool/call', 3, { name: 'pursue_activity_objective', callId: 'call-2' })
  const laterResult = event('tool/result', 4, {
    message: { source: { callId: 'call-2' }, content: [{ type: 'text', text: 'Accepted objective prompt receipt: ' + JSON.stringify(newer) }] },
  })
  const receipts = objectiveReceipts([call, result(), laterCall, laterResult], coordinator)
  expect(receipts.map(item => item.activityId)).toEqual(['activity-2', 'activity'])
  expect(locateReceiptTarget(receipts, 'target')?.receipt.activityId).toBe('activity-2')
  expect(locateReceiptTarget(receipts, 'target')?.target.afterSeq).toBe(42)
  expect(locateReceiptTarget(receipts, 'never-dispatched')).toBeUndefined()
  expect(locateReceiptTarget([receipts[1]!], 'target')?.receipt.activityId).toBe('activity')
  // Both receipts stay addressable for a repeated target, so an unreported older one is reachable.
  expect(receiptTargetsFor(receipts, 'target').map(item => item.receipt.activityId)).toEqual(['activity-2', 'activity'])
})

it('bounds how many receipts one collection searches', () => {
  const events: SessionEvent[] = []
  for (let index = 0; index < 12; index += 1) {
    const callId = `call-${String(index)}`
    const value = {
      ...receipt,
      activityId: `activity-${String(index)}`,
      targets: [{
        ...receipt.targets[0],
        requestId: `${String(index).padStart(8, '0')}-1111-4111-8111-111111111111`,
      }],
    }
    events.push(event('tool/call', index * 2 + 1, { name: 'pursue_activity_objective', callId }))
    events.push(event('tool/result', index * 2 + 2, {
      message: { source: { callId }, content: [{ type: 'text', text: 'Accepted objective prompt receipt: ' + JSON.stringify(value) }] },
    }))
  }
  const receipts = objectiveReceipts(events, coordinator)
  expect(receipts).toHaveLength(8)
  expect(receipts[0]?.activityId).toBe('activity-11')
  expect(receipts.at(-1)?.activityId).toBe('activity-4')
})

it('reports only an exact completed request, never older or later unrelated output', () => {
  const events = [
    event('turn/start', 1, { turn: 1 }),
    event('user/message', 2, { source: { kind: 'user', rpcId: requestId } }),
    event('assistant/message', 3, { turn: 1, message: { source: { kind: 'model' }, content: [{ type: 'text', text: 'Exact result' }] } }),
    event('turn/end', 4, { turn: 1, reason: { kind: 'completed' } }),
    event('turn/start', 5, { turn: 2 }),
    event('assistant/message', 6, { turn: 2, message: { source: { kind: 'model' }, content: [{ type: 'text', text: 'Unrelated result' }] } }),
    event('turn/end', 7, { turn: 2, reason: { kind: 'completed' } }),
  ]
  const report = objectiveReport(events, requestId)
  expect(report).toContain('Exact result')
  expect(report).not.toContain('Unrelated result')
  expect(report).toContain('source events 2, 3, 4')
  expect(objectiveReport(events.slice(0, 3), requestId)).toBeUndefined()
  expect(objectiveReport(events, 'missing')).toBeUndefined()
  expect(objectiveReport([
    events[0]!, events[1]!,
    event('user/message', 3, { source: { kind: 'user', rpcId: 'different' } }),
    ...events.slice(2).map(item => ({ ...item, seq: item.seq + 1 }) as SessionEvent),
  ], requestId)).toBeUndefined()
})


it('keeps the report when the turn carries harness context snapshots', () => {
  const events = [
    event('turn/start', 1, { turn: 1 }),
    event('user/message', 2, { source: { kind: 'user', rpcId: requestId } }),
    event('user/message', 3, { source: { kind: 'runtime-context', form: 'snapshot', sections: [] } }),
    event('user/message', 4, { source: { kind: 'time-context', form: 'snapshot', sections: [] } }),
    event('assistant/message', 5, { turn: 1, message: { source: { kind: 'model' }, content: [{ type: 'text', text: 'Contextual result' }] } }),
    event('turn/end', 6, { turn: 1, reason: { kind: 'completed' } }),
  ]
  expect(objectiveReport(events, requestId)).toContain('Contextual result')
  expect(objectiveReport([
    events[0]!, events[1]!, events[2]!,
    event('user/message', 4, { source: { kind: 'user', rpcId: 'later-human-input' } }),
    ...events.slice(4).map(item => ({ ...item, seq: item.seq + 1 }) as SessionEvent),
  ], requestId)).toBeUndefined()
})


it('selects the newest idle root Session and excludes child, foreign and coordinator Sessions', async () => {
  const path = 'C:/Projects/Consumer'
  const target = SessionId('target')
  const other = SessionId('other')
  const child = SessionId('child')
  const foreign = SessionId('foreign')
  const rows = [{ id: 'workspace', title: 'Consumer', path, sessionIds: [child, coordinator, foreign, target] }]
  const headers = new Map([
    [target, { id: target, cwd: path, createdAt: 1 }],
    [other, { id: other, cwd: path, createdAt: 2 }],
    [child, { id: child, cwd: path, origin: 'subagent', createdAt: 3 }],
    [foreign, { id: foreign, cwd: 'C:/Other', createdAt: 3 }],
    [coordinator, { id: coordinator, cwd: path, createdAt: 4 }],
  ])
  const ctx = new Context()
  ctx.provide('workspaceRegistry', { list: () => rows, archivedSessionIds: [] } as never)
  ctx.provide('agents', { get: () => undefined } as never)
  ctx.provide('sessionPersistence', { stat: async (id: string) => ({ header: headers.get(SessionId(id)) }) } as never)
  await expect(resolveTargets(ctx, [path], coordinator)).resolves.toEqual([
    { title: 'Consumer', path, workspaceId: 'workspace', sessionId: target, rootSessionCount: 1, selection: 'newest', alternatives: [] },
  ])
  rows[0]!.sessionIds.push(other)
  await expect(resolveTargets(ctx, [path], coordinator)).resolves.toEqual([
    { title: 'Consumer', path, workspaceId: 'workspace', sessionId: other, rootSessionCount: 2, selection: 'newest', alternatives: [target] },
  ])
  rows.push({ ...rows[0]!, id: 'duplicate' })
  await expect(resolveTargets(ctx, [path], coordinator)).rejects.toThrow('ambiguous')
})

it('collapses an attributed report to the one safe line the durable ledger accepts', () => {
  const events = [
    event('turn/start', 1, { turn: 1 }),
    event('user/message', 2, { source: { kind: 'user', rpcId: requestId } }),
    event('assistant/message', 3, {
      turn: 1,
      message: {
        source: { kind: 'model' },
        content: [{ type: 'text', text: 'Branch main at 695766d.\n\n  Two files changed.\u200d\tHeader table follows.  ' }],
      },
    }),
    event('turn/end', 4, { turn: 1, reason: { kind: 'completed' } }),
  ]
  const detail = objectiveReportDetail(events, requestId)
  expect(detail?.ledgerSummary).toBe('Branch main at 695766d. Two files changed. Header table follows.')
  expect(detail?.sourceEventSeqs).toEqual([2, 3, 4])
  expect(detail?.ledgerSummary).not.toMatch(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u)
  const long = objectiveReportDetail([
    events[0]!, events[1]!,
    event('assistant/message', 3, { turn: 1, message: { source: { kind: 'model' }, content: [{ type: 'text', text: 'x'.repeat(5_000) }] } }),
    event('turn/end', 4, { turn: 1, reason: { kind: 'completed' } }),
  ], requestId)
  expect(Array.from(long?.ledgerSummary ?? '').length).toBe(4_000)
  expect(long?.ledgerSummary.endsWith('…')).toBe(true)
  expect(objectiveReport(events, requestId)).toContain('not independent verification')
})

it('keeps the conclusion of a long report while bounding the coordinator copy', () => {
  const head = 'HEAD-MARKER '.repeat(100)
  const tail = ' CONCLUSION-MARKER'
  const detail = objectiveReportDetail([
    event('turn/start', 1, { turn: 1 }),
    event('user/message', 2, { source: { kind: 'user', rpcId: requestId } }),
    event('assistant/message', 3, { turn: 1, message: { source: { kind: 'model' }, content: [{ type: 'text', text: head + 'x'.repeat(8_000) + tail }] } }),
    event('turn/end', 4, { turn: 1, reason: { kind: 'completed' } }),
  ], requestId)
  expect(Array.from(detail?.text ?? '').length).toBeLessThan(6_500)
  expect(detail?.text).toContain('characters omitted')
  expect(detail?.text.endsWith(tail.trim())).toBe(true)
  expect(detail?.text.startsWith('HEAD-MARKER')).toBe(true)
  expect(detail?.ledgerSummary.endsWith('…')).toBe(true)
})
