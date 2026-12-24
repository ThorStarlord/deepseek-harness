import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { SessionId } from '@deepseek-ai/dsh-session'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import Storage from '@deepseek-ai/dsh-storage'
import * as StorageJson from '@deepseek-ai/dsh-storage-json'
import * as StorageDomain from '@deepseek-ai/dsh-storage-domain'
import HomeActivityService from '@deepseek-ai/dsh-home-activity'
import HomeActivityAssociationService from '@deepseek-ai/dsh-home-activity/associations'
import HomeActivityResponsibilityService, { activityResponsibilityRequestId } from '@deepseek-ai/dsh-home-activity/responsibilities'
import { registerActivityCoordinationResponsibilitiesTool } from '../src/coordination-responsibilities.ts'

const roots: string[] = []
afterAll(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
})

const caller = SessionId('caller')
const target = SessionId('target')
const callerWorkspace = WorkspaceId('30000000-0000-4000-8000-000000000001')
const targetWorkspace = WorkspaceId('30000000-0000-4000-8000-000000000002')
const repositoryPath = 'C:\\Projects\\consumer'

/** Mount the real Activity stores so the recovery view reads facts the product wrote. */
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'dsh-responsibility-recovery-'))
  roots.push(root)
  const ctx = new Context()
  await ctx.plugin(Storage)
  await ctx.plugin(StorageJson, { root: join(root, 'storage') })
  await ctx.plugin(StorageDomain, { backend: 'json' })
  await ctx.plugin(HomeActivityService)
  const workspaces = [
    { id: callerWorkspace, title: 'Coordinator', path: 'C:\\Projects\\coordinator', sessionIds: [caller] },
    { id: targetWorkspace, title: 'Consumer', path: repositoryPath, sessionIds: [target] },
  ]
  ctx.provide('workspaceRegistry', {
    list: () => workspaces,
    get: (id: WorkspaceId) => workspaces.find(item => item.id === id),
  } as never)
  const agent = { id: caller, session: { id: caller, header: { id: caller, cwd: 'C:\\Projects\\coordinator' } } }
  const targetAgent = { id: target, session: { id: target, header: { id: target, cwd: repositoryPath } } }
  const agents = new Map<SessionId, typeof agent>([[caller, agent], [target, targetAgent]])
  ctx.provide('agents', { get: (id: SessionId) => agents.get(id) } as never)
  ctx.provide('sessionPersistence', {
    stat: async (id: SessionId) => ({
      header: id === target ? { id, cwd: repositoryPath } : { id, cwd: 'C:\\Projects\\coordinator' },
    }),
    open: async () => { throw new Error('The recovery view must not read a Session log') },
  } as never)
  await ctx.plugin(HomeActivityAssociationService)
  await ctx.plugin(HomeActivityResponsibilityService)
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
  registerActivityCoordinationResponsibilitiesTool(ctx)
  const tool = registered.get('list_activity_responsibilities')
  if (tool === undefined) throw new Error('the recovery tool was not registered')
  const activity = await ctx.homeActivities.create({
    name: 'Recover one dispatch',
    objective: 'Recover a bounded responsibility dispatch without repeating it.',
    boundaries: { inScope: ['Inspect recorded responsibilities.'], outOfScope: ['Do not dispatch again.'] },
  })
  const link = async (): Promise<void> => {
    await ctx.homeActivityAssociations.linkWorkspace(activity.id, callerWorkspace)
    await ctx.homeActivityAssociations.linkWorkspace(activity.id, targetWorkspace)
    await ctx.homeActivityAssociations.linkSession(activity.id, caller)
    await ctx.homeActivityAssociations.linkSession(activity.id, target)
  }
  await link()
  const propose = async (task: string, coordinatingSessionId: SessionId = caller) => ctx.homeActivityResponsibilities.createProposal({
    activityId: activity.id,
    requestId: activityResponsibilityRequestId(randomUUID()),
    coordinatingSessionId,
    target: { workspaceId: targetWorkspace, sessionId: target },
    task,
    inScope: ['Inspect the recorded state.'],
    outOfScope: ['Do not change repository state.'],
    expectedOutcome: 'A recorded verdict.',
    prerequisites: [],
    conflictingWork: [],
  })
  return {
    ctx,
    activity,
    propose,
    targetAgent,
    async run(args: Record<string, unknown> = {}, runAgent: unknown = agent): Promise<string> {
      const value = await tool.execute(args, { agent: runAgent, signal: new AbortController().signal } as never)
      if (typeof value !== 'string') throw new Error(`the recovery tool returned ${typeof value} instead of text`)
      return value
    },
    /** Invoke without any agent at all, which the production check must refuse. */
    async runWithoutAgent(args: Record<string, unknown> = {}): Promise<string> {
      const value = await tool.execute(args, { signal: new AbortController().signal } as never)
      if (typeof value !== 'string') throw new Error(`the recovery tool returned ${typeof value} instead of text`)
      return value
    },
  }
}

