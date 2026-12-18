import assert from 'node:assert/strict'
import test from 'node:test'
import { apply } from '../activity-recall.mjs'

function context({ associations, workspaces, search }) {
  let tool
  const calls = []
  const ctx = {
    get: (name) => {
      if (name === 'homeActivityAssociations') return associations
      if (name === 'workspaceRegistry') return workspaces
      return undefined
    },
    sessionQuery: {
      searchSessions: async (request) => {
        calls.push(request)
        return search?.(request) ?? { items: [], nextCursor: undefined }
      },
    },
    tools: {
      register: (definition) => {
        tool = definition
        return () => {}
      },
    },
  }
  apply(ctx, { maxResults: 10 })
  return { tool, calls }
}

const exec = {
  agent: { session: { id: 'caller' } },
  signal: new AbortController().signal,
}

test('searches only the exact cwd roots of every Workspace linked to the Activity', async () => {
  const associations = {
    get: () => ({
      sessionIds: ['caller'],
      workspaceIds: ['w1', 'w2'],
    }),
  }
  const workspaces = {
    get: (id) => ({ id, path: id === 'w1' ? '/repo/a' : '/repo/b' }),
  }
  const search = () => ({
    items: [
      { header: { id: 's1', cwd: '/repo/a' }, bestMatch: { snippet: 'needle in a' } },
      { header: { id: 'caller', cwd: '/repo/a' }, bestMatch: { snippet: 'caller evidence' } },
      { header: { id: 's3', cwd: '/repo/b' }, bestMatch: { snippet: 'needle in b' } },
    ],
    nextCursor: undefined,
  })
  const { tool, calls } = context({ associations, workspaces, search })
  const text = await tool.execute({ activity_id: 'activity-1', query: 'needle' }, exec)
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0].sessionFilters, [{ kind: 'cwd', values: ['/repo/a', '/repo/b'] }])
  assert.equal(calls[0].limit, 10)
  assert.match(text, /Activity-scoped session recall/)
  assert.match(text, /\/repo\/a/)
  assert.match(text, /\/repo\/b/)
  assert.match(text, /needle in a/)
  assert.match(text, /needle in b/)
  assert.doesNotMatch(text, /caller evidence/)
})

test('requires explicit activity_id and never falls back to the caller workspace', async () => {
  const { tool } = context({ associations: { get: () => ({ sessionIds: ['caller'], workspaceIds: ['w1'] }) },
    workspaces: { get: () => ({ path: '/repo/a' }) } })
  await assert.rejects(() => tool.execute({ query: 'needle' }, exec))
})

test('rejects a caller not linked to the Activity', async () => {
  const { tool } = context({
    associations: { get: () => ({ sessionIds: ['other'], workspaceIds: ['w1'] }) },
    workspaces: { get: () => ({ path: '/repo/a' }) },
  })
  await assert.rejects(
    () => tool.execute({ activity_id: 'activity-1', query: 'needle' }, exec),
    (error) => error.code === 'ACTIVITY_RECALL_UNAUTHORIZED',
  )
})

test('rejects the whole scope when every linked Workspace is not independently resolvable', async () => {
  const { tool, calls } = context({
    associations: { get: () => ({ sessionIds: ['caller'], workspaceIds: ['w1', 'w2'] }) },
    workspaces: { get: (id) => id === 'w1' ? { path: '/repo/a' } : undefined },
  })
  await assert.rejects(
    () => tool.execute({ activity_id: 'activity-1', query: 'needle' }, exec),
    (error) => error.code === 'ACTIVITY_RECALL_UNAUTHORIZED',
  )
  assert.equal(calls.length, 0)
})

test('fails closed when the Activity services are unavailable', async () => {
  const { tool } = context({ associations: undefined, workspaces: undefined })
  await assert.rejects(
    () => tool.execute({ activity_id: 'activity-1', query: 'needle' }, exec),
    (error) => error.code === 'ACTIVITY_RECALL_UNAVAILABLE',
  )
})
