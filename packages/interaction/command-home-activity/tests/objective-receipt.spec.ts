import { expect, it } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import { SessionId, type SessionEvent } from '@deepseek-ai/dsh-session'
import { latestObjectiveReceipt, objectiveReport, resolveTargets } from '../src/objective-dispatch.ts'

const coordinator = SessionId('coordinator')
const requestId = '12345678-1234-4234-8234-123456789abc'
const receipt = {
  activityId: 'activity', coordinatorSessionId: coordinator, coordinatorWorkspaceId: 'coordinator-workspace',
  targets: [{ title: 'Consumer', path: 'C:/Projects/Consumer', workspaceId: 'workspace', sessionId: 'target', requestId, afterSeq: 0 }],
}
const event = (type: string, seq: number, data: object): SessionEvent => ({ type, seq, data, time: 0 } as SessionEvent)
const call = event('tool/call', 1, { name: 'pursue_activity_objective', callId: 'call' })
const result = (value: unknown = receipt, callId = 'call') => event('tool/result', 2, {
  message: { source: { callId }, content: [{ type: 'text', text: 'Accepted objective prompt receipt: ' + JSON.stringify(value) }] },
})

it('requires the exact paired native receipt in the current coordinator and rejects superseded or foreign receipts', () => {
  expect(latestObjectiveReceipt([call, result()], coordinator)).toEqual(receipt)
  expect(latestObjectiveReceipt([result()], coordinator)).toBeUndefined()
  expect(latestObjectiveReceipt([call, result(receipt, 'other')], coordinator)).toBeUndefined()
  expect(latestObjectiveReceipt([call, result({ ...receipt, coordinatorSessionId: 'foreign' })], coordinator)).toBeUndefined()
  expect(latestObjectiveReceipt([call, result(), event('tool/call', 3, { name: 'pursue_activity_objective', callId: 'new' })], coordinator)).toBeUndefined()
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


it('never chooses a first root Session from an ambiguous Workspace and excludes child, foreign and coordinator Sessions', async () => {
  const path = 'C:/Projects/Consumer'
  const target = SessionId('target')
  const other = SessionId('other')
  const child = SessionId('child')
  const foreign = SessionId('foreign')
  const rows = [{ id: 'workspace', title: 'Consumer', path, sessionIds: [child, coordinator, foreign, target] }]
  const headers = new Map([
    [target, { id: target, cwd: path }],
    [other, { id: other, cwd: path }],
    [child, { id: child, cwd: path, origin: 'subagent' }],
    [foreign, { id: foreign, cwd: 'C:/Other' }],
    [coordinator, { id: coordinator, cwd: path }],
  ])
  const ctx = {
    workspaceRegistry: { list: () => rows },
    agents: { get: () => undefined },
    sessionPersistence: { stat: async (id: string) => ({ header: headers.get(SessionId(id)) }) },
  } as unknown as Context
  await expect(resolveTargets(ctx, [path], coordinator)).resolves.toEqual([
    { title: 'Consumer', path, workspaceId: 'workspace', sessionId: target },
  ])
  rows[0]!.sessionIds.push(other)
  await expect(resolveTargets(ctx, [path], coordinator)).rejects.toThrow('multiple root Sessions')
  rows.push({ ...rows[0]!, id: 'duplicate' })
  await expect(resolveTargets(ctx, [path], coordinator)).rejects.toThrow('ambiguous')
})