it('classifies each recorded state without inferring anything the facts do not record', async () => {
  const f = await fixture()
  const proposedOnly = await f.propose('Proposed only')
  const authorized = await f.propose('Authorized, never sent')
  await f.ctx.homeActivityResponsibilities.confirm({
    activityId: f.activity.id,
    responsibilityId: authorized.responsibilityId,
    requestId: activityResponsibilityRequestId(randomUUID()),
    proposalFactId: authorized.id,
    proposal: authorized.proposal,
    principal: { kind: 'owner' },
  })
  const interrupted = await f.propose('Interrupted before settlement')
  await f.ctx.homeActivityResponsibilities.confirm({
    activityId: f.activity.id,
    responsibilityId: interrupted.responsibilityId,
    requestId: activityResponsibilityRequestId(randomUUID()),
    proposalFactId: interrupted.id,
    proposal: interrupted.proposal,
    principal: { kind: 'owner' },
  })
  await f.ctx.homeActivityResponsibilities.beginDispatch({
    activityId: f.activity.id,
    responsibilityId: interrupted.responsibilityId,
    promptRequestId: activityResponsibilityRequestId(randomUUID()),
  })
  const admitted = await f.propose('Admitted, awaiting report')
  await f.ctx.homeActivityResponsibilities.confirm({
    activityId: f.activity.id,
    responsibilityId: admitted.responsibilityId,
    requestId: activityResponsibilityRequestId(randomUUID()),
    proposalFactId: admitted.id,
    proposal: admitted.proposal,
    principal: { kind: 'owner' },
  })
  const admittedRequest = randomUUID()
  await f.ctx.homeActivityResponsibilities.beginDispatch({
    activityId: f.activity.id,
    responsibilityId: admitted.responsibilityId,
    promptRequestId: activityResponsibilityRequestId(admittedRequest),
  })
  await f.ctx.homeActivityResponsibilities.settleDispatch({
    activityId: f.activity.id,
    responsibilityId: admitted.responsibilityId,
    promptRequestId: activityResponsibilityRequestId(admittedRequest),
    outcome: 'accepted',
  })
  const reported = await f.propose('Reported already')
  await f.ctx.homeActivityResponsibilities.confirm({
    activityId: f.activity.id,
    responsibilityId: reported.responsibilityId,
    requestId: activityResponsibilityRequestId(randomUUID()),
    proposalFactId: reported.id,
    proposal: reported.proposal,
    principal: { kind: 'owner' },
  })
  const reportedRequest = randomUUID()
  await f.ctx.homeActivityResponsibilities.beginDispatch({
    activityId: f.activity.id,
    responsibilityId: reported.responsibilityId,
    promptRequestId: activityResponsibilityRequestId(reportedRequest),
  })
  await f.ctx.homeActivityResponsibilities.settleDispatch({
    activityId: f.activity.id,
    responsibilityId: reported.responsibilityId,
    promptRequestId: activityResponsibilityRequestId(reportedRequest),
    outcome: 'accepted',
  })
  await f.ctx.homeActivityResponsibilities.recordReport({
    activityId: f.activity.id,
    responsibilityId: reported.responsibilityId,
    requestId: activityResponsibilityRequestId(randomUUID()),
    promptRequestId: activityResponsibilityRequestId(reportedRequest),
    sourceEventSeqs: [12, 14, 15],
    summary: 'A recorded verdict.',
    reportedAt: new Date().toISOString(),
  })

  const text = await f.run({ activityName: 'Recover one dispatch', limit: 12 })
  expect(text).toContain('5 recorded by this Session')
  expect(text).toContain(`${String(reported.responsibilityId).slice(0, 8)} · Consumer · reported`)
  expect(text).toContain(`${String(admitted.responsibilityId).slice(0, 8)} · Consumer · admitted-awaiting-report`)
  expect(text).toContain(`${String(interrupted.responsibilityId).slice(0, 8)} · Consumer · dispatch-uncertain`)
  expect(text).toContain(`${String(authorized.responsibilityId).slice(0, 8)} · Consumer · authorized-not-dispatched`)
  expect(text).toContain(`${String(proposedOnly.responsibilityId).slice(0, 8)} · Consumer · proposed-not-authorized`)
  expect(text).toContain('Do not dispatch again')
  expect(text).toContain('admission: accepted')
  expect(text).toContain('report: recorded from source events 12, 14, 15')
  // Report text stays out of this view; collect is the only relay.
  expect(text).not.toContain('A recorded verdict.')
})

