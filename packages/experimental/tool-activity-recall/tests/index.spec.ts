import { describe, expect, it } from 'vitest'
import * as ActivityRecall from '@deepseek-ai/dsh-tool-activity-recall'
import { apply } from '@deepseek-ai/dsh-tool-activity-recall'

interface FakeHit {
  header: { id: string; cwd?: string }
  bestMatch: { snippet: string }
}

interface FakeAssociations {
  get: () => { sessionIds: string[]; workspaceIds: string[] }
}

interface FakeWorkspaces {
  get: (id: string) => { path: string } | undefined
}

interface FakeSearch {
  items: FakeHit[]
  nextCursor?: string | undefined
}

interface ContextOptions {
  associations?: FakeAssociations | undefined
  workspaces?: FakeWorkspaces | undefined
  search?: (() => FakeSearch) | undefined
  config?: { maxResults?: number }
}

interface FakeTool {
  execute: (args: unknown, exec: unknown) => Promise<string>
  output: { render: (args: unknown, value: unknown) => unknown }
  presentCall?: (args: unknown) => unknown
}

function context(options: ContextOptions) {
  let tool: FakeTool | undefined
  const calls: unknown[] = []
  const ctx = {
    get: (name: string) => {
      if (name === 'homeActivityAssociations') return options.associations
      if (name === 'workspaceRegistry') return options.workspaces
      return undefined
    },
    sessionQuery: {
      searchSessions: async (request: unknown) => {
        calls.push(request)
        return options.search?.() ?? { items: [], nextCursor: undefined }
      },
    },
    tools: {
      register: (definition: FakeTool) => {
        tool = definition
        return () => {}
      },
    },
  }
  apply(ctx as never, options.config ?? { maxResults: 10 })
  if (tool === undefined) throw new Error('tool was not registered')
  return { tool, calls }
}

const signal = new AbortController().signal
const exec = {
  agent: { session: { id: 'caller' } },
  signal,
} as never

function services(overrides: Partial<ContextOptions> = {}): ContextOptions {
  return {
    associations: { get: () => ({ sessionIds: ['caller'], workspaceIds: ['w1', 'w2'] }) },
    workspaces: { get: id => ({ path: id === 'w1' ? '/repo/a' : '/repo/b' }) },
    search: () => ({
      items: [
        { header: { id: 's1', cwd: '/repo/a' }, bestMatch: { snippet: 'needle in a' } },
        { header: { id: 'caller', cwd: '/repo/a' }, bestMatch: { snippet: 'caller evidence' } },
        { header: { id: 's3', cwd: '/repo/b' }, bestMatch: { snippet: 'needle in b' } },
      ],
    }),
    ...overrides,
  }
}

