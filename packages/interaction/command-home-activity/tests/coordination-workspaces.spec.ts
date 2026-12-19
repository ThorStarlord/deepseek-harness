import { expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { SessionId } from '@deepseek-ai/dsh-session'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { registerActivityCoordinationWorkspacesTool } from '../src/coordination-workspaces.ts'

const caller = SessionId('caller')
const other = SessionId('other')
const child = SessionId('child')
const missing = SessionId('missing')

interface FixtureOptions {
  readonly workspaces?: readonly { title: string; path: string; sessionIds: readonly SessionId[] }[]
  readonly live?: readonly SessionId[]
  readonly stored?: readonly SessionId[]
  readonly failFor?: readonly SessionId[]
  readonly child?: readonly SessionId[]
  readonly archived?: readonly SessionId[]
}

/** A live Agent stand-in whose identity is stable, because the tool requires the exact registered instance. */
interface StubAgent {
  readonly id: SessionId
  readonly session: { readonly id: SessionId; readonly header: { readonly id: SessionId; readonly cwd?: string; readonly origin?: 'subagent' } }
}

/** Mount only the tool registry and the services the discovery tool reads. */
async function fixture(options: FixtureOptions = {}) {
  const ctx = new Context()
  const registered = new Map<string, ToolDefinition>()
  ctx.provide('tools', {
    include(registry: { getAll(): readonly ToolDefinition[] }) {
      const definitions = registry.getAll()
      for (const definition of definitions) registered.set(definition.name, definition)
      return () => { for (const definition of definitions) registered.delete(definition.name) }
    },
    register(definition: ToolDefinition) {
      registered.set(definition.name, definition)
      return () => { registered.delete(definition.name) }
    },
  } as never)
  const workspaces = (options.workspaces ?? [
    { title: 'Coordinator', path: 'C:/Projects/coordinator', sessionIds: [caller] },
    { title: 'Consumer', path: 'C:/Projects/consumer', sessionIds: [other, child, missing] },
  ]).map(workspace => ({
    id: WorkspaceId(workspace.title.toLowerCase()),
    title: workspace.title,
    path: workspace.path,
    sessionIds: [...workspace.sessionIds],
  }))
  const cwdOf = (id: SessionId): string | undefined => workspaces.find(item => item.sessionIds.includes(id))?.path
  const agents = new Map<SessionId, StubAgent>()
  for (const workspace of workspaces) {
    for (const id of workspace.sessionIds) {
      if (!(options.live ?? [caller, other]).includes(id)) continue
      const origin = options.child?.includes(id) === true ? 'subagent' as const : undefined
      agents.set(id, { id, session: { id, header: { id, cwd: workspace.path, ...(origin === undefined ? {} : { origin }) } } })
    }
  }
  ctx.provide('agents', { get: (id: SessionId) => agents.get(id) } as never)
  const archivedSessionIds = [...(options.archived ?? [])]
  ctx.provide('workspaceRegistry', {
    list: () => workspaces,
    get: (id: WorkspaceId) => workspaces.find(item => item.id === id),
    archivedSessionIds,
  } as never)
  const originOf = (id: SessionId): 'subagent' | undefined => (options.child?.includes(id) === true ? 'subagent' : undefined)
  const stored = options.stored ?? workspaces.flatMap(workspace => workspace.sessionIds)
  ctx.provide('sessionPersistence', {
    stat: async (id: SessionId) => {
      if (options.failFor?.includes(id) === true) throw new Error('unreadable')
      if (!stored.includes(id)) return undefined
      const origin = originOf(id)
      return { header: { id, cwd: cwdOf(id), ...(origin === undefined ? {} : { origin }) } }
    },
  } as never)
  const dispose = registerActivityCoordinationWorkspacesTool(ctx)
  const tool = registered.get('list_coordination_workspaces')
  if (tool === undefined) throw new Error('the discovery tool was not registered')
  return {
    registered,
    dispose,
    async run(agent: unknown = agents.get(caller), signal = new AbortController().signal): Promise<string> {
      return text(await tool.execute({}, { agent, signal } as never))
    },
    /** Invoke without any agent at all, which the production check must refuse. */
    async runWithoutAgent(): Promise<string> {
      return text(await tool.execute({}, { signal: new AbortController().signal } as never))
    },
  }
}

/** Require the tool's rendered text, so a changed output schema fails this spec loudly. */
function text(value: unknown): string {
  if (typeof value !== 'string') throw new Error(`the discovery tool returned ${typeof value} instead of text`)
  return value
}

it('names the coordinator Workspace, counts root Sessions, and never prints a Session identity', async () => {
  const f = await fixture()
  const text = await f.run()
  expect(text).toContain('- Coordinator — C:/Projects/coordinator — this conversation (not a target)')
  expect(text).toContain('- Consumer — C:/Projects/consumer — 3 eligible root Sessions, 1 loaded')
  expect(text).toContain('no eligible root Session, in which case the objective route creates one')
  expect(text).toContain('call pursue_activity_objective with one bounded responsibility per Workspace')
  expect(text).not.toContain('other')
  expect(text).not.toContain('child')
  expect(text).not.toContain('missing')
  f.dispose()
  expect(f.registered.has('list_coordination_workspaces')).toBe(false)
})

it('counts only real root Sessions and marks a loaded one', async () => {
  const f = await fixture({
    workspaces: [
      { title: 'Coordinator', path: 'C:/Projects/coordinator', sessionIds: [caller] },
      { title: 'Single', path: 'C:/Projects/single', sessionIds: [other, child, missing] },
    ],
    live: [caller, other],
    stored: [other],
    child: [child],
  })
  const text = await f.run()
  expect(text).toContain('- Single — C:/Projects/single — 1 eligible root Session, loaded')
})

it('reports unreadable Workspaces instead of inventing a target count', async () => {
  const f = await fixture({ failFor: [missing] })
  const text = await f.run()
  expect(text).toContain('- Consumer — C:/Projects/consumer — Session headers unreadable')
  expect(text).not.toContain('must choose one')
})

it('refuses a child, a missing or an unregistered Agent', async () => {
  const f = await fixture({ child: [other] })
  await expect(f.run({ id: other, session: { id: other, header: { id: other, cwd: 'C:/Projects/consumer', origin: 'subagent' } } }))
    .rejects.toThrow('requires the live root DSH Agent')
  await expect(f.runWithoutAgent()).rejects.toThrow('requires the live root DSH Agent')
  await expect(f.run({ id: 'stranger', session: { id: 'stranger', header: { id: 'stranger', cwd: 'C:/x' } } }))
    .rejects.toThrow('requires the live root DSH Agent')
})

it('reports archived root Sessions separately instead of counting them as eligible', async () => {
  const f = await fixture({ archived: [other] })
  const text = await f.run()
  expect(text).toContain('- Consumer — C:/Projects/consumer — 2 eligible root Sessions, 0 loaded; 1 archived ignored')
})
