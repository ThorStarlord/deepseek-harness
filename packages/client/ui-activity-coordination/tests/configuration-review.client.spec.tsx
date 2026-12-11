// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { en as commonEn } from '@deepseek-ai/dsh-client-locale/src/locales/en.ts'
import { en } from '../src/client/locales.ts'
import { ConfigurationReview } from '../src/client/ConfigurationReview.tsx'
import { parsePreparedConfiguration, preparedConfiguration } from '../src/client/configuration-review.ts'

afterEach(cleanup)
const sessionId = brandString<SessionId>('coordinator')
const proposal = {
  recordType: 'activity-configuration-proposal', schemaVersion: 1, planDigest: 'sha256:' + 'a'.repeat(64),
  intent: { activityName: 'Two projects', objective: 'Compare work', projectPaths: ['C:/Projects/One'] },
  resolved: { activityName: 'Two projects', objective: 'Compare work', activityId: null, coordinatorSessionId: sessionId,
    coordinatorWorkspaceId: 'coordinator-workspace', coordinatorWorkspacePath: 'C:/Coordination',
    projects: [{ title: 'One', path: 'C:/Projects/One', workspaceId: 'workspace-one', sessionIds: ['target-session', 'second-session'] }] },
}
const line = '/activity config apply ' + JSON.stringify(proposal)
const t = makeTranslate(en, commonEn)

it('keeps the exact native proposal and refuses malformed, duplicated, oversized or foreign commands', () => {
  expect(parsePreparedConfiguration('Review\n' + line, sessionId, 5)).toMatchObject({ command: line, eventSeq: 5, activityName: 'Two projects' })
  expect(parsePreparedConfiguration(line + '\n' + line, sessionId, 5)).toBeUndefined()
  expect(parsePreparedConfiguration('/activity config apply nope', sessionId, 5)).toBeUndefined()
  expect(parsePreparedConfiguration(line + ' '.repeat(17_000), sessionId, 5)).toBeUndefined()
  expect(parsePreparedConfiguration(line, brandString<SessionId>('other'), 5)).toBeUndefined()
})

it('requires a paired successful native tool result and ignores superseded preparations', () => {
  const call = { type: 'event', event: { type: 'tool/call', seq: 4, data: { callId: 'one', name: 'configure_activity_coordination' } } }
  const result = { type: 'event', event: { type: 'tool/result', seq: 5, data: { message: {
    source: { callId: 'one' }, content: [{ type: 'text', text: line }],
  } } } }
  const next = { type: 'event', event: { type: 'tool/call', seq: 6, data: { callId: 'two', name: 'configure_activity_coordination' } } }
  const read = (entries: readonly unknown[]) => preparedConfiguration(entries as Parameters<typeof preparedConfiguration>[0], sessionId)
  expect(read([result])).toBeUndefined()
  expect(read([call, result])?.command).toBe(line)
  expect(read([call, result, next])).toBeUndefined()
  expect(read([call, {
    ...result,
    event: { ...result.event, data: { message: { ...result.event.data.message, isError: true } } },
  }])).toBeUndefined()
})

it('reviews without executing and applies once only after the explicit action', async () => {
  const review = parsePreparedConfiguration(line, sessionId, 5)!
  const apply = vi.fn(async () => ({ status: 'applied' as const, message: 'Applied.' }))
  const ui = render(<ConfigurationReview actions={{
    read: () => review,
    apply,
    sessionTitle: id => id === 'target-session' ? 'Auteur repository orientation' : undefined,
  }} busy={false} t={t} />)
  expect(apply).not.toHaveBeenCalled()
  fireEvent.click(ui.getByRole('button', { name: en['configuration.review'] }))
  await waitFor(() => expect(ui.getByText('Two projects')).toBeTruthy())
  expect(ui.getByText('Compare work')).toBeTruthy()
  expect(ui.getByText('Auteur repository orientation')).toBeTruthy()
  expect(ui.getByText(en['configuration.multipleSessions'].replace('{count}', '2'))).toBeTruthy()
  expect(ui.getByText('target-session', { exact: true })).toBeTruthy()
  expect(apply).not.toHaveBeenCalled()
  fireEvent.click(ui.getByRole('button', { name: en['configuration.apply'] }))
  await waitFor(() => expect(ui.getByText(en['configuration.applied'])).toBeTruthy())
  expect(apply).toHaveBeenCalledExactlyOnceWith(review)
  expect((ui.getByRole('button', { name: en['configuration.apply'] }) as HTMLButtonElement).disabled).toBe(true)
  fireEvent.click(ui.getByRole('button', { name: en['configuration.review'] }))
  expect((ui.getByRole('button', { name: en['configuration.apply'] }) as HTMLButtonElement).disabled).toBe(true)
  expect(apply).toHaveBeenCalledTimes(1)
})
