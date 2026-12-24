import { expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { SessionId } from '@deepseek-ai/dsh-session'
import { registerActivityCoordinationSetupTool } from '../src/coordination-setup.ts'

const callerSession = SessionId('session-coordinator')
const projectSession = SessionId('session-project')

function harness() {
  const ctx = new Context()
  const workspaces = new Map<string, { id: string; title: string; path: string; sessionIds: SessionId[] }>()
  workspaces.set('ws-coordinator', { id: 'ws-coordinator', title: 'coordination', path: 'H:\\Coord', sessionIds: [callerSession] })
  workspaces.set('ws-project', { id: 'ws-project', title: 'Auteur', path: 'H:\\Projects\\Auteur', sessionIds: [projectSession] })
  const activities = new Map<string, unknown>()
  const links = new Map<string, { workspaceIds: string[]; sessionIds: string[] }>()
  let next = 0
  const tools = new Map<string, ToolDefinition>()
  ctx.provide('workspaceRegistry', {
    list: () => [...workspaces.values()],
    get: (id: string) => workspaces.get(id),
    create: async (path: string, title?: string) => {
      const workspace = { id: `ws-created-${++next}`, title: title ?? 'created', path, sessionIds: [] as SessionId[] }
      workspaces.set(workspace.id, workspace)
      return workspace
    },
  } as never)
  ctx.provide('homeActivities', {
    list: () => [...activities.values()],
    create: async (request: { name: string; objective: string; boundaries: unknown }) => {
      const activity = { id: `activity-${++next}`, createdAt: '2026-12-04T00:00:00.000Z', ...request }
      activities.set(activity.id, activity)
      return activity
    },
  } as never)
  ctx.provide('homeActivityAssociations', {
    get: (id: string) => links.get(id) ?? { workspaceIds: [], sessionIds: [] },
    linkWorkspace: async (id: string, workspaceId: string) => {
      const row = links.get(id) ?? { workspaceIds: [], sessionIds: [] }
      const added = !row.workspaceIds.includes(workspaceId)
      if (added) row.workspaceIds.push(workspaceId)
      links.set(id, row)
      return added
    },
    linkSession: async (id: string, sessionId: SessionId) => {
      const row = links.get(id) ?? { workspaceIds: [], sessionIds: [] }
      const added = !row.sessionIds.includes(String(sessionId))
      if (added) row.sessionIds.push(String(sessionId))
      links.set(id, row)
      return added
    },
  } as never)
  const agent = { id: callerSession, session: { id: callerSession, header: { origin: undefined } } }
  ctx.provide('agents', { get: (id: string) => (id === String(callerSession) ? agent : undefined) } as never)
  ctx.provide('tools', {
    include(registry: { getAll(): readonly ToolDefinition[] }) {
      const definitions = registry.getAll()
      for (const definition of definitions) tools.set(definition.name, definition)
      return () => { for (const definition of definitions) tools.delete(definition.name) }
    },
    register: (definition: ToolDefinition) => {
      tools.set(definition.name, definition)
      return () => tools.delete(definition.name)
    },
  } as never)
  registerActivityCoordinationSetupTool(ctx)
  const tool = tools.get('configure_activity_coordination')
  if (tool?.execute === undefined) throw new Error('setup tool was not registered')
  const run = async (args: Record<string, unknown>, subject: unknown = agent): Promise<string> => await tool.execute(args, {
    token: Symbol() as never,
    callId: 'call-1',
    rootCallId: 'call-1',
    name: 'configure_activity_coordination',
    arguments: args,
    agent: subject as never,
    signal: new AbortController().signal,
    deferContext() {},
    concludeTurn() {},
  } as never) as string
  return { run, workspaces, activities, links, agent, ctx }
}

const projects = [{ path: 'H:\\Projects\\Auteur' }, { path: 'H:\\Projects\\Unregistered' }]

it('prepares a reviewable proposal without writing, without asking, and without an approval service', async () => {
  const test = harness()
  const text = await test.run({ activityName: 'Auteur × Sensemaking Skills', objective: 'Coordinate both.', projects })
  expect(text).toContain('Coordination configuration proposal')
  expect(text).toContain('workspace will be registered on apply')
  expect(text).toContain('1 stored Session(s) will be linked')
  expect(text).toContain('/activity config apply ')
  expect(text).toContain('Nothing has been written')
  expect(test.activities.size).toBe(0)
  expect(test.workspaces.size).toBe(2)
  expect(test.links.size).toBe(0)
})

it('proposes creating the Activity when no existing Activity carries the exact name', async () => {
  const test = harness()
  const text = await test.run({ activityName: 'Auteur × Sensemaking Skills', objective: 'Coordinate both.', projects })
  expect(text).toContain('will be created on apply')
  const proposalLine = text.split('\n').find(line => line.startsWith('/activity config apply ')) ?? ''
  const proposal = JSON.parse(proposalLine.slice('/activity config apply '.length)) as { resolved: { activityId: string | null } }
  expect(proposal.resolved.activityId).toBeNull()
})

it('refuses a caller that the Agent registry does not own', async () => {
  const test = harness()
  const stranger = { id: callerSession, session: { id: callerSession, header: { origin: undefined } } }
  await expect(test.run({ activityName: 'X', objective: 'Y.', projects }, stranger)).rejects.toThrow('live root DSH Agent')
})

it('reports the missing coordinator Workspace instead of failing silently', async () => {
  const test = harness()
  test.workspaces.get('ws-coordinator')?.sessionIds.splice(0, 1)
  await expect(test.run({ activityName: 'X', objective: 'Y.', projects })).rejects.toThrow('not connected to a registered Workspace')
})