it('shows the newest responsibilities first and honours the bound', async () => {
  const f = await fixture()
  for (const task of ['Oldest', 'Middle', 'Newest']) await f.propose(task)
  const text = await f.run({ activityName: 'Recover one dispatch', limit: 2 })
  expect(text).toContain('newest first')
  expect(text.indexOf('Newest')).toBeLessThan(text.indexOf('Middle'))
  expect(text).not.toContain('Oldest')
  expect(text).toContain('1 older recorded responsibility is not shown')
})

it('refuses an Activity this Session does not coordinate', async () => {
  const f = await fixture()
  const other = await f.ctx.homeActivities.create({
    name: 'Not coordinated',
    objective: 'Belongs to another coordinator.',
    boundaries: { inScope: ['Nothing.'], outOfScope: ['Everything.'] },
  })
  expect(other.name).toBe('Not coordinated')
  await expect(f.run({ activityName: 'Not coordinated' })).rejects.toThrow('does not coordinate')
  await expect(f.run({ activityName: 'Missing entirely' })).rejects.toThrow('No saved Activity is named')
})

it('requires the live coordinating root Agent', async () => {
  const f = await fixture()
  await expect(f.runWithoutAgent({ activityName: 'Recover one dispatch' }))
    .rejects.toThrow('requires the live coordinating root DSH Agent')
  await expect(f.run({ activityName: 'Recover one dispatch' }, { id: caller, session: { id: caller, header: { id: caller, origin: 'subagent' } } }))
    .rejects.toThrow('requires the live coordinating root DSH Agent')
})

it('counts another coordinator\'s responsibility without quoting it', async () => {
  const f = await fixture()
  await f.propose('Own recorded task')
  await f.propose('Another coordinator task', SessionId('other-coordinator'))
  const text = await f.run({ activityName: 'Recover one dispatch', limit: 12 })
  expect(text).toContain('1 recorded by this Session')
  expect(text).toContain('Own recorded task')
  expect(text).not.toContain('Another coordinator task')
  expect(text).toContain('1 responsibility recorded by another coordinator is not shown here')
})

it('returns no recorded responsibility to a linked target Session', async () => {
  const f = await fixture()
  await f.propose('Own recorded task')
  const text = await f.run({ activityName: 'Recover one dispatch' }, f.targetAgent)
  expect(text).toContain('This Session has recorded no responsibility in this Activity.')
  expect(text).not.toContain('Own recorded task')
  expect(text).toContain('1 responsibility recorded by another coordinator is not shown here')
})
