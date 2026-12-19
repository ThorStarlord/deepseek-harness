import { afterEach, expect, it, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import type { Agent, AgentStatus } from '@deepseek-ai/dsh-agent'
import { createInboxStub, unsupportedModel } from '@deepseek-ai/dsh-agent-loop-testkit'
import { SessionId } from '@deepseek-ai/dsh-session'
import SessionStore from '@deepseek-ai/dsh-session-store'
import { createTestSession } from './fixtures/sessions.ts'
import { MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import HomeActivityService from '@deepseek-ai/dsh-home-activity'
import HomeActivityAssociationService from '@deepseek-ai/dsh-home-activity/associations'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import Storage from '@deepseek-ai/dsh-storage'
import * as StorageDomain from '@deepseek-ai/dsh-storage-domain'
import * as StorageJson from '@deepseek-ai/dsh-storage-json'
import type { ToolDefinition, ToolExecutionToken } from '@deepseek-ai/dsh-tools'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import * as commandHomeActivity from '../src/index.ts'
import { agentToolVisibility } from '../src/agent-tool-visibility.ts'
/** The visibility a test reads for a tool, as the removed `when` option exposed it. */
type ToolRegistrationOptions = { readonly when?: ((input: { readonly agent: Agent }) => boolean) | undefined }

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/iu

const roots: string[] = []
const contexts: Context[] = []

afterEach(async () => {
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
})

/** A registered Workspace stand-in carrying only what target discovery reads. */
interface FakeWorkspace {
  readonly id: string
  readonly path: string
  readonly title: string
  readonly sessionIds: readonly SessionId[]
}

async function harness() {
  const root = await mkdtemp(join(tmpdir(), 'dsh-coordination-targets-'))
  roots.push(root)
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(Storage)
  await ctx.plugin(StorageJson, { root: join(root, 'storage') })
  await ctx.plugin(StorageDomain, { backend: 'json' })
  await ctx.plugin(SessionStore)
  await ctx.plugin(MemorySessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(HomeActivityService)

  const workspaces = new Map<string, FakeWorkspace>()
  ctx.provide('workspaceRegistry', {
    get: (id: string) => workspaces.get(id),
    list: () => [...workspaces.values()],
  } as never)
  ctx.provide('sessionPersistence', {
    async stat(id: SessionId) {
      const session = ctx.sessions.get(id)
      return session === undefined ? undefined : { header: session.header }
    },
  } as never)
  const registeredTools = new Map<string, { definition: ToolDefinition; options: ToolRegistrationOptions }>()
  ctx.provide('tools', {
    include(registry: { getAll(): readonly ToolDefinition[] }) {
      const definitions = registry.getAll()
      for (const definition of definitions) {
        registeredTools.set(definition.name, { definition, options: { when: agentToolVisibility(definition) } })
      }
      return () => { for (const definition of definitions) registeredTools.delete(definition.name) }
    },
    register(definition: ToolDefinition, options: ToolRegistrationOptions = {}) {
      registeredTools.set(definition.name, { definition, options })
      return () => { registeredTools.delete(definition.name) }
    },
    guard() {
      return () => {}
    },
    get(name: string) {
      return registeredTools.get(name)?.definition
    },
  } as never)
  ctx.provide('commands', { register: () => () => {} } as never)
  ctx.provide('approval', { request: async () => 'rejected' } as never)
  ctx.provide('subagents', { getProvider: () => undefined } as never)
  ctx.provide('sessionController', {} as never)
  ctx.provide('homeActivityStrategicEpisodes', {} as never)
  ctx.provide('homeActivityStrategicDeliberations', {} as never)
  ctx.provide('homeActivityDelegations', {} as never)
  ctx.provide('homeActivityArtifacts', {} as never)
  ctx.provide('homeActivityHandoffs', {} as never)
  ctx.provide('homeActivityReviews', {} as never)
  ctx.provide('homeActivityAnnotations', {} as never)
  ctx.provide('homeActivityResponsibilities', {} as never)
  await ctx.plugin(HomeActivityAssociationService)

  const caller = await createAgent(ctx, SessionId(`caller-${randomUUID()}`))
  const fiber = await ctx.plugin(commandHomeActivity)
  return { ctx, caller, registeredTools, workspaces, fiber }
}

async function createAgent(ctx: Context, id: SessionId, origin?: 'subagent'): Promise<Agent> {
  const session = await createTestSession(ctx, id, origin === undefined ? undefined : { meta: { origin } })
  const inbox = createInboxStub()
  let status: AgentStatus = 'idle'
  const agent: Agent = {
    id: session.id,
    options: {},
    session,
    model: unsupportedModel(),
    inbox,
    ctx: new Context(),
    get status() { return status },
    send: () => {},
    followup: () => {},
    steer: () => {},
    inject() {},
    cancel() { status = 'idle' },
    runMaintenance: task => task(new AbortController().signal),
    whenIdle() { return Promise.resolve() },
  }
  ctx.agents.enter(agent)
  return agent
}

function workspace(id: string, title: string, sessionIds: readonly SessionId[]): FakeWorkspace {
  return { id, title, path: `C:\\projects\\${title}`, sessionIds }
}

async function run(
  test: Awaited<ReturnType<typeof harness>>,
  agent: Agent = test.caller,
): Promise<string> {
  const registered = test.registeredTools.get('list_activity_targets')
  if (registered?.definition.execute === undefined) throw new Error('list_activity_targets was not registered')
  const callId = ToolCallId('list-activity-targets-call')
  const result = await registered.definition.execute({}, {
    token: Symbol() as ToolExecutionToken,
    callId,
    rootCallId: callId,
    name: 'list_activity_targets',
    arguments: {},
    agent,
    signal: new AbortController().signal,
    deferContext() {},
    concludeTurn() {},
  })
  if (typeof result !== 'string') throw new Error('list_activity_targets did not return text')
  return result
}

function when(test: Awaited<ReturnType<typeof harness>>, agent: Agent): Promise<boolean | undefined> {
  const registered = test.registeredTools.get('list_activity_targets')
  if (registered?.options.when === undefined) throw new Error('list_activity_targets has no visibility condition')
  return Promise.resolve(registered.options.when({ agent } as never))
}

it('registers the tool only for a live root Session that coordinates a saved Activity', async () => {
  const test = await harness()
  expect(test.registeredTools.has('list_activity_targets')).toBe(true)
  expect(await when(test, test.caller)).toBe(false)

  const activity = await test.ctx.homeActivities.create({
    name: 'Release readiness',
    objective: 'Prepare the next release for review.',
    boundaries: { inScope: ['Review release notes'], outOfScope: ['Do not publish'] },
  })
  const callerSessionId = test.caller.session.id
  const callerWorkspace = workspace('00000000-0000-4000-8000-000000000010', 'Coordinator', [callerSessionId])
  test.workspaces.set(callerWorkspace.id, callerWorkspace)

  // An Activity link alone grants nothing: the coordinator's own Workspace must be part of the
  // same Activity context, exactly as the write path requires.
  await test.ctx.homeActivityAssociations.linkSession(activity.id, callerSessionId)
  expect(await when(test, test.caller)).toBe(false)

  await test.ctx.homeActivityAssociations.linkWorkspace(activity.id, WorkspaceId(callerWorkspace.id))
  expect(await when(test, test.caller)).toBe(true)

  const subagent = await createAgent(test.ctx, SessionId(`subagent-${randomUUID()}`), 'subagent')
  await test.ctx.homeActivityAssociations.linkSession(activity.id, subagent.session.id)
  expect(await when(test, subagent)).toBe(false)
  expect(await when(test, { ...test.caller })).toBe(false)

  const mismatched = { ...test.caller, id: SessionId('mismatched-agent-id') }
  const lookup = vi.spyOn(test.ctx.agents, 'get').mockReturnValue(mismatched)
  expect(await when(test, mismatched)).toBe(false)
  lookup.mockRestore()

  const associations = vi.spyOn(test.ctx.homeActivityAssociations, 'get')
    .mockImplementation(() => { throw new Error('association storage failed') })
  expect(await when(test, test.caller)).toBe(false)
  associations.mockRestore()

  await test.fiber.dispose()
  expect(test.registeredTools.has('list_activity_targets')).toBe(false)
})

it('lists linked root Session targets by Workspace title and path without exposing identities', async () => {
  const test = await harness()
  const callerId = test.caller.session.id
  const loadedId = SessionId('00000000-0000-4000-8000-000000000071')
  const idleId = SessionId('00000000-0000-4000-8000-000000000072')
  const subagentId = SessionId('00000000-0000-4000-8000-000000000073')
  const unaccountedId = SessionId('00000000-0000-4000-8000-000000000074')
  await createAgent(test.ctx, loadedId)
  await createAgent(test.ctx, subagentId, 'subagent')
  await createTestSession(test.ctx, idleId)
  await createTestSession(test.ctx, unaccountedId)

  const activity = await test.ctx.homeActivities.create({
    name: 'Release readiness',
    objective: 'Prepare the next release for review.',
    boundaries: { inScope: ['Review release notes'], outOfScope: ['Do not publish'] },
  })
  const otherActivity = await test.ctx.homeActivities.create({
    name: 'Other intent',
    objective: 'Belong to a different coordinating Session.',
    boundaries: { inScope: ['Stay out of this inventory'], outOfScope: [] },
  })
  await test.ctx.homeActivityAssociations.linkSession(otherActivity.id, loadedId)
  const first = workspace('00000000-0000-4000-8000-000000000011', 'Project one', [callerId, loadedId])
  const second = workspace('00000000-0000-4000-8000-000000000012', 'Project two', [idleId, loadedId, subagentId])
  const removed = workspace('00000000-0000-4000-8000-000000000013', 'Project three', [idleId])
  for (const entry of [first, second, removed]) test.workspaces.set(entry.id, entry)

  const associations = test.ctx.homeActivityAssociations
  await associations.linkWorkspace(activity.id, WorkspaceId(first.id))
  await associations.linkWorkspace(activity.id, WorkspaceId(second.id))
  await associations.linkWorkspace(activity.id, WorkspaceId(removed.id))
  for (const sessionId of [callerId, loadedId, idleId, subagentId, unaccountedId]) {
    await associations.linkSession(activity.id, sessionId)
  }
  test.workspaces.delete(removed.id)

  const text = await run(test)
  expect(text).toContain('## Release readiness')
  expect(text).not.toContain('## Other intent')
  expect(text).toContain('Objective: Prepare the next release for review.')
  expect(text).toContain('In scope:\n- Review release notes')
  expect(text).toContain('Out of scope:\n- Do not publish')
  const targetLines = text.split('\n').filter(line => /^- .+ — (?:loaded|not-loaded)$/u.test(line))
  expect(targetLines).toEqual([
    '- Project one — loaded',
    '- Project two — not-loaded',
  ])
  // A registered Workspace path is not disclosed while a title is unambiguous.
  expect(text).not.toContain('C:\\projects\\')
  const targetTitles = targetLines.map(line => line.slice(2).split(' — ')[0])
  expect(targetTitles).toEqual(['Project one', 'Project two'])
  expect(new Set(targetTitles).size).toBe(targetTitles.length)
  for (const identity of [
    String(activity.id), first.id, second.id, removed.id,
    String(callerId), String(loadedId), String(idleId), String(subagentId), String(unaccountedId),
  ]) {
    expect(text).not.toContain(identity)
  }
  expect(text).not.toMatch(UUID)
  expect(text).toContain('dsh-activity-responsibility-proposal')
  expect(text).toContain('"target":"<exact Workspace title>"')
  expect(text).toContain('Set "target" to the exact Workspace title shown above; the Client resolves it to exactly one currently linked Workspace.')
  expect(text).toContain('Use the exact Workspace path when the title is shared or the Workspace has multiple linked Sessions; the human still chooses the exact Session.')
  expect(text).toContain('Propose at most one responsibility at a time, for exactly one target.')
  expect(text).toContain('task holds at most 4000 characters, expectedOutcome at most 2000')
  expect(text).toContain('at most 32 items of at most 1000 characters each; inScope requires at least one item.')
  expect(text).toContain('The block authorizes nothing: the human reviews, edits, saves, and separately confirms the exact responsibility before anything is sent.')
  expect(text).toContain('If the human asked for work on an existing Session, do not substitute a fresh child agent.')
  const registered = test.registeredTools.get('list_activity_targets')
  expect(registered?.definition.output.render({}, text)).toEqual([{ type: 'text', text }])
})

it('says explicitly when a coordinated Activity has no linked target', async () => {
  const test = await harness()
  const activity = await test.ctx.homeActivities.create({
    name: 'Unlinked intent',
    objective: 'Wait for an existing Session to be linked.',
    boundaries: { inScope: ['Keep the saved objective'], outOfScope: [] },
  })
  const callerSessionId = test.caller.session.id
  const callerWorkspace = workspace('00000000-0000-4000-8000-000000000020', 'Coordinator', [callerSessionId])
  test.workspaces.set(callerWorkspace.id, callerWorkspace)
  await test.ctx.homeActivityAssociations.linkSession(activity.id, callerSessionId)
  await test.ctx.homeActivityAssociations.linkWorkspace(activity.id, WorkspaceId(callerWorkspace.id))

  const text = await run(test)
  expect(text).toContain('## Unlinked intent')
  expect(text).toContain('Out of scope:\n- None recorded.')
  expect(text).toContain('Targets:\n- None linked. Ask the human to link an existing root Session and its Workspace to this Activity before proposing a responsibility.')
  expect(text).not.toMatch(/ — (?:loaded|not-loaded)$/mu)
})

it('prints a path only for a shared title and bounds every listed field', async () => {
  const test = await harness()
  const callerId = test.caller.session.id
  const twinASession = SessionId('00000000-0000-4000-8000-000000000081')
  const twinBSession = SessionId('00000000-0000-4000-8000-000000000082')
  const callerWorkspace = workspace('00000000-0000-4000-8000-000000000030', 'Coordinator', [callerId])
  const twinA = workspace('00000000-0000-4000-8000-000000000031', 'Twin', [twinASession])
  const twinB = workspace('00000000-0000-4000-8000-000000000032', 'Twin', [twinBSession])
  for (const entry of [callerWorkspace, twinA, twinB]) test.workspaces.set(entry.id, entry)
  await createTestSession(test.ctx, twinASession)
  await createTestSession(test.ctx, twinBSession)

  const activity = await test.ctx.homeActivities.create({
    name: 'Bounded intent',
    objective: 'x'.repeat(1_000),
    boundaries: {
      inScope: Array.from({ length: 12 }, (_, index) => `${index} ${'y'.repeat(300)}`),
      outOfScope: ['Do not publish'],
    },
  })
  const associations = test.ctx.homeActivityAssociations
  await associations.linkSession(activity.id, callerId)
  for (const target of [callerWorkspace, twinA, twinB]) {
    await associations.linkWorkspace(activity.id, WorkspaceId(target.id))
  }
  for (const target of [twinA, twinB]) {
    for (const sessionId of target.sessionIds) await associations.linkSession(activity.id, sessionId)
  }

  const text = await run(test)
  expect(text).toContain('Twin — C:\\projects\\Twin — not-loaded')
  expect(text.split('\n').filter(line => line.startsWith('- Twin — '))).toHaveLength(2)
  // Objective and scope statements are truncated with an explicit marker, not silently.
  expect(text).toContain('…')
  expect(text.split('\n').filter(line => /^- \d+ y+…$/u.test(line))).toHaveLength(8)
  expect(text).toContain('- 4 more statement(s) not shown.')
  expect(text.length).toBeLessThan(10_000)
})

it('refuses to list targets outside a live coordinating root Session', async () => {
  const test = await harness()
  const registered = test.registeredTools.get('list_activity_targets')
  if (registered?.definition.execute === undefined) throw new Error('list_activity_targets was not registered')
  await expect(registered.definition.execute({}, {} as never))
    .rejects.toThrow('live coordinating root DSH Agent')
  const subagent = await createAgent(test.ctx, SessionId(`subagent-${randomUUID()}`), 'subagent')
  await expect(run(test, subagent)).rejects.toThrow('live coordinating root DSH Agent')
  await expect(run(test)).rejects.toThrow('coordinates no saved Activity')
})