describe('activity recall', () => {
  it('searches only the exact cwd roots of every Workspace linked to the Activity', async () => {
    const { tool, calls } = context(services())
    const text = await tool.execute({ activity_id: 'activity-1', query: 'needle' }, exec)
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({
      query: 'needle',
      queryMode: 'terms',
      sessionFilters: [{ kind: 'cwd', values: ['/repo/a', '/repo/b'] }],
      limit: 10,
    })
    expect(text).toContain('Activity-scoped session recall')
    expect(text).toContain('/repo/a')
    expect(text).toContain('/repo/b')
    expect(text).toContain('needle in a')
    expect(text).toContain('needle in b')
    expect(text).not.toContain('caller evidence')
  })

  it('requires explicit activity_id and never falls back to the caller workspace', async () => {
    const { tool } = context(services())
    await expect(tool.execute({ query: 'needle' }, exec)).rejects.toThrow()
    await expect(tool.execute({ activity_id: ' ', query: 'needle' }, exec))
      .rejects.toMatchObject({ code: 'ACTIVITY_RECALL_INVALID_ARGS' })
    await expect(tool.execute({ activity_id: 'activity-1', query: '' }, exec))
      .rejects.toMatchObject({ code: 'ACTIVITY_RECALL_INVALID_ARGS' })
  })

  it('rejects a caller not linked to the Activity', async () => {
    const { tool } = context(services({
      associations: { get: () => ({ sessionIds: ['other'], workspaceIds: ['w1'] }) },
      workspaces: { get: () => ({ path: '/repo/a' }) },
    }))
    await expect(tool.execute({ activity_id: 'activity-1', query: 'needle' }, exec))
      .rejects.toMatchObject({ code: 'ACTIVITY_RECALL_UNAUTHORIZED' })
  })

  it('rejects the whole scope when every linked Workspace is not independently resolvable', async () => {
    const { tool, calls } = context(services({
      workspaces: { get: id => id === 'w1' ? { path: '/repo/a' } : undefined },
    }))
    await expect(tool.execute({ activity_id: 'activity-1', query: 'needle' }, exec))
      .rejects.toMatchObject({ code: 'ACTIVITY_RECALL_UNAUTHORIZED' })
    expect(calls).toHaveLength(0)
  })

  it('fails closed when the Activity services are unavailable', async () => {
    const { tool } = context({ associations: undefined, workspaces: undefined })
    await expect(tool.execute({ activity_id: 'activity-1', query: 'needle' }, exec))
      .rejects.toMatchObject({ code: 'ACTIVITY_RECALL_UNAVAILABLE' })
  })

  it('fails closed when the Activity cannot be read, has no roots, or has no caller', async () => {
    const unavailable = context(services({ associations: { get: () => { throw new Error('missing') } } }))
    await expect(unavailable.tool.execute({ activity_id: 'activity-1', query: 'needle' }, exec))
      .rejects.toMatchObject({ code: 'ACTIVITY_RECALL_UNAUTHORIZED' })
    const noRoots = context(services({
      associations: { get: () => ({ sessionIds: ['caller'], workspaceIds: [] }) },
    }))
    await expect(noRoots.tool.execute({ activity_id: 'activity-1', query: 'needle' }, exec))
      .rejects.toMatchObject({ code: 'ACTIVITY_RECALL_UNAUTHORIZED' })
    const noAgent = context(services())
    await expect(noAgent.tool.execute({ activity_id: 'activity-1', query: 'needle' }, { signal }))
      .rejects.toMatchObject({ code: 'ACTIVITY_RECALL_CALLER_UNAVAILABLE' })
  })

  it('reports no matches, caps the result, and truncates long snippets', async () => {
    const empty = context(services({ search: () => ({ items: [], nextCursor: undefined }) }))
    expect(await empty.tool.execute({ activity_id: 'activity-1', query: 'needle' }, exec))
      .toContain('No matching prior Sessions')
    const capped = context(services({
      search: () => ({
        items: [{ header: { id: 's1', cwd: '/repo/a' }, bestMatch: { snippet: 'x'.repeat(600) } }],
        nextCursor: 'next',
      }),
    }))
    const text = await capped.tool.execute({ activity_id: 'activity-1', query: 'needle' }, exec)
    expect(text).toContain('The result limit was reached')
    expect(text).toContain(`${'x'.repeat(497)}...`)
    const noCwd = context(services({
      search: () => ({
        items: [{ header: { id: 's1' }, bestMatch: { snippet: 'no cwd hit' } }],
        nextCursor: undefined,
      }),
    }))
    expect(await noCwd.tool.execute({ activity_id: 'activity-1', query: 'needle' }, exec))
      .toContain('No matching prior Sessions')
  })

  it('deduplicates Workspace roots that resolve to the same exact cwd', async () => {
    const { tool, calls } = context(services({
      associations: { get: () => ({ sessionIds: ['caller'], workspaceIds: ['w1', 'w2'] }) },
      workspaces: { get: () => ({ path: '/repo/a' }) },
      search: () => ({ items: [], nextCursor: undefined }),
    }))
    const text = await tool.execute({ activity_id: 'activity-1', query: 'needle' }, exec)
    expect(calls[0]).toMatchObject({ sessionFilters: [{ kind: 'cwd', values: ['/repo/a'] }] })
    expect(text.match(/\/repo\/a/g)).toHaveLength(1)
  })

  it('exposes exact phrase matching as an explicit option', async () => {
    const { tool, calls } = context(services())
    await tool.execute({ activity_id: 'activity-1', query: 'Playtest baseline', exact_phrase: true }, exec)
    expect(calls[0]).toMatchObject({ queryMode: 'phrase', query: 'Playtest baseline' })
  })

  it('renders a text result and the generic search card', () => {
    const { tool } = context(services())
    expect(tool.output.render({ activity_id: 'activity-1', query: 'needle' }, 'result text'))
      .toEqual([{ type: 'text', text: 'result text' }])
    expect(tool.presentCall?.({ activity_id: 'activity-1', query: 'needle' })).toMatchObject({
      card: 'generic',
      title: 'Search Activity sessions',
      kind: 'search',
      rawInput: { activity_id: 'activity-1', query: 'needle' },
    })
  })

  it('validates result bounds and uses the default of 20', async () => {
    expect(() => {
      apply({
        get: () => undefined,
        sessionQuery: {},
        tools: { register: () => () => {} },
      } as never, { maxResults: 0 })
    }).toThrow(/maxResults/)
    const { tool, calls } = context(services({ config: {} }))
    await tool.execute({ activity_id: 'activity-1', query: 'needle' }, exec)
    expect(calls[0]).toMatchObject({ limit: 20 })
    expect(ActivityRecall.name).toBe('tool-activity-recall')
  })
})
