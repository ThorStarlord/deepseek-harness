import { afterEach, expect, it, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context, Service } from '@deepseek-ai/cordis'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import type { Agent, AgentStatus } from '@deepseek-ai/dsh-agent'
import { createInboxStub, unsupportedModel } from '@deepseek-ai/dsh-agent-loop-testkit'
import CommandRuntime from '@deepseek-ai/dsh-commands'
import { SessionId, SESSION_FORMAT_VERSION } from '@deepseek-ai/dsh-session'
import SessionStore from '@deepseek-ai/dsh-session-store'
import { createTestSession } from './fixtures/sessions.ts'
import { MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import { SessionPersistenceRevision } from '@deepseek-ai/dsh-session-persistence'
import type { SessionPersistenceSnapshot } from '@deepseek-ai/dsh-session-persistence'
import { createToolResultMessage, createUserMessage, ToolCallId, type UserMessage } from '@deepseek-ai/dsh-llm'
import type { SessionRequestId } from '@deepseek-ai/dsh-api-session-controller/types'
import type { SessionPageRequest } from '@deepseek-ai/dsh-api-session-controller/types'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import type { Workspace } from '@deepseek-ai/dsh-workspace/types'
import { brandString } from '@deepseek-ai/dsh-brand'
import { isJsonValue } from '@deepseek-ai/dsh-util-values'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import type { Session } from '@deepseek-ai/dsh-session'
import type { Agent as DshAgent } from '@deepseek-ai/dsh-agent'
import type { ToolDefinition, ToolGuard, ToolRunContext, ToolExecutionToken } from '@deepseek-ai/dsh-tools'
import SubagentRuntime from '@deepseek-ai/dsh-subagent'
import Storage, { StorageError } from '@deepseek-ai/dsh-storage'
import * as StorageDomain from '@deepseek-ai/dsh-storage-domain'
import * as StorageJson from '@deepseek-ai/dsh-storage-json'
import HomeActivityService, { ActivityError, ActivityId } from '@deepseek-ai/dsh-home-activity'
import HomeActivityDelegations from '@deepseek-ai/dsh-home-activity/delegations'
import HomeActivityAssociationService, {
  HomeActivityAssociationError,
  HomeActivityAssociationStorageError,
} from '@deepseek-ai/dsh-home-activity/associations'
import HomeActivityArtifactService from '@deepseek-ai/dsh-home-activity/artifacts'
import HomeActivityHandoffService from '@deepseek-ai/dsh-home-activity/handoffs'
import HomeActivityReviewService, {
  ActivityReviewError,
  ActivityReviewStorageError,
} from '@deepseek-ai/dsh-home-activity/reviews'
import HomeActivityAnnotationService, {
  ActivityAnnotationError,
  ActivityAnnotationStorageError,
} from '@deepseek-ai/dsh-home-activity/annotations'
import HomeActivityStrategicEpisodeService from '@deepseek-ai/dsh-home-activity/strategic-episodes'
import HomeActivityResponsibilityService from '@deepseek-ai/dsh-home-activity/responsibilities'
import { activityResponsibilityRequestId } from '@deepseek-ai/dsh-home-activity/responsibilities'
import HomeActivityStrategicDeliberationService from '@deepseek-ai/dsh-home-activity/strategic-deliberations'
import {
  ActivityStrategicDeliberationError,
  ActivityStrategicDeliberationStorageError,
} from '@deepseek-ai/dsh-home-activity/strategic-deliberations'
import { renderActivityStrategicDeliberation } from '../src/strategic-reentry-command.ts'
import type { ActivityAnnotation, ActivityAnnotationId } from '@deepseek-ai/dsh-home-activity/annotations'
import * as commandHomeActivity from '../src/index.ts'
import {
  cancelActivityStrategicAssessment,
  registerActivityStrategicBriefTool,
  renderActivityStrategicEpisodes,
} from '../src/strategic-command.ts'
import type { ActivityStrategicEpisode } from '@deepseek-ai/dsh-home-activity/strategic-episodes'
import { agentToolVisibility } from '../src/agent-tool-visibility.ts'
/** The visibility a test reads for a tool, as the removed `when` option exposed it. */
type ToolRegistrationOptions = { readonly when?: ((input: { readonly agent: Agent }) => boolean) | undefined }

const roots: string[] = []
const contexts: Context[] = []

class FixtureWorkingDirectory extends Service {
  private readonly directories = new WeakMap<Session, string>()

  constructor(ctx: Context) {
    super(ctx, 'workingDirectory')
  }

  get(session: Session): string {
    return this.directories.get(session) ?? session.header.cwd ?? process.cwd()
  }

  async ensure(agent: DshAgent, signal?: AbortSignal): Promise<string> {
    signal?.throwIfAborted()
    return this.get(agent.session)
  }

  async set(agent: DshAgent, path: string, signal?: AbortSignal): Promise<string> {
    signal?.throwIfAborted()
    this.directories.set(agent.session, path)
    return path
  }
}

afterEach(async () => {
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
})

async function harness(options: { skillsAvailable?: boolean } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'dsh-home-activity-command-')); roots.push(root)
  const dshHome = join(root, 'dsh-home')
  const ctx = new Context(); contexts.push(ctx)
  ctx.provide('dshHomePath', ((...segments: string[]) => join(dshHome, ...segments)) as never)
  await ctx.plugin(Storage)
  await ctx.plugin(StorageJson, { root: join(root, 'storage') })
  await ctx.plugin(StorageDomain, { backend: 'json' })
  await ctx.plugin(SessionStore)
  await ctx.plugin(MemorySessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(FixtureWorkingDirectory)
  await ctx.plugin(SubagentRuntime)
  await ctx.plugin(CommandRuntime)
  await ctx.plugin(HomeActivityService)
  await ctx.plugin(HomeActivityStrategicEpisodeService)
  await ctx.plugin(HomeActivityResponsibilityService)
  await ctx.plugin(HomeActivityStrategicDeliberationService)
  await ctx.plugin(HomeActivityDelegations)
  const workspaces = new Map<string, Workspace>([
    ['00000000-0000-4000-8000-000000000011', workspace('00000000-0000-4000-8000-000000000011', 'Project one')],
    ['00000000-0000-4000-8000-000000000012', workspace('00000000-0000-4000-8000-000000000012', 'Project two')],
  ])
  const persistedSessions = new Map<string, SessionPersistenceSnapshot>()
  const sessionHistoryReads: SessionPageRequest[] = []
  const malformedHistoryEventSeqs = new Set<number>()
  const persistence = {
    stat: vi.fn(async (id: SessionId) => persistedSessions.get(id)),
    list: vi.fn(async () => [...persistedSessions.values()]),
    open: vi.fn(async () => { throw new Error('Activity commands must not read or write Session logs') }),
  }
  const workspaceRegistry = {
    get: (id: WorkspaceId) => workspaces.get(id),
    list: () => [...workspaces.values()],
  }
  ctx.provide('workspaceRegistry', workspaceRegistry as never)
  ctx.provide('approval', { request: async () => 'rejected' } as never)
  ctx.provide('sessionController', {
    async events(request: SessionPageRequest, signal: AbortSignal) {
      signal.throwIfAborted()
      sessionHistoryReads.push(request)
      if (request.address.kind !== 'session') throw new Error('Status report history must use the target root Session address.')
      const session = ctx.sessions.get(request.address.sessionId)
      if (session === undefined) throw new Error('Target Session not found in test history fixture.')
      const eligible = session.snapshotEvents().filter(event => event.seq <= (request.throughSeq ?? Number.MAX_SAFE_INTEGER)
        && (request.beforeSeq === undefined || event.seq < request.beforeSeq))
      const records = eligible.slice(-40).map((event) => {
        if (!isJsonValue(event.data)) throw new Error('Target Session fixture data must be JSON.')
        return {
          type: 'event' as const,
          event: {
            type: event.type,
            seq: event.seq,
            time: event.time,
            data: malformedHistoryEventSeqs.has(event.seq) ? null : event.data,
          },
        }
      })
      return { cursor: request.throughSeq ?? session.seq, records, hasMore: eligible.length > records.length }
    },
  } as never)
  const skillLookups: { name: string; scope: unknown; cwd: string | undefined }[] = []
  const skills = {
    async get(name: string, options?: { scope?: unknown; cwd?: string }) {
      skillLookups.push({ name, scope: options?.scope, cwd: options?.cwd })
      if (name !== 'using-sensemaking' && name !== 'multi-repository-strategic-analysis'
        && name !== 'strategic-repository-analysis') return undefined
      return {
        name,
        content: `Loaded test content for ${name}.`,
        provider: 'test-skills',
        source: 'custom',
        invocation: { userInvocable: true, modelInvocable: true },
        path: `C:\\skills\\${name}\\SKILL.md`,
      }
    },
  }
  if (options.skillsAvailable !== false) ctx.provide('skills', skills as never)
  const registeredTools = new Map<string, { definition: ToolDefinition; options: ToolRegistrationOptions }>()
  const toolGuards: ToolGuard[] = []
  const coordinatorTool: ToolDefinition = {
    name: 'coordinate_repositories',
    description: 'Read the explicitly selected Workspaces.',
    parameters: {},
    output: { schema: { type: 'object' }, render: () => [] },
    async execute() { return {} },
  }
  let coordinatorAvailable = true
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
    guard(guard: ToolGuard) {
      toolGuards.push(guard)
      return () => { toolGuards.splice(toolGuards.indexOf(guard), 1) }
    },
    get(name: string) {
      if (name === 'coordinate_repositories') return coordinatorAvailable ? coordinatorTool : undefined
      return registeredTools.get(name)?.definition
    },
  } as never)
  ctx.provide('sessionPersistence', persistence as never)
  await ctx.plugin(HomeActivityAssociationService)
  await ctx.plugin(HomeActivityArtifactService)
  await ctx.plugin(HomeActivityHandoffService)
  await ctx.plugin(HomeActivityReviewService)
  await ctx.plugin(HomeActivityAnnotationService)
  const primary = await createAgent(ctx, SessionId(`home-activity-${randomUUID()}`))
  const secondary = await createAgent(ctx, SessionId(`home-activity-coordinator-${randomUUID()}`))
  const commandFiber = await ctx.plugin(commandHomeActivity)
  for (const session of [primary.session, secondary.session]) persistedSessions.set(session.id, snapshot(session.id))
  return {
    ctx,
    agent: primary.agent,
    session: primary.session,
    secondaryAgent: secondary.agent,
    secondarySession: secondary.session,
    dshHome,
    workspaces,
    persistedSessions,
    sessionHistoryReads,
    makeMalformedHistoryEvent(seq: number) { malformedHistoryEventSeqs.add(seq) },
    persistence,
    workspaceRegistry,
    commandFiber,
    registeredTools,
    toolGuards,
    setCoordinatorAvailable(available: boolean) { coordinatorAvailable = available },
    steeredMessages: primary.steeredMessages,
    secondarySteeredMessages: secondary.steeredMessages,
    skills,
    skillLookups,
  }
}

async function createAgent(ctx: Context, id: ReturnType<typeof SessionId>, cwd?: string) {
  const session = await createTestSession(ctx, id, cwd === undefined ? undefined : { meta: { cwd } })
  const inbox = createInboxStub()
  const steeredMessages: import('@deepseek-ai/dsh-session').UserMessage[] = []
  const agentContext = new Context()
  let status: AgentStatus = 'idle'
  const agent: Agent = {
    id: session.id,
    options: {},
    session,
    model: unsupportedModel(),
    inbox,
    ctx: agentContext,
    get status() { return status },
    send: () => {},
    followup: () => {},
    steer: (message) => {
      steeredMessages.push(message)
      inbox.append('next-step', message)
    },
    inject(input) { this.inbox.append('next-step', input) },
    cancel() { status = 'idle' },
    runMaintenance: task => task(new AbortController().signal),
    whenIdle() { return Promise.resolve() },
  }
  ctx.agents.enter(agent)
  return { agent, session, steeredMessages }
}

/** Give the queued strategic instruction to a turn, as the real AgentLoop inbox claim does. */
function claimSteered(
  ctx: Context,
  agent: Agent,
  messages: readonly UserMessage[],
  turn = 1,
): void {
  const message = messages.at(-1)
  if (message === undefined) throw new Error('No steered strategic message was available to claim')
  agent.inbox.remove(message.id)
  ctx.emit('agent/inbox/claimed', { agent, message, turn })
}

function workspace(id: string, title: string): Workspace {
  return { id: WorkspaceId(id), path: `C:\\projects\\${title}`, title, status: async () => 'ok' } as Workspace
}

function snapshot(id: SessionId): SessionPersistenceSnapshot {
  return {
    header: { version: SESSION_FORMAT_VERSION, id, createdAt: Date.UTC(2026, 10, 15), isSeeded: false, cwd: `C:\\sessions\\${id}` },
    revision: SessionPersistenceRevision(`rev-${id}`),
  }
}

async function run(test: Awaited<ReturnType<typeof harness>>, suffix: string, agent = test.agent) {
  const execution = await test.ctx.commands.execute(
    agent,
    `/activity${suffix}`,
    [],
    new AbortController().signal,
  )
  if (execution === undefined) throw new Error('/activity was not registered')
  return execution.result
}

function appendSuccessfulCoordinatorResult(
  test: Awaited<ReturnType<typeof harness>>,
  session: Session,
  callId: string,
  turn = 1,
): void {
  const rows = [...test.workspaces.values()]
  const call = session.append('tool/call', {
    turn,
    step: 1,
    callId: ToolCallId(callId),
    name: 'coordinate_repositories',
    arguments: JSON.stringify({ repositories: rows.map(workspace => workspace.path), task: 'read selected repositories' }),
  })
  session.append('tool/result', {
    turn,
    step: 1,
    message: createToolResultMessage({ callId: call.data.callId, content: [{ type: 'text', text: 'Read-only results' }], isError: false }),
    meta: { repositories: rows.map((workspace, index) => ({
      workspaceId: workspace.id,
      root: workspace.path,
      head: index === 0 ? 'a'.repeat(40) : 'b'.repeat(40),
      execution: 'result',
      childSessionId: `child-${String(index)}`,
      runId: `run-${String(index)}`,
      sourceChanged: false,
      stagedCount: 0,
      unstagedCount: 0,
      untrackedCount: 0,
      observedAtStart: `2026-11-23T10:00:0${String(index)}.000Z`,
      observedAtEnd: `2026-11-23T10:00:1${String(index)}.000Z`,
    })) },
  }, { surfaceOp: 'append', sourceEventSeqs: [call.seq] })
}

function incompleteBriefJson(workspaces: readonly Workspace[]): string {
  return JSON.stringify({
    status: 'incomplete',
    repositories: workspaces.map((workspace, index) => ({
      workspaceId: workspace.id,
      title: workspace.title,
      status: 'observed',
      revision: index === 0 ? 'a'.repeat(40) : 'b'.repeat(40),
      workingTree: 'clean',
      sourceChanged: false,
      observedAtStart: `2026-11-23T10:00:0${String(index)}.000Z`,
      observedAtEnd: `2026-11-23T10:00:1${String(index)}.000Z`,
    })),
    evidence: workspaces.map((workspace, index) => ({
      id: `E${String(index + 1)}`,
      workspaceId: workspace.id,
      revision: index === 0 ? 'a'.repeat(40) : 'b'.repeat(40),
      path: index === 0 ? 'README.md' : 'SKILL.md',
      note: `Coordinator result for ${workspace.title}.`,
    })),
    findings: [{ kind: 'source-observation', category: 'capability', statement: 'Both repositories were inspected.', evidenceIds: ['E1', 'E2'] }],
    alternatives: [
      { name: 'Keep the current seam', consequence: 'Preserves one policy.', evidenceIds: ['E1', 'E2'], uncertaintyIds: [] },
      { name: 'Add a new seam', consequence: 'Expands integration surface.', evidenceIds: ['E1', 'E2'], uncertaintyIds: [] },
    ],
    uncertainties: [],
    recommendation: { disposition: 'INVESTIGATE', responsibility: 'Compare the result.', rationale: 'The coordinator reported both sources.', scope: 'within-activity', evidenceIds: ['E1', 'E2'], uncertaintyIds: [] },
  })
}

function pendingAssessmentRecorder(test: Awaited<ReturnType<typeof harness>>) {
  const instruction = test.steeredMessages.at(-1)?.content
    .map(block => block.type === 'text' ? block.text : '').join('\n') ?? ''
  const requestId = /Request ID: ([0-9a-f-]{36})/u.exec(instruction)?.[1]
  if (requestId === undefined) throw new Error('The assessment instruction did not retain its request id')
  const recorder = test.registeredTools.get('record_activity_strategic_brief')?.definition
  if (recorder?.execute === undefined) throw new Error('The strategic brief recorder was not registered')
  return {
    requestId,
    execute: (briefJson: string, callId: string, overrideRequestId?: string) => recorder.execute?.(
      { requestId: overrideRequestId ?? requestId, briefJson },
      { agent: test.agent, callId: ToolCallId(callId), signal: new AbortController().signal } as never,
    ),
  }
}

function guardDenial(
  test: Awaited<ReturnType<typeof harness>>,
  name: string,
  callId: string,
  agent: Agent = test.agent,
): string | undefined {
  const execution = {
    name,
    callId: ToolCallId(callId),
    arguments: {},
    agent,
    signal: new AbortController().signal,
  } as never
  for (const guard of test.toolGuards) {
    const denial = guard(execution)
    if (denial !== undefined) return typeof denial === 'string' ? denial : denial.reason
  }
  return undefined
}

function validDeliberationJson(decisionQuestion: string): string {
  return JSON.stringify({
    decisionQuestion,
    outcome: 'next-responsibility',
    disposition: 'adapt',
    proposedResponsibility: 'Use one historical brief for a bounded advisory assessment.',
    scope: 'within-activity',
    rationale: 'The cited historical evidence supports a bounded next step.',
    evidenceUses: [{ evidenceId: 'E1', treatment: 'supports', rationale: 'The brief records the earlier recommendation.' }],
    uncertaintyReviews: [{ uncertaintyId: 'U1', treatment: 'remains-open', rationale: 'No newer source was observed.' }],
    newUncertainties: [],
  })
}

async function saveSourceBrief(
  test: Awaited<ReturnType<typeof harness>>,
  activityId: ActivityId,
  requestId = '00000000-0000-4000-8000-000000000061',
) {
  const workspaces = [...test.workspaces.values()]
  const revisions = ['a'.repeat(40), 'b'.repeat(40)]
  return test.ctx.homeActivityStrategicEpisodes.record({
    activityId,
    originSessionId: 'historical-source-session',
    requestId,
    skillDigests: [
      { name: 'using-sensemaking', provider: 'fixture', digest: '1'.repeat(64) },
      { name: 'multi-repository-strategic-analysis', provider: 'fixture', digest: '2'.repeat(64) },
    ],
    requestedAt: '2026-11-22T10:00:00.000Z',
    status: 'complete',
    repositories: workspaces.map((workspace, index) => ({
      workspaceId: workspace.id,
      title: workspace.title,
      status: 'observed' as const,
      revision: revisions[index] ?? revisions[0]!,
      workingTree: 'clean' as const,
      sourceChanged: false,
      observedAtStart: '2026-11-22T10:00:00.000Z',
      observedAtEnd: '2026-11-22T10:00:10.000Z',
    })),
    evidence: workspaces.map((workspace, index) => ({
      id: `E${index + 1}`,
      workspaceId: workspace.id,
      revision: revisions[index] ?? revisions[0]!,
      path: index === 0 ? 'packages/home/activity/README.md' : 'skills/using-sensemaking/SKILL.md',
      note: `Historical source note ${index + 1}.`,
    })),
    findings: [{ kind: 'source-observation', category: 'capability', statement: 'The saved brief references both selected repositories.', evidenceIds: ['E1', 'E2'] }],
    alternatives: [
      { name: 'Reuse the existing Skill', consequence: 'Avoid duplicate strategic control.', evidenceIds: ['E1', 'E2'], uncertaintyIds: ['U1'] },
      { name: 'Build a retrieval adapter', consequence: 'Add maintenance and an integration seam.', evidenceIds: ['E1', 'E2'], uncertaintyIds: ['U1'] },
    ],
    uncertainties: [{ id: 'U1', statement: 'Later use may expose a material context gap.', evidenceIds: ['E1', 'E2'] }],
    recommendation: {
      disposition: 'INVESTIGATE',
      responsibility: 'Use the existing Skill in a later explicit assessment.',
      rationale: 'The historical sources do not establish a retrieval gap.',
      scope: 'within-activity',
      evidenceIds: ['E1', 'E2'],
      uncertaintyIds: ['U1'],
    },
  })
}

it('registers a discoverable command and creates, lists, and reopens without starting work', async () => {
  const test = await harness()
  expect(commandHomeActivity.inject).toEqual([
    'commands', 'tools', 'agents', 'homeActivities', 'homeActivityStrategicEpisodes', 'homeActivityStrategicDeliberations',
    'homeActivityDelegations', 'subagents',
    'homeActivityAssociations', 'homeActivityArtifacts', 'homeActivityHandoffs',
    'homeActivityReviews', 'homeActivityAnnotations',
    'homeActivityResponsibilities',
    'workspaceRegistry', 'sessionPersistence', 'sessionController', 'storageDomain', 'sessions', 'approval',
  ])
  const descriptor = test.ctx.commands.list(test.agent).find(command =>
    command.definitionId === '@deepseek-ai/dsh-command-home-activity',
  )
  if (descriptor === undefined) throw new Error('Activity command was not registered')
  const sessionEventTypes: string[] = []
  test.ctx.on('session/event', (session, event) => {
    if (session === test.session) sessionEventTypes.push(event.type)
  })
  expect(descriptor.name).toBe('activity')
  expect(descriptor.description).toContain('DSH-native task')
  expect(descriptor.description).toContain('coordination notes')
  expect(descriptor.description).toContain('one-shot Codex or Claude Code task')
  expect(descriptor.input?.hint).toContain('artifact add <activity-id> <delegation-id> <workspace-id> <JSON>')
  expect(descriptor.input?.hint).toContain('assess <activity-id> <workspace-id> <workspace-id>')
  expect(descriptor.input?.hint).toContain('assess cancel')
  expect(descriptor.input?.hint).toContain('brief <activity-id> <revision>')
  expect(descriptor.input?.hint).toContain('brief <activity-id> <revision>')
  expect(descriptor.input?.hint).toContain('handoff add <activity-id> <JSON>')
  expect(descriptor.input?.hint).toContain('continue <activity-id> spawn|codex|claude-code in-scope:<n> <bounded next step>')
  expect(descriptor.input?.hint).toContain('review set <activity-id> <delegation-id> <JSON>')
  expect(descriptor.input?.hint).toContain('config apply <proposal-json>')
  expect(descriptor.input?.hint).toContain('consider <activity-id> <brief-revision> <decision-question>')
  expect(descriptor.input?.hint).toContain('decision <activity-id> <decision-revision>')

  const create = await run(test, ' create {"name":"Release readiness","objective":"Prepare the next release for review.","boundaries":{"inScope":["Review release notes"],"outOfScope":["Do not publish"]}}')
  expect(create.kind).toBe('success')
  expect(create.text).toContain('Saved only; its objective has not been started.')
  const id = /ID: ([0-9a-f-]{36})/u.exec(create.text ?? '')?.[1]
  expect(id).toBeDefined()
  const listed = await run(test, ' list')
  expect(listed.kind).toBe('success')
  expect(listed.text).toContain(`Release readiness — ${id}`)
  const opened = await run(test, ` open ${id}`)
  expect(opened).toMatchObject({ kind: 'success' })
  expect(opened.text).toContain('Objective: Prepare the next release for review.')
  expect(opened.text).toContain('In scope 1: Review release notes')
  expect(opened.text).toContain('Out of scope: Do not publish')
  expect(opened.text).toContain('Use /activity workspaces to see registered Workspace ids, then run /activity assess')
  expect(opened.text).toContain('runtime permissions are unchanged')
  expect(sessionEventTypes.some(type => type.startsWith('goal/') || type === 'turn/start' || type === 'turn/end')).toBe(false)
  await test.commandFiber.dispose()
  expect(test.ctx.commands.find(test.agent, 'activity')).toBeUndefined()
})

it('exposes status reporting only to the dispatched live target and binds it to the logged call', async () => {
  const test = await harness()
  const activity = await test.ctx.homeActivities.create({
    name: 'Target progress', objective: 'Report milestones on one assigned task.',
    boundaries: { inScope: ['Report progress.'], outOfScope: ['Do not dispatch more work.'] },
  })
  const proposal = await test.ctx.homeActivityResponsibilities.createProposal({
    activityId: activity.id,
    requestId: activityResponsibilityRequestId('00000000-0000-4000-8000-000000000811'),
    coordinatingSessionId: test.secondaryAgent.id,
    sourceEventSeq: 3,
    target: { workspaceId: WorkspaceId('00000000-0000-4000-8000-000000000011'), sessionId: test.agent.session.id },
    task: 'Report the progress of the selected parser task.',
    inScope: ['Report milestones.'],
    outOfScope: ['Do not perform more work.'],
    expectedOutcome: 'A target-authored status report.',
    prerequisites: [],
    conflictingWork: [],
  })
  await test.ctx.homeActivityResponsibilities.confirm({
    activityId: activity.id,
    responsibilityId: proposal.responsibilityId,
    requestId: activityResponsibilityRequestId('00000000-0000-4000-8000-000000000812'),
    proposalFactId: proposal.id,
    proposal: proposal.proposal,
    principal: { kind: 'owner' },
  })
  const promptRequestId = activityResponsibilityRequestId('00000000-0000-4000-8000-000000000813')
  await test.ctx.homeActivityResponsibilities.beginDispatch({
    activityId: activity.id,
    responsibilityId: proposal.responsibilityId,
    promptRequestId,
  })
  await test.ctx.homeActivityResponsibilities.settleDispatch({
    activityId: activity.id,
    responsibilityId: proposal.responsibilityId,
    promptRequestId,
    outcome: 'accepted',
  })

  const registered = test.registeredTools.get('report_activity_responsibility_status')
  expect(registered).toBeDefined()
  expect(await registered!.options.when?.({ agent: test.agent } as never)).toBe(true)
  expect(await registered!.options.when?.({ agent: test.secondaryAgent } as never)).toBe(false)
  const prompt = createUserMessage({
    content: [{ type: 'text', text: 'Assigned work.' }],
    source: { kind: 'user', rpcId: brandString<SessionRequestId>(String(promptRequestId)) },
  })
  const dispatchedPromptEvent = test.session.append('user/message', prompt, { surfaceOp: 'append' })
  const args = {
    activityId: String(activity.id),
    responsibilityId: String(proposal.responsibilityId),
    status: 'progress',
    summary: 'The first bounded milestone is complete; the next check is running.',
  }
  const callId = ToolCallId('status-report-call')
  const callEvent = test.session.append('tool/call', {
    turn: 1,
    step: 1,
    callId,
    name: 'report_activity_responsibility_status',
    arguments: JSON.stringify(args),
  })
  const execution: ToolRunContext = {
    token: Symbol() as ToolExecutionToken,
    callId,
    rootCallId: callId,
    name: 'report_activity_responsibility_status',
    arguments: args,
    agent: test.agent,
    signal: new AbortController().signal,
    sourceEventSeq: callEvent.seq,
    deferContext() {},
    concludeTurn() {},
  }
  await registered!.definition.execute(args, execution)
  expect(test.sessionHistoryReads.map(request => request.beforeSeq)).toEqual([undefined])
  expect(test.ctx.homeActivityResponsibilities.listTargetStatusReports(activity.id, proposal.responsibilityId)).toMatchObject([
    { status: 'progress', sourceEventSeq: callEvent.seq, targetSessionId: test.session.id },
  ])
  expect(registered!.definition.output.render(args, 'Rendered report')).toEqual([{ type: 'text', text: 'Rendered report' }])
  const { sourceEventSeq, ...withoutSourceEventSeq } = execution
  expect(sourceEventSeq).toBe(callEvent.seq)
  await expect(registered!.definition.execute(args, withoutSourceEventSeq))
    .rejects.toThrow('directly logged call')
  await expect(registered!.definition.execute(args, { ...execution, parent: { token: Symbol('nested') as ToolExecutionToken, host: undefined } }))
    .rejects.toThrow('directly logged call')
  const { agent, ...withoutAgent } = execution
  expect(agent).toBe(test.agent)
  await expect(registered!.definition.execute(args, withoutAgent))
    .rejects.toThrow('live target DSH Agent')
  const unknownResponsibility = { ...args, responsibilityId: '00000000-0000-4000-8000-000000000999' }
  await expect(registered!.definition.execute(unknownResponsibility, execution))
    .rejects.toThrow('No dispatched Activity responsibility')
  const noPromptProposal = await test.ctx.homeActivityResponsibilities.createProposal({
    activityId: activity.id,
    requestId: activityResponsibilityRequestId('00000000-0000-4000-8000-000000000814'),
    coordinatingSessionId: test.secondaryAgent.id,
    sourceEventSeq: 4,
    target: { workspaceId: WorkspaceId('00000000-0000-4000-8000-000000000011'), sessionId: test.agent.session.id },
    task: 'Report progress when prompted.',
    inScope: ['Report progress.'],
    outOfScope: ['Do not perform more work.'],
    expectedOutcome: 'A target-authored status report.',
    prerequisites: [],
    conflictingWork: [],
  })
  await test.ctx.homeActivityResponsibilities.confirm({
    activityId: activity.id,
    responsibilityId: noPromptProposal.responsibilityId,
    requestId: activityResponsibilityRequestId('00000000-0000-4000-8000-000000000815'),
    proposalFactId: noPromptProposal.id,
    proposal: noPromptProposal.proposal,
    principal: { kind: 'owner' },
  })
  const noPromptRequestId = activityResponsibilityRequestId('00000000-0000-4000-8000-000000000816')
  await test.ctx.homeActivityResponsibilities.beginDispatch({
    activityId: activity.id,
    responsibilityId: noPromptProposal.responsibilityId,
    promptRequestId: noPromptRequestId,
  })
  await test.ctx.homeActivityResponsibilities.settleDispatch({
    activityId: activity.id,
    responsibilityId: noPromptProposal.responsibilityId,
    promptRequestId: noPromptRequestId,
    outcome: 'accepted',
  })
  const noPromptArgs = { ...args, responsibilityId: String(noPromptProposal.responsibilityId) }
  test.makeMalformedHistoryEvent(dispatchedPromptEvent.seq)
  const noPromptCall = test.session.append('tool/call', {
    turn: 1, step: 3, callId: ToolCallId('no-prompt-status-call'), name: 'report_activity_responsibility_status', arguments: JSON.stringify(noPromptArgs),
  })
  await expect(registered!.definition.execute(noPromptArgs, {
    ...execution, arguments: noPromptArgs, callId: ToolCallId('no-prompt-status-call'), sourceEventSeq: noPromptCall.seq,
  }))
    .rejects.toThrow('exact dispatched Activity prompt is not present')
  const unrelatedCall = test.session.append('tool/call', {
    turn: 1, step: 2, callId: ToolCallId('unrelated-status-call'), name: 'other-tool', arguments: '{}',
  })
  const wrongEventExecution: ToolRunContext = { ...execution, sourceEventSeq: unrelatedCall.seq }
  await expect(registered!.definition.execute(args, wrongEventExecution))
    .rejects.toThrow('not bound to the current logged tool call')
  const nonToolEvent = test.session.append('user/message', createUserMessage({
    content: [{ type: 'text', text: 'A later non-tool event.' }],
    source: { kind: 'user', rpcId: brandString<SessionRequestId>('another-request') },
  }), { surfaceOp: 'append' })
  await expect(registered!.definition.execute(args, { ...execution, sourceEventSeq: nonToolEvent.seq }))
    .rejects.toThrow('not bound to the current logged tool call')
  await expect(registered!.definition.execute(args, { ...execution, callId: ToolCallId('different-status-call') }))
    .rejects.toThrow('not bound to the current logged tool call')
  const malformedArguments = test.session.append('tool/call', {
    turn: 1, step: 3, callId: ToolCallId('malformed-status-call'), name: 'report_activity_responsibility_status', arguments: '{',
  })
  await expect(registered!.definition.execute(args, { ...execution, callId: ToolCallId('malformed-status-call'), sourceEventSeq: malformedArguments.seq }))
    .rejects.toThrow('not bound to the current logged tool call')
  const differentArguments = test.session.append('tool/call', {
    turn: 1, step: 4, callId: ToolCallId('different-arguments-status-call'), name: 'report_activity_responsibility_status',
    arguments: JSON.stringify({ ...args, summary: 'Different logged report.' }),
  })
  await expect(registered!.definition.execute(args, {
    ...execution,
    callId: ToolCallId('different-arguments-status-call'),
    sourceEventSeq: differentArguments.seq,
  })).rejects.toThrow('not bound to the current logged tool call')
  expect(test.ctx.homeActivityResponsibilities.get(activity.id, proposal.responsibilityId)?.facts.map(fact => fact.kind))
    .toEqual(['proposed', 'confirmed', 'dispatch-attempted', 'dispatch-settled'])
  expect(test.ctx.homeActivityResponsibilities.listTargetStatusReports(activity.id, proposal.responsibilityId)).toHaveLength(1)
})

it('finds an old dispatched prompt through bounded asynchronous Session history pages', async () => {
  const test = await harness()
  const activity = await test.ctx.homeActivities.create({
    name: 'Paginated target report', objective: 'Verify reports against the original dispatched prompt.',
    boundaries: { inScope: ['Report progress.'], outOfScope: ['Do not dispatch more work.'] },
  })
  const proposal = await test.ctx.homeActivityResponsibilities.createProposal({
    activityId: activity.id,
    requestId: activityResponsibilityRequestId('00000000-0000-4000-8000-000000000821'),
    coordinatingSessionId: test.secondaryAgent.id,
    sourceEventSeq: 3,
    target: { workspaceId: WorkspaceId('00000000-0000-4000-8000-000000000011'), sessionId: test.agent.session.id },
    task: 'Report the progress of the selected parser task.',
    inScope: ['Report milestones.'],
    outOfScope: ['Do not perform more work.'],
    expectedOutcome: 'A target-authored status report.',
    prerequisites: [],
    conflictingWork: [],
  })
  await test.ctx.homeActivityResponsibilities.confirm({
    activityId: activity.id,
    responsibilityId: proposal.responsibilityId,
    requestId: activityResponsibilityRequestId('00000000-0000-4000-8000-000000000822'),
    proposalFactId: proposal.id,
    proposal: proposal.proposal,
    principal: { kind: 'owner' },
  })
  const promptRequestId = activityResponsibilityRequestId('00000000-0000-4000-8000-000000000823')
  await test.ctx.homeActivityResponsibilities.beginDispatch({
    activityId: activity.id, responsibilityId: proposal.responsibilityId, promptRequestId,
  })
  await test.ctx.homeActivityResponsibilities.settleDispatch({
    activityId: activity.id, responsibilityId: proposal.responsibilityId, promptRequestId, outcome: 'accepted',
  })
  test.session.append('user/message', createUserMessage({
    content: [{ type: 'text', text: 'Exact dispatched assignment.' }],
    source: { kind: 'user', rpcId: brandString<SessionRequestId>(String(promptRequestId)) },
  }), { surfaceOp: 'append' })
  for (let index = 0; index < 55; index++) {
    test.session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: `Later target context ${index}.` }],
      source: { kind: 'user' },
    }), { surfaceOp: 'append' })
  }
  const args = {
    activityId: String(activity.id),
    responsibilityId: String(proposal.responsibilityId),
    status: 'progress',
    summary: 'The assigned parser work has an initial milestone.',
  }
  const callId = ToolCallId('paginated-status-report-call')
  const callEvent = test.session.append('tool/call', {
    turn: 1, step: 1, callId, name: 'report_activity_responsibility_status', arguments: JSON.stringify(args),
  })
  const registered = test.registeredTools.get('report_activity_responsibility_status')
  if (registered === undefined) throw new Error('Target status tool was not registered.')
  await registered.definition.execute(args, {
    token: Symbol() as ToolExecutionToken,
    callId,
    rootCallId: callId,
    name: 'report_activity_responsibility_status',
    arguments: args,
    agent: test.agent,
    signal: new AbortController().signal,
    sourceEventSeq: callEvent.seq,
    deferContext() {},
    concludeTurn() {},
  })
  expect(test.sessionHistoryReads.map(request => request.beforeSeq)).toHaveLength(2)
  expect(test.ctx.homeActivityResponsibilities.listTargetStatusReports(activity.id, proposal.responsibilityId))
    .toMatchObject([{ promptRequestId, sourceEventSeq: callEvent.seq }])
})

it('reconsiders one exact historical brief and recovers its attributed advisory decision in another Session', async () => {
  const test = await harness()
  const activity = await test.ctx.homeActivities.create({
    name: 'Sensemaking integration',
    objective: 'Improve the practical integration of Sensemaking capabilities into DeepSeek Harness development workflows.',
    boundaries: { inScope: ['Reconsider saved strategic evidence.'], outOfScope: ['Do not implement automatically.'] },
  })
  const source = await saveSourceBrief(test, activity.id)
  const startActivation = vi.spyOn(test.ctx.subagents, 'startActivation')
  const question = 'Should the next step retain the existing Skill path or build an adapter?'
  const recorderRegistration = test.registeredTools.get('record_activity_strategic_deliberation')
  const recorderWhen = recorderRegistration?.options.when
  expect(recorderWhen?.({ agent: test.agent } as never)).toBe(false)
  const queued = await run(test, ` consider ${activity.id} ${source.revision} ${question}`)
  expect(queued.kind).toBe('success')
  expect(queued.text).toContain(`brief revision ${source.revision}`)
  expect(queued.text).toContain('No repository source or registered Workspace content was read')
  expect(test.skillLookups.slice(-2).map(lookup => lookup.scope)).toEqual([test.agent, test.agent])
  expect((await run(test, ` assess ${activity.id} ${[...test.workspaces.keys()].join(' ')}`)).text)
    .toContain('unfinished Activity Strategic Deliberation')
  expect(test.steeredMessages).toHaveLength(1)
  const message = test.steeredMessages[0]
  if (message === undefined) throw new Error('Historical reconsideration did not enter the Session log')
  const text = message.content.map(block => block.type === 'text' ? block.text : '').join('\n')
  expect(text).toContain('historical Activity Strategic Brief')
  expect(text).toContain(source.id)
  expect(text).toContain('historical-source-session')
  expect(text).toContain(source.repositories[0]?.revision)
  expect(text).toContain(question)
  expect(text).toContain('Loaded Sensemaking Skill: strategic-repository-analysis')
  expect(text).toContain('Do not read repository source or Workspace content')
  expect(text).toContain('The loaded Skill files below are the only files read for this request')
  claimSteered(test.ctx, test.agent, test.steeredMessages)
  expect(recorderWhen?.({ agent: test.agent } as never)).toBe(true)
  const otherAgentInSession = { ...test.agent, id: brandString('other-agent-in-reentry-session') } as Agent
  expect(recorderWhen?.({ agent: otherAgentInSession } as never)).toBe(false)
  expect(guardDenial(test, 'shell', 'reentry-other-agent-guard', otherAgentInSession)).toContain('another Agent')
  expect(guardDenial(test, 'coordinate_repositories', 'reentry-no-read')).toContain('Only the Activity Strategic Deliberation recorder')
  expect(guardDenial(test, 'shell', 'reentry-no-shell')).toContain('Only the Activity Strategic Deliberation recorder')
  expect(guardDenial(test, 'start_subagent', 'reentry-no-delegation')).toContain('Only the Activity Strategic Deliberation recorder')
  expect(guardDenial(test, 'record_activity_strategic_deliberation', 'reentry-recorder-allowed')).toBeUndefined()

  const recorder = test.registeredTools.get('record_activity_strategic_deliberation')?.definition
  if (recorder?.execute === undefined) throw new Error('Activity Strategic Deliberation recorder was not registered')
  const requestId = /Request ID: ([0-9a-f-]{36})/u.exec(text)?.[1]
  if (requestId === undefined) throw new Error('Deliberation request id was not included in the Session instruction')
  const conclusionJson = JSON.stringify({
    decisionQuestion: question,
    outcome: 'next-responsibility',
    disposition: 'adapt',
    proposedResponsibility: 'Use the existing Skill interface once and record any concrete retrieval gap.',
    scope: 'within-activity',
    rationale: 'The historical sources support a bounded use but do not prove present retrieval quality.',
    evidenceUses: [
      { evidenceId: 'E1', treatment: 'supports', rationale: 'The original brief is persisted and can be recovered.' },
      { evidenceId: 'E2', treatment: 'limits', rationale: 'The Skill text does not establish runtime retrieval effectiveness.' },
    ],
    uncertaintyReviews: [{ uncertaintyId: 'U1', treatment: 'remains-open', rationale: 'No new source observation was made.' }],
    newUncertainties: [{ id: 'N1', statement: 'A future real use may expose missing context.', evidenceIds: ['E1'] }],
  })
  const savedResult = await recorder.execute(
    { requestId, conclusionJson },
    { agent: test.agent, callId: ToolCallId('strategic-deliberation-call'), signal: new AbortController().signal } as never,
  )
  expect(savedResult).toMatchObject({ saved: true, revision: 1 })
  const saved = test.ctx.homeActivityStrategicDeliberations.list(activity.id)[0]
  expect(saved).toMatchObject({
    sourceEpisodeId: source.id,
    sourceEpisodeRevision: source.revision,
    sourceEpisodeSessionId: source.originSessionId,
    originSessionId: String(test.session.id),
    producer: 'dsh-active-agent',
    outcome: 'next-responsibility',
    disposition: 'adapt',
  })
  expect((await run(test, ` open ${activity.id}`)).text).toContain('1 deliberation revision saved')
  expect(recorderWhen?.({ agent: test.agent } as never)).toBe(false)
  expect(renderActivityStrategicDeliberation(saved!, undefined).join('\n'))
    .toContain(`The original brief is unavailable; stored source brief ${source.id}, revision ${source.revision}, remains recorded.`)
  expect(renderActivityStrategicDeliberation(saved!, source).join('\n'))
    .toContain('Authority: this is advice only; it does not authorize or start work, change Activity scope, or grant permissions.')
  const ownerDecision = { ...saved!, outcome: 'owner-decision' as const, disposition: 'escalate' as const, proposedResponsibility: null, scope: 'owner-decision' as const }
  expect(renderActivityStrategicDeliberation(ownerDecision, source).join('\n'))
    .toContain('Outcome: owner-decision requested')
  expect(renderActivityStrategicDeliberation({ ...ownerDecision, outcome: 'thesis-review' as const }, source).join('\n'))
    .toContain('Outcome: thesis-review requested')
  expect(renderActivityStrategicDeliberation(saved!, {
    ...source,
    evidence: source.evidence.map(evidence => ({ ...evidence, lineStart: 7 })),
  }).join('\n')).toContain(`${source.evidence[0]?.path}:7`)
  const noSelection = await test.ctx.homeActivityStrategicDeliberations.record({
    activityId: activity.id,
    originSessionId: String(test.session.id),
    requestId: randomUUID(),
    sourceEpisodeId: source.id,
    sourceEpisodeRevision: source.revision,
    decisionQuestion: 'Should we defer without choosing a responsibility?',
    outcome: 'no-selection',
    disposition: 'reject',
    proposedResponsibility: null,
    scope: 'within-activity',
    rationale: 'The previous recommendation does not answer the present question.',
    evidenceUses: [],
    uncertaintyReviews: [],
    newUncertainties: [],
    skillDigests: saved!.skillDigests,
    requestedAt: new Date().toISOString(),
  })
  expect(renderActivityStrategicDeliberation(noSelection, source).join('\n'))
    .toContain('- No prior evidence identifier was cited.')
  expect(renderActivityStrategicDeliberation(noSelection, source).join('\n'))
    .toContain('Proposed responsibility: none selected')
  const unlinkedUncertainty = await test.ctx.homeActivityStrategicDeliberations.record({
    activityId: activity.id,
    originSessionId: String(test.session.id),
    requestId: randomUUID(),
    sourceEpisodeId: source.id,
    sourceEpisodeRevision: source.revision,
    decisionQuestion: 'What remains uncertain without current source checks?',
    outcome: 'no-selection',
    disposition: 'defer',
    proposedResponsibility: null,
    scope: 'within-activity',
    rationale: 'Historical state is insufficient for a current choice.',
    evidenceUses: [],
    uncertaintyReviews: [],
    newUncertainties: [{ id: 'N1', statement: 'Current repository state remains unknown.', evidenceIds: [] }],
    skillDigests: noSelection.skillDigests,
    requestedAt: new Date().toISOString(),
  })
  expect(renderActivityStrategicDeliberation(unlinkedUncertainty, source).join('\n'))
    .toContain('Historical evidence: none')
  expect(test.ctx.homeActivityStrategicEpisodes.list(activity.id)).toEqual([source])
  expect(startActivation).not.toHaveBeenCalled()
  expect(guardDenial(test, 'shell', 'reentry-shell-after-save')).toContain('is saved')
  await expect(recorder.execute(
    { requestId, conclusionJson },
    { agent: test.agent, callId: ToolCallId('saved-recorder-call'), signal: new AbortController().signal } as never,
  )).rejects.toThrow('does not match a live explicit request')
  test.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  expect(guardDenial(test, 'shell', 'reentry-shell-after-turn-end')).toBeUndefined()
  await expect(recorder.execute(
    { requestId, conclusionJson },
    { agent: test.agent, callId: ToolCallId('settled-recorder-call'), signal: new AbortController().signal } as never,
  )).rejects.toThrow('does not match a live explicit request')

  const listed = await run(test, ` decisions ${activity.id}`, test.secondaryAgent)
  expect(listed.text).toContain(`source brief ${source.revision} (${source.id})`)
  const reopened = await run(test, ` decision ${activity.id} 1`, test.secondaryAgent)
  expect(reopened.text).toContain('agent-authored advisory')
  expect(reopened.text).toContain(`Source brief ${source.id}, revision ${source.revision}`)
  expect(reopened.text).toContain('E2 (limits)')
  expect(reopened.text).toContain('Repository state has not been re-read')
  expect(reopened.text).toContain('not an owner decision')
  expect((await run(test, ` decision ${activity.id} 99`, test.secondaryAgent)).text)
    .toContain('has no saved strategic deliberation revision 99')
  const opened = await run(test, ` open ${activity.id}`, test.secondaryAgent)
  expect(opened.text).toContain('Strategic Deliberations (agent-authored advisory')
  expect(opened.text).toContain('Latest decision 3: no-selection/defer;')
  expect(opened.text).toContain('3 deliberation revisions saved')
  expect(startActivation).not.toHaveBeenCalled()
})

it('reports a missing optional Skill registry without starting either strategic operation', async () => {
  const test = await harness({ skillsAvailable: false })
  const activity = await test.ctx.homeActivities.create({
    name: 'Missing Skill registry',
    objective: 'Keep the command available when the application has no Skill provider.',
    boundaries: { inScope: ['Report unavailable strategic reasoning.'], outOfScope: ['Do not start work.'] },
  })
  const source = await saveSourceBrief(test, activity.id)

  const reconsideration = await run(test, ` consider ${activity.id} ${source.revision} What is still warranted?`)
  expect(reconsideration).toMatchObject({ kind: 'error' })
  expect(reconsideration.text).toContain('DSH Skill registry is unavailable')

  const assessment = await run(test, ` assess ${activity.id} ${[...test.workspaces.keys()].join(' ')}`)
  expect(assessment).toMatchObject({ kind: 'error' })
  expect(assessment.text).toContain('DSH Skill registry is unavailable')
  expect(test.steeredMessages).toEqual([])
  expect(test.ctx.homeActivityStrategicDeliberations.list(activity.id)).toEqual([])
  expect(test.ctx.homeActivityStrategicEpisodes.list(activity.id)).toEqual([source])
})

it('cancels an unfinished reconsideration without saving or starting work', async () => {
  const test = await harness()
  const activity = await test.ctx.homeActivities.create({
    name: 'Cancellation test', objective: 'Check safe cancellation.',
    boundaries: { inScope: ['Reconsider a saved brief.'], outOfScope: ['Do not delegate.'] },
  })
  const source = await saveSourceBrief(test, activity.id)
  const queued = await run(test, ` consider ${activity.id} ${source.revision} Is this still warranted?`)
  expect(queued.kind).toBe('success')
  const requestId = /Request ID: ([0-9a-f-]{36})/u.exec(test.steeredMessages[0]?.content
    .filter(block => block.type === 'text').map(block => block.text).join('\n') ?? '')?.[1]
  if (requestId === undefined) throw new Error('The reconsideration did not retain its explicit request id')
  const recorder = test.registeredTools.get('record_activity_strategic_deliberation')?.definition
  if (recorder?.execute === undefined) throw new Error('The deliberation recorder was not registered')
  expect((await run(test, ' consider cancel')).text).toContain('before a turn claimed it')
  expect(test.agent.inbox.nextStep).toEqual([])
  expect(test.registeredTools.get('record_activity_strategic_deliberation')?.options.when?.({ agent: test.agent } as never)).toBe(false)
  expect(test.ctx.homeActivityStrategicDeliberations.list(activity.id)).toEqual([])
  expect(guardDenial(test, 'shell', 'reentry-after-unclaimed-cancel')).toBeUndefined()

  expect(await run(test, ` consider ${activity.id} ${source.revision} Is this still warranted?`)).toMatchObject({ kind: 'success' })
  claimSteered(test.ctx, test.agent, test.steeredMessages)
  expect((await run(test, ' consider cancel')).text).toContain('An active model turn may still finish, but the recorder and execution tools remain blocked.')
  expect(guardDenial(test, 'shell', 'reentry-after-claimed-cancel')).toContain('canceled or could not be confirmed')
  test.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  expect(guardDenial(test, 'shell', 'reentry-after-cancel-turn-end')).toBeUndefined()
  await expect(recorder.execute(
    { requestId, conclusionJson: validDeliberationJson('Is this still warranted?') },
    { agent: test.agent, callId: ToolCallId('canceled-recorder-call'), signal: new AbortController().signal } as never,
  )).rejects.toThrow('does not match a live explicit request')
})

it('keeps an unclaimed reconsideration guarded across an unrelated turn end', async () => {
  const test = await harness()
  const activity = await test.ctx.homeActivities.create({
    name: 'Unrelated turn end', objective: 'Do not release a queued request when another turn ends.',
    boundaries: { inScope: ['Reconsider saved evidence.'], outOfScope: ['Do not execute work.'] },
  })
  const source = await saveSourceBrief(test, activity.id)
  expect(await run(test, ` consider ${activity.id} ${source.revision} Is this still warranted?`)).toMatchObject({ kind: 'success' })
  expect(test.agent.inbox.nextStep).toHaveLength(1)
  test.session.append('turn/end', { turn: 1, reason: { kind: 'aborted', reason: { kind: 'user' } } })
  expect(guardDenial(test, 'shell', 'unrelated-turn-end-guard')).toContain('no model turn has claimed it')
  expect(test.agent.inbox.nextStep).toHaveLength(1)

  claimSteered(test.ctx, test.agent, test.steeredMessages, 2)
  test.session.append('turn/end', { turn: 2, reason: { kind: 'completed' } })
  expect(guardDenial(test, 'shell', 'claimed-turn-end-release')).toBeUndefined()
})

it('removes an unclaimed expired request when another Session starts', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  try {
    const test = await harness()
    const activity = await test.ctx.homeActivities.create({
      name: 'Unclaimed expiry', objective: 'Drop a queued request that no turn claimed.',
      boundaries: { inScope: ['Reconsider saved evidence.'], outOfScope: ['Do not execute work.'] },
    })
    const source = await saveSourceBrief(test, activity.id)
    const line = ` consider ${activity.id} ${source.revision} Is this still warranted?`
    expect(await run(test, line, test.agent)).toMatchObject({ kind: 'success' })
    const startedAt = Date.now()
    vi.setSystemTime(startedAt + 45 * 60 * 1000 + 1)
    expect(await run(test, `${line.replace('Is this', 'Is a new assessment')}`, test.secondaryAgent)).toMatchObject({ kind: 'success' })
    expect(guardDenial(test, 'shell', 'unclaimed-expiry-release', test.agent)).toBeUndefined()
    expect(test.agent.inbox.nextStep).toEqual([])
    expect(guardDenial(test, 'shell', 'unclaimed-expiry-new-session', test.secondaryAgent))
      .toContain('no model turn has claimed it')
    claimSteered(test.ctx, test.secondaryAgent, test.secondarySteeredMessages)
    test.secondarySession.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    expect(guardDenial(test, 'shell', 'unclaimed-expiry-finished', test.secondaryAgent)).toBeUndefined()
  } finally {
    vi.useRealTimers()
  }
})

it('releases a reconsideration when its inbox message is discarded or its Agent is disposed', async () => {
  const test = await harness()
  const activity = await test.ctx.homeActivities.create({
    name: 'Inbox lifecycle', objective: 'Release only when the queued request is safely removed.',
    boundaries: { inScope: ['Reconsider saved evidence.'], outOfScope: ['Do not execute work.'] },
  })
  const source = await saveSourceBrief(test, activity.id)
  expect(await run(test, ` consider ${activity.id} ${source.revision} Is this still warranted?`)).toMatchObject({ kind: 'success' })
  const discarded = test.steeredMessages.at(-1)
  if (discarded === undefined) throw new Error('The reconsideration did not queue a message')
  test.ctx.emit('agent/inbox/discarded', {
    agent: test.agent,
    message: createUserMessage({ content: [{ type: 'text', text: 'An unrelated inbox message.' }], source: { kind: 'user' } }),
  })
  expect(guardDenial(test, 'shell', 'unrelated-discard-guard')).toContain('no model turn has claimed it')
  test.agent.inbox.remove(discarded.id)
  test.ctx.emit('agent/inbox/discarded', { agent: test.agent, message: discarded })
  expect(guardDenial(test, 'shell', 'discarded-message-release')).toBeUndefined()

  expect(await run(test, ` consider ${activity.id} ${source.revision} Is this still warranted?`)).toMatchObject({ kind: 'success' })
  const disposed = test.steeredMessages.at(-1)
  if (disposed === undefined) throw new Error('The follow-up reconsideration did not queue a message')
  test.ctx.emit('agent/disposed', { agent: { ...test.agent, id: SessionId('other-agent') } })
  expect(guardDenial(test, 'shell', 'other-agent-dispose-guard')).toContain('no model turn has claimed it')
  test.ctx.emit('agent/disposed', { agent: test.agent })
  expect(guardDenial(test, 'shell', 'disposed-agent-release')).toBeUndefined()
})

it('removes an unclaimed queued request when the command plugin unloads', async () => {
  const test = await harness()
  const activity = await test.ctx.homeActivities.create({
    name: 'Unload queued request', objective: 'Do not leave a queued instruction without its guard.',
    boundaries: { inScope: ['Reconsider saved evidence.'], outOfScope: ['Do not execute work.'] },
  })
  const source = await saveSourceBrief(test, activity.id)
  expect(await run(test, ` consider ${activity.id} ${source.revision} Is this still warranted?`)).toMatchObject({ kind: 'success' })
  await test.commandFiber.dispose()
  expect(test.agent.inbox.nextStep).toEqual([])
  expect(guardDenial(test, 'shell', 'unload-queued-release')).toBeUndefined()
  expect(test.toolGuards).toHaveLength(0)
})

it('removes an orphaned queued reconsideration when the Agent is created or the command registers', async () => {
  const test = await harness()
  const activity = await test.ctx.homeActivities.create({
    name: 'Orphan sweep', objective: 'Remove only unowned reconsideration messages.',
    boundaries: { inScope: ['Reconsider saved evidence.'], outOfScope: ['Do not execute work.'] },
  })
  const source = await saveSourceBrief(test, activity.id)
  const message = createUserMessage({
    content: [{
      type: 'text',
      text: 'The user explicitly asked for an advisory reconsideration. Request ID: 00000000-0000-4000-8000-000000000099.\nDecision question: Is this still warranted?\nCurrent Activity identity: fixture.',
    }],
    source: { kind: 'user' },
  })
  const ordinary = createUserMessage({ content: [{ type: 'text', text: 'An ordinary queued message.' }], source: { kind: 'user' } })
  const lookalike = createUserMessage({
    content: [{ type: 'text', text: 'The user explicitly asked for an advisory reconsideration. Request ID: not-a-request-id.' }],
    source: { kind: 'user' },
  })
  test.agent.inbox.append('next-step', message)
  test.agent.inbox.append('next-step', ordinary)
  test.agent.inbox.append('next-step', lookalike)
  test.ctx.emit('agent/created', { agent: test.agent, source: 'startup' })
  expect(test.agent.inbox.nextStep).toEqual([ordinary, lookalike])

  expect(await run(test, ` consider ${activity.id} ${source.revision} Is this still warranted?`)).toMatchObject({ kind: 'success' })
  const activeMarker = createUserMessage({
    content: [{
      type: 'text',
      text: 'The user explicitly asked for an advisory reconsideration. Request ID: 00000000-0000-4000-8000-000000000098.\nDecision question: Still active?\nCurrent Activity identity: fixture.',
    }],
    source: { kind: 'user' },
  })
  test.agent.inbox.append('next-step', activeMarker)
  test.ctx.emit('agent/created', { agent: test.agent, source: 'startup' })
  expect(test.agent.inbox.nextStep).toContainEqual(activeMarker)
})

it('rejects stale or missing selections and keeps Skill setup guarded through cancellation', async () => {
  const test = await harness()
  const activity = await test.ctx.homeActivities.create({
    name: 'Selection failures', objective: 'Require an exact saved brief before reconsideration.',
    boundaries: { inScope: ['Reconsider one saved revision.'], outOfScope: ['Do not execute work.'] },
  })
  const source = await saveSourceBrief(test, activity.id)
  expect((await run(test, ` decisions ${activity.id}`)).text).toContain('No saved strategic deliberations')
  expect((await run(test, ` brief ${activity.id} 9007199254740992`)).text).toContain('Usage: /activity')
  const [workspaceId, secondWorkspaceId] = [...test.workspaces.keys()]
  if (workspaceId === undefined || secondWorkspaceId === undefined) throw new Error('The test requires two registered Workspaces')
  expect((await run(test, ` assess not-a-uuid ${workspaceId} ${secondWorkspaceId}`)).text)
    .toContain('Activity id must be a UUID')
  expect((await run(test, ` assess ${activity.id} not-a-uuid ${secondWorkspaceId}`)).text)
    .toContain('Workspace ids must be UUIDs')
  expect((await run(test, ` consider not-a-uuid ${source.revision} Choose next step`)).text)
    .toContain('Activity id must be a UUID')
  expect((await run(test, ` consider ${activity.id} ${source.revision}`)).text)
    .toContain('A decision question is required')
  expect((await run(test, ` consider ${activity.id} 9007199254740992 Choose a next responsibility`)).text)
    .toContain('Usage: /activity')
  expect((await run(test, ` consider ${activity.id} ${source.revision} ${'x'.repeat(2_001)}`)).text)
    .toContain('Usage: /activity')
  expect((await run(test, ` decision ${activity.id} 9007199254740992`)).text)
    .toContain('Usage: /activity')
  expect((await run(test, ' consider cancel')).text).toContain('No unfinished Activity Strategic Deliberation')
  expect((await run(test, ' consider 00000000-0000-4000-8000-000000000099 1 Choose next step')).text)
    .toContain('No saved Activity has id')
  expect((await run(test, ` consider ${activity.id} 2 Choose next step`)).text)
    .toContain('has no saved strategic brief revision 2')
  const detachedAgent = { ...test.agent, id: brandString('detached-agent') } as Agent
  expect((await run(test, ` consider ${activity.id} ${source.revision} Choose next step`, detachedAgent)).text)
    .toContain('requires the live requesting Agent')
  expect((await run(test, ' consider cancel', detachedAgent)).text)
    .toContain('Canceling strategic reconsideration requires the live requesting Agent')

  const assessment = await run(test, ` assess ${activity.id} ${[...test.workspaces.keys()].join(' ')}`)
  expect(assessment.kind).toBe('success')
  expect((await run(test, ` consider ${activity.id} ${source.revision} Choose next step`)).text)
    .toContain('unfinished Activity Strategic Brief assessment')
  await run(test, ' assess cancel')
  test.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })

  const originalGet = test.skills.get.bind(test.skills)
  const skillFailure = vi.spyOn(test.skills, 'get').mockRejectedValueOnce(new Error('unavailable'))
  expect((await run(test, ` consider ${activity.id} ${source.revision} Choose next step`)).text)
    .toContain('Sensemaking Skills could not be loaded')
  expect(skillFailure).toHaveBeenCalled()

  let releaseSkills!: () => void
  let signalSkillsRequested!: () => void
  const skillGate = new Promise<void>((resolve) => { releaseSkills = resolve })
  const skillsRequested = new Promise<void>((resolve) => { signalSkillsRequested = resolve })
  vi.spyOn(test.skills, 'get').mockImplementation(async (name) => {
    signalSkillsRequested()
    await skillGate
    return originalGet(name)
  })
  const starting = run(test, ` consider ${activity.id} ${source.revision} Choose next step`)
  await skillsRequested
  expect(guardDenial(test, 'shell', 'setup-loading-shell')).toContain('Skills are loading')
  const differentAgent = { ...test.agent, id: brandString('different-session-agent') } as Agent
  expect(guardDenial(test, 'shell', 'setup-other-agent', differentAgent)).toContain('another Agent')
  const noAgentExecution = { name: 'shell', callId: ToolCallId('no-agent-guard'), arguments: {}, signal: new AbortController().signal } as never
  expect(test.toolGuards.every(guard => guard(noAgentExecution) === undefined)).toBe(true)
  expect((await run(test, ' consider cancel')).text).toContain('Canceled strategic reconsideration setup')
  releaseSkills()
  await expect(starting).resolves.toMatchObject({ kind: 'error', text: expect.stringContaining('setup was canceled') })
  expect(test.steeredMessages).toHaveLength(1)
  expect(guardDenial(test, 'shell', 'setup-settled-shell')).toBeUndefined()

  vi.restoreAllMocks()
  let releaseOnUnload!: () => void
  let signalSetupOnUnload!: () => void
  const unloadGate = new Promise<void>((resolve) => { releaseOnUnload = resolve })
  const unloadingSetup = new Promise<void>((resolve) => { signalSetupOnUnload = resolve })
  vi.spyOn(test.skills, 'get').mockImplementation(async (name) => {
    signalSetupOnUnload()
    await unloadGate
    return originalGet(name)
  })
  const unloading = run(test, ` consider ${activity.id} ${source.revision} What remains warranted?`)
  await unloadingSetup
  await test.commandFiber.dispose()
  expect(test.toolGuards.length).toBeGreaterThan(0)
  releaseOnUnload()
  await expect(unloading).resolves.toMatchObject({ kind: 'error', text: expect.stringContaining('setup was canceled') })
  expect(test.toolGuards).toHaveLength(0)
})

it('validates recorder identity and contains structured and unexpected persistence failures', async () => {
  const test = await harness()
  const activity = await test.ctx.homeActivities.create({
    name: 'Recorder validation', objective: 'Record only a live advisory reconsideration.',
    boundaries: { inScope: ['Store one source-linked decision.'], outOfScope: ['Do not execute the recommendation.'] },
  })
  const source = await saveSourceBrief(test, activity.id)
  const question = 'Does the saved evidence justify one bounded next step?'
  await run(test, ` consider ${activity.id} ${source.revision} ${question}`)
  const requestText = test.steeredMessages[0]?.content.filter(block => block.type === 'text').map(block => block.text).join('\n') ?? ''
  const requestId = /Request ID: ([0-9a-f-]{36})/u.exec(requestText)?.[1]
  const recorder = test.registeredTools.get('record_activity_strategic_deliberation')?.definition
  if (requestId === undefined || recorder?.execute === undefined) throw new Error('The explicit request did not register its recorder')
  claimSteered(test.ctx, test.agent, test.steeredMessages)
  const executeRecorder = (arguments_: unknown, agent: Agent | null = test.agent) => recorder.execute?.(
    arguments_,
    { agent: agent === null ? undefined : agent, callId: ToolCallId('validated-recorder-call'), signal: new AbortController().signal } as never,
  )
  const validJson = validDeliberationJson(question)

  await expect(executeRecorder({ requestId, conclusionJson: validJson }, null))
    .rejects.toThrow('requires the live requesting Agent')
  const differentAgent = { ...test.agent, id: brandString('other-recorder-agent') } as Agent
  const getAgent = test.ctx.agents.get.bind(test.ctx.agents)
  vi.spyOn(test.ctx.agents, 'get').mockImplementation(id => id === differentAgent.id ? differentAgent : getAgent(id))
  await expect(executeRecorder({ requestId, conclusionJson: validJson }, differentAgent))
    .rejects.toThrow('does not match a live explicit request')
  vi.restoreAllMocks()
  await expect(executeRecorder({ requestId: randomUUID(), conclusionJson: validJson }))
    .rejects.toThrow('does not match a live explicit request')
  await expect(executeRecorder({ requestId, conclusionJson: 'x'.repeat(64 * 1024 + 1) }))
    .rejects.toThrow('exceeds the 64 KiB limit')
  await expect(executeRecorder({ requestId, conclusionJson: '{' }))
    .rejects.toThrow('must be valid JSON')
  await expect(executeRecorder({ requestId, conclusionJson: '{}' }))
    .rejects.toThrow('was not saved')
  await expect(executeRecorder({ requestId, conclusionJson: validDeliberationJson('A different question') }))
    .rejects.toThrow('must preserve the explicitly requested decision question')

  vi.spyOn(test.ctx.homeActivityStrategicDeliberations, 'record')
    .mockRejectedValueOnce(new ActivityStrategicDeliberationError('invalid-deliberation', 'Known domain rejection.'))
    .mockRejectedValueOnce(new Error('Unexpected storage adapter failure.'))
  await expect(executeRecorder({ requestId, conclusionJson: validJson }))
    .rejects.toThrow('Known domain rejection. Inspect /activity decisions before retrying.')
  test.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })

  await run(test, ` consider ${activity.id} ${source.revision} Is a bounded next step still warranted?`)
  const nextText = test.steeredMessages.at(-1)?.content.filter(block => block.type === 'text').map(block => block.text).join('\n') ?? ''
  const nextRequestId = /Request ID: ([0-9a-f-]{36})/u.exec(nextText)?.[1]
  if (nextRequestId === undefined) throw new Error('The follow-up request did not retain its id')
  claimSteered(test.ctx, test.agent, test.steeredMessages, 2)
  await expect(recorder.execute(
    { requestId: nextRequestId, conclusionJson: validDeliberationJson('Is a bounded next step still warranted?') },
    { agent: test.agent, callId: ToolCallId('unexpected-storage-failure'), signal: new AbortController().signal } as never,
  )).rejects.toThrow('could not be confirmed in storage')
  test.session.append('turn/end', { turn: 2, reason: { kind: 'completed' } })
})

it('rejects the thirty-third concurrently pending reconsideration', async () => {
  const test = await harness()
  const activity = await test.ctx.homeActivities.create({
    name: 'Pending limit', objective: 'Keep pending requests bounded.',
    boundaries: { inScope: ['Reconsider saved evidence.'], outOfScope: ['Do not execute automatically.'] },
  })
  const source = await saveSourceBrief(test, activity.id)
  const agents = [test.agent]
  for (let index = 0; index < 32; index++) {
    const session = await createTestSession(test.ctx, SessionId(`pending-${randomUUID()}`), { meta: { cwd: process.cwd() } })
    const agent = { ...test.agent, id: session.id, session }
    test.ctx.agents.enter(agent)
    agents.push(agent)
  }
  const results = []
  for (const [index, agent] of agents.entries()) {
    results.push(await run(test, ` consider ${activity.id} ${source.revision} Which step is warranted?`, agent))
    if (index < 32) expect(results.at(-1)).toMatchObject({ kind: 'success' })
  }
  expect(results.at(-1)).toMatchObject({ kind: 'error', text: expect.stringContaining('Too many Activity Strategic Deliberations') })
  for (const agent of agents.slice(0, 32)) agent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
})

it('removes an unclaimed expired request at the request guard without another Session', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  try {
    const test = await harness()
    const activity = await test.ctx.homeActivities.create({
      name: 'Direct expiry guard', objective: 'Expire an old request even when no new request starts.',
      boundaries: { inScope: ['Reconsider historical evidence.'], outOfScope: ['Do not execute work.'] },
    })
    const source = await saveSourceBrief(test, activity.id)
    expect(await run(test, ` consider ${activity.id} ${source.revision} Is the old evidence still useful?`))
      .toMatchObject({ kind: 'success' })
    const start = Date.now()
    vi.setSystemTime(start + 45 * 60 * 1000 + 1)
    expect(guardDenial(test, 'shell', 'direct-expiry-guard')).toContain('request expired')
    expect(test.agent.inbox.nextStep).toEqual([])
    expect(guardDenial(test, 'shell', 'direct-expiry-cleaned')).toBeUndefined()
    expect(test.registeredTools.get('record_activity_strategic_deliberation')?.options.when?.({ agent: test.agent } as never)).toBe(false)
    expect(test.ctx.homeActivityStrategicDeliberations.list(activity.id)).toEqual([])
  } finally {
    vi.useRealTimers()
  }
})

it('stops oversized reconsideration context and reports a failed queue without leaving a guard', async () => {
  const test = await harness()
  const activity = await test.ctx.homeActivities.create({
    name: 'Context limits', objective: 'Reject strategic context that cannot fit safely.',
    boundaries: { inScope: ['Reconsider one saved brief.'], outOfScope: ['Do not execute work.'] },
  })
  const source = await saveSourceBrief(test, activity.id)
  const historicalInputs = JSON.stringify({
    activity: { id: activity.id, name: activity.name, objective: activity.objective, boundaries: activity.boundaries },
    sourceEpisode: source,
  })
  const maxBytes = 192 * 1024
  const originalGet = test.skills.get.bind(test.skills)
  vi.spyOn(test.skills, 'get').mockImplementation(async (name) => {
    const skill = await originalGet(name)
    return skill === undefined ? undefined : { ...skill, content: name === 'using-sensemaking' ? 'x'.repeat(maxBytes - Buffer.byteLength(historicalInputs) + 1) : '' }
  })
  expect((await run(test, ` consider ${activity.id} ${source.revision} Choose a warranted next step`)).text)
    .toContain('exceed the reconsideration context limit')
  vi.restoreAllMocks()

  vi.spyOn(test.skills, 'get').mockImplementation(async (name) => {
    const skill = await originalGet(name)
    return skill === undefined ? undefined : { ...skill, content: name === 'using-sensemaking' ? 'x'.repeat(maxBytes - Buffer.byteLength(historicalInputs) - 100) : '' }
  })
  expect((await run(test, ` consider ${activity.id} ${source.revision} Choose a warranted next step`)).text)
    .toContain('full reconsideration instruction exceeds the context limit')
  vi.restoreAllMocks()

  vi.spyOn(test.agent, 'steer').mockImplementation(() => { throw new Error('queue rejected') })
  expect((await run(test, ` consider ${activity.id} ${source.revision} Choose a warranted next step`)).text)
    .toContain('was not queued')
  expect(guardDenial(test, 'shell', 'failed-queue-released')).toBeUndefined()
})

it('keeps an expired deliberation guarded until its Session ends, including during unload', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  try {
    const test = await harness()
    const activity = await test.ctx.homeActivities.create({
      name: 'Expiration guard', objective: 'Keep expired requests guarded until their turns end.',
      boundaries: { inScope: ['Reconsider saved evidence.'], outOfScope: ['Do not execute work.'] },
    })
    const source = await saveSourceBrief(test, activity.id)
    const line = ` consider ${activity.id} ${source.revision} Which responsibility remains warranted?`
    const first = await run(test, line, test.agent)
    expect(first.kind).toBe('success')
    const recorderWhen = test.registeredTools.get('record_activity_strategic_deliberation')?.options.when
    claimSteered(test.ctx, test.agent, test.steeredMessages)
    expect(recorderWhen?.({ agent: test.agent } as never)).toBe(true)
    const startedAt = Date.now()

    vi.setSystemTime(startedAt + 45 * 60 * 1000 + 1)
    expect(guardDenial(test, 'shell', 'claimed-expiry-guard', test.agent)).toContain('request expired')
    expect(test.agent.inbox.nextStep).toEqual([])
    expect(await run(test, line, test.secondaryAgent)).toMatchObject({ kind: 'success' })
    claimSteered(test.ctx, test.secondaryAgent, test.secondarySteeredMessages)
    expect(recorderWhen?.({ agent: test.agent } as never)).toBe(false)
    expect(recorderWhen?.({ agent: test.secondaryAgent } as never)).toBe(true)

    for (const [name, callId] of [
      ['coordinate_repositories', 'expired-repository-read'],
      ['repository_read_file', 'expired-file-read'],
      ['shell', 'expired-shell'],
      ['subagent', 'expired-dsh-delegation'],
      ['subagent_oar', 'expired-provider-delegation'],
      ['record_activity_strategic_deliberation', 'expired-recorder'],
    ] as const) {
      expect(guardDenial(test, name, callId, test.agent)).toEqual(expect.stringContaining('canceled or could not be confirmed'))
    }
    const instruction = test.steeredMessages[0]?.content
      .filter(block => block.type === 'text').map(block => block.text).join('\n') ?? ''
    const requestId = /Request ID: ([0-9a-f-]{36})/u.exec(instruction)?.[1]
    const recorder = test.registeredTools.get('record_activity_strategic_deliberation')?.definition
    if (requestId === undefined || recorder?.execute === undefined) throw new Error('The expired request recorder was unavailable')
    await expect(recorder.execute(
      { requestId, conclusionJson: validDeliberationJson('Which responsibility remains warranted?') },
      { agent: test.agent, callId: ToolCallId('expired-recorder-execution'), signal: new AbortController().signal } as never,
    )).rejects.toThrow('does not match a live explicit request')

    test.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    expect(recorderWhen?.({ agent: test.agent } as never)).toBe(false)
    expect(guardDenial(test, 'shell', 'expired-session-ended', test.agent)).toBeUndefined()
    expect(guardDenial(test, 'shell', 'other-session-still-active', test.secondaryAgent))
      .toContain('Only the Activity Strategic Deliberation recorder')

    await test.commandFiber.dispose()
    expect(guardDenial(test, 'shell', 'unload-keeps-other-session-guarded', test.secondaryAgent))
      .toContain('canceled or could not be confirmed')
    test.secondarySession.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    expect(guardDenial(test, 'shell', 'unload-after-all-turns-end', test.secondaryAgent)).toBeUndefined()
    expect(test.toolGuards).toHaveLength(0)
  } finally {
    vi.useRealTimers()
  }
})

it('keeps an expired request guarded while its persistence write is unresolved', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  try {
    const test = await harness()
    const activity = await test.ctx.homeActivities.create({
      name: 'Persistence expiry', objective: 'Keep an in-progress write guarded until it settles.',
      boundaries: { inScope: ['Reconsider saved evidence.'], outOfScope: ['Do not execute work.'] },
    })
    const source = await saveSourceBrief(test, activity.id)
    const question = 'Which bounded responsibility remains warranted?'
    expect(await run(test, ` consider ${activity.id} ${source.revision} ${question}`)).toMatchObject({ kind: 'success' })
    const instruction = test.steeredMessages[0]?.content
      .filter(block => block.type === 'text').map(block => block.text).join('\n') ?? ''
    const requestId = /Request ID: ([0-9a-f-]{36})/u.exec(instruction)?.[1]
    if (requestId === undefined) throw new Error('The request instruction did not retain its opaque id')
    const recorder = test.registeredTools.get('record_activity_strategic_deliberation')?.definition
    if (recorder?.execute === undefined) throw new Error('The deliberation recorder was not registered')
    claimSteered(test.ctx, test.agent, test.steeredMessages)
    const conclusionJson = JSON.stringify({
      decisionQuestion: question,
      outcome: 'next-responsibility',
      disposition: 'retain',
      proposedResponsibility: 'Use the saved evidence for one bounded assessment.',
      scope: 'within-activity',
      rationale: 'The cited historical evidence supports a bounded next step.',
      evidenceUses: [{ evidenceId: 'E1', treatment: 'supports', rationale: 'It records the saved Activity intent.' }],
      uncertaintyReviews: [{ uncertaintyId: 'U1', treatment: 'remains-open', rationale: 'No newer observation was made.' }],
      newUncertainties: [],
    })
    let releaseWrite!: () => void
    let signalWriteStarted!: () => void
    const writeGate = new Promise<void>((resolve) => { releaseWrite = resolve })
    const writeStarted = new Promise<void>((resolve) => { signalWriteStarted = resolve })
    const persist = test.ctx.homeActivityStrategicDeliberations.record.bind(test.ctx.homeActivityStrategicDeliberations)
    vi.spyOn(test.ctx.homeActivityStrategicDeliberations, 'record').mockImplementation(async (request) => {
      signalWriteStarted()
      await writeGate
      return persist(request)
    })
    const saving = recorder.execute(
      { requestId, conclusionJson },
      { agent: test.agent, callId: ToolCallId('expiry-during-persistence'), signal: new AbortController().signal } as never,
    )
    await writeStarted
    expect(test.registeredTools.get('record_activity_strategic_deliberation')?.options.when?.({ agent: test.agent } as never)).toBe(false)
    await expect(recorder.execute(
      { requestId, conclusionJson },
      { agent: test.agent, callId: ToolCallId('concurrent-deliberation-save'), signal: new AbortController().signal } as never,
    )).rejects.toThrow('does not match a live explicit request')
    expect((await run(test, ' consider cancel')).text).toContain('save has started and cannot be canceled safely')
    const saveBeganAt = Date.now()

    vi.setSystemTime(saveBeganAt + 45 * 60 * 1000 + 1)
    expect(await run(test, ` consider ${activity.id} ${source.revision} Is a new responsibility warranted?`, test.secondaryAgent))
      .toMatchObject({ kind: 'success' })
    claimSteered(test.ctx, test.secondaryAgent, test.secondarySteeredMessages)
    for (const [name, callId] of [
      ['coordinate_repositories', 'saving-expired-repository-read'],
      ['shell', 'saving-expired-shell'],
      ['subagent', 'saving-expired-delegation'],
      ['subagent_oar', 'saving-expired-provider'],
    ] as const) {
      expect(guardDenial(test, name, callId, test.agent))
        .toEqual(expect.stringContaining('Only the Activity Strategic Deliberation recorder'))
    }

    test.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    expect(guardDenial(test, 'shell', 'saving-ended-session-still-guarded', test.agent))
      .toContain('Only the Activity Strategic Deliberation recorder')
    releaseWrite()
    await expect(saving).resolves.toMatchObject({ saved: true, revision: 1 })
    expect(test.registeredTools.get('record_activity_strategic_deliberation')?.options.when?.({ agent: test.agent } as never)).toBe(false)
    expect(test.ctx.homeActivityStrategicDeliberations.list(activity.id)).toHaveLength(1)
    expect(guardDenial(test, 'shell', 'saving-ended-session-released', test.agent)).toBeUndefined()
    expect(guardDenial(test, 'shell', 'second-session-remains-isolated', test.secondaryAgent))
      .toContain('Only the Activity Strategic Deliberation recorder')

    test.secondarySession.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    expect(guardDenial(test, 'shell', 'second-session-released', test.secondaryAgent)).toBeUndefined()
  } finally {
    vi.useRealTimers()
  }
})

it('keeps an in-flight save guarded when its inbox message or Agent is removed', async () => {
  const test = await harness()
  const activity = await test.ctx.homeActivities.create({
    name: 'Save close race', objective: 'Do not release a guard before an in-flight save settles.',
    boundaries: { inScope: ['Record an advisory reconsideration.'], outOfScope: ['Do not execute work.'] },
  })
  const source = await saveSourceBrief(test, activity.id)
  const question = 'Which bounded responsibility remains warranted?'
  expect(await run(test, ` consider ${activity.id} ${source.revision} ${question}`)).toMatchObject({ kind: 'success' })
  const message = test.steeredMessages.at(-1)
  if (message === undefined) throw new Error('The reconsideration did not queue a message')
  const instruction = message.content.filter(block => block.type === 'text').map(block => block.text).join('\n')
  const requestId = /Request ID: ([0-9a-f-]{36})/u.exec(instruction)?.[1]
  if (requestId === undefined) throw new Error('The request instruction did not retain its opaque id')
  const recorder = test.registeredTools.get('record_activity_strategic_deliberation')?.definition
  if (recorder?.execute === undefined) throw new Error('The deliberation recorder was not registered')
  claimSteered(test.ctx, test.agent, test.steeredMessages)
  let releaseWrite!: () => void
  let signalWriteStarted!: () => void
  const writeGate = new Promise<void>((resolve) => { releaseWrite = resolve })
  const writeStarted = new Promise<void>((resolve) => { signalWriteStarted = resolve })
  const persist = test.ctx.homeActivityStrategicDeliberations.record.bind(test.ctx.homeActivityStrategicDeliberations)
  vi.spyOn(test.ctx.homeActivityStrategicDeliberations, 'record').mockImplementation(async (request) => {
    signalWriteStarted()
    await writeGate
    return persist(request)
  })
  const saving = recorder.execute(
    { requestId, conclusionJson: validDeliberationJson(question) },
    { agent: test.agent, callId: ToolCallId('save-close-race'), signal: new AbortController().signal } as never,
  )
  await writeStarted
  test.ctx.emit('agent/inbox/discarded', { agent: test.agent, message })
  expect(guardDenial(test, 'shell', 'save-discarded-guard', test.agent))
    .toContain('canceled or could not be confirmed')
  test.ctx.emit('agent/disposed', { agent: test.agent })
  expect(guardDenial(test, 'shell', 'save-disposed-guard', test.agent))
    .toContain('canceled or could not be confirmed')
  releaseWrite()
  await expect(saving).resolves.toMatchObject({ saved: true, revision: 1 })
  expect(guardDenial(test, 'shell', 'save-settled-guard', test.agent)).toBeUndefined()
  test.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  expect(guardDenial(test, 'shell', 'save-settled-turn-end', test.agent)).toBeUndefined()
})

it('preserves a successful in-flight save outcome during plugin disposal', async () => {
  const test = await harness()
  const activity = await test.ctx.homeActivities.create({
    name: 'Unload during save', objective: 'Retain a confirmed outcome while unloading.',
    boundaries: { inScope: ['Record an advisory reconsideration.'], outOfScope: ['Do not execute work.'] },
  })
  const source = await saveSourceBrief(test, activity.id)
  const question = 'Which bounded responsibility remains warranted?'
  expect(await run(test, ` consider ${activity.id} ${source.revision} ${question}`)).toMatchObject({ kind: 'success' })
  const instruction = test.steeredMessages[0]?.content
    .filter(block => block.type === 'text').map(block => block.text).join('\n') ?? ''
  const requestId = /Request ID: ([0-9a-f-]{36})/u.exec(instruction)?.[1]
  if (requestId === undefined) throw new Error('The request instruction did not retain its opaque id')
  const recorder = test.registeredTools.get('record_activity_strategic_deliberation')?.definition
  if (recorder?.execute === undefined) throw new Error('The deliberation recorder was not registered')
  claimSteered(test.ctx, test.agent, test.steeredMessages)
  const conclusionJson = validDeliberationJson(question)
  let releaseWrite!: () => void
  let signalWriteStarted!: () => void
  const writeGate = new Promise<void>((resolve) => { releaseWrite = resolve })
  const writeStarted = new Promise<void>((resolve) => { signalWriteStarted = resolve })
  const persist = test.ctx.homeActivityStrategicDeliberations.record.bind(test.ctx.homeActivityStrategicDeliberations)
  vi.spyOn(test.ctx.homeActivityStrategicDeliberations, 'record').mockImplementation(async (request) => {
    signalWriteStarted()
    await writeGate
    return persist(request)
  })
  const saving = recorder.execute(
    { requestId, conclusionJson },
    { agent: test.agent, callId: ToolCallId('unload-during-deliberation-save'), signal: new AbortController().signal } as never,
  )
  await writeStarted

  await test.commandFiber.dispose()
  expect(guardDenial(test, 'shell', 'unload-keeps-save-guarded', test.agent))
    .toContain('Only the Activity Strategic Deliberation recorder')
  releaseWrite()
  await expect(saving).resolves.toMatchObject({ saved: true, revision: 1 })
  expect(test.ctx.homeActivityStrategicDeliberations.list(activity.id)).toHaveLength(1)
  expect(guardDenial(test, 'shell', 'unload-reports-successful-save', test.agent))
    .toContain('This Activity Strategic Deliberation is saved')

  test.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  expect(guardDenial(test, 'shell', 'unload-releases-after-settlement', test.agent)).toBeUndefined()
  expect(test.toolGuards).toHaveLength(0)
})

it('keeps a saved deliberation terminal through cancel, expiry, and unload', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  try {
    const test = await harness()
    const activity = await test.ctx.homeActivities.create({
      name: 'Saved terminal state', objective: 'Keep a confirmed deliberation authoritative before turn end.',
      boundaries: { inScope: ['Reconsider saved evidence.'], outOfScope: ['Do not execute work.'] },
    })
    const source = await saveSourceBrief(test, activity.id)
    const question = 'Which bounded responsibility remains warranted?'
    expect(await run(test, ` consider ${activity.id} ${source.revision} ${question}`)).toMatchObject({ kind: 'success' })
    const instruction = test.steeredMessages[0]?.content
      .filter(block => block.type === 'text').map(block => block.text).join('\n') ?? ''
    const requestId = /Request ID: ([0-9a-f-]{36})/u.exec(instruction)?.[1]
    if (requestId === undefined) throw new Error('The request instruction did not retain its opaque id')
    const recorder = test.registeredTools.get('record_activity_strategic_deliberation')?.definition
    if (recorder?.execute === undefined) throw new Error('The deliberation recorder was not registered')
    claimSteered(test.ctx, test.agent, test.steeredMessages)
    await expect(recorder.execute(
      { requestId, conclusionJson: validDeliberationJson(question) },
      { agent: test.agent, callId: ToolCallId('saved-before-cancel'), signal: new AbortController().signal } as never,
    )).resolves.toMatchObject({ saved: true, revision: 1 })
    expect(test.ctx.homeActivityStrategicDeliberations.list(activity.id)).toHaveLength(1)

    const canceled = await run(test, ' consider cancel')
    expect(canceled).toMatchObject({ kind: 'success' })
    expect(canceled.text).toContain('already saved')
    expect(canceled.text).not.toContain('No record will be saved')
    expect(guardDenial(test, 'shell', 'saved-cancel-guard', test.agent)).toContain('is saved')

    const savedAt = Date.now()
    vi.setSystemTime(savedAt + 45 * 60 * 1000 + 1)
    expect(await run(test, ` consider ${activity.id} ${source.revision} Is a new responsibility warranted?`, test.secondaryAgent))
      .toMatchObject({ kind: 'success' })
    claimSteered(test.ctx, test.secondaryAgent, test.secondarySteeredMessages)
    expect(guardDenial(test, 'shell', 'saved-expiry-guard', test.agent)).toContain('is saved')
    expect(guardDenial(test, 'shell', 'new-session-guard-after-saved-expiry', test.secondaryAgent))
      .toContain('Only the Activity Strategic Deliberation recorder')

    await test.commandFiber.dispose()
    expect(guardDenial(test, 'shell', 'saved-unload-guard', test.agent)).toContain('is saved')
    expect(guardDenial(test, 'shell', 'unsaved-unload-guard', test.secondaryAgent))
      .toContain('canceled or could not be confirmed')

    test.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    expect(guardDenial(test, 'shell', 'saved-turn-end-guard', test.agent)).toBeUndefined()
    test.secondarySession.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    expect(guardDenial(test, 'shell', 'unsaved-turn-end-guard', test.secondaryAgent)).toBeUndefined()
    expect(test.toolGuards).toHaveLength(0)
    expect(test.ctx.homeActivityStrategicDeliberations.list(activity.id)).toHaveLength(1)
  } finally {
    vi.useRealTimers()
  }
})

it('selects each saved brief revision explicitly and rejects missing Skills', async () => {
  const test = await harness()
  const activity = await test.ctx.homeActivities.create({
    name: 'Revision selection', objective: 'Keep historic strategic evidence distinct.',
    boundaries: { inScope: ['Reconsider an exact brief.'], outOfScope: ['Do not inspect current sources.'] },
  })
  const first = await saveSourceBrief(test, activity.id)
  const second = await saveSourceBrief(test, activity.id, '00000000-0000-4000-8000-000000000062')
  expect(second.revision).toBe(2)

  const firstQueued = await run(test, ` consider ${activity.id} 1 Which responsibility is still warranted?`)
  expect(firstQueued.text).toContain('brief revision 1')
  const firstMessage = test.steeredMessages.at(-1)?.content
    .filter(block => block.type === 'text').map(block => block.text).join('\n')
  expect(firstMessage).toContain(first.id)
  expect(firstMessage).not.toContain(second.id)
  claimSteered(test.ctx, test.agent, test.steeredMessages)
  expect((await run(test, ` consider ${activity.id} 2 Which responsibility is still warranted?`)).text)
    .toContain('already has an unfinished Activity Strategic Deliberation')
  await run(test, ' consider cancel')
  test.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })

  const secondQueued = await run(test, ` consider ${activity.id} 2 Which responsibility is still warranted?`)
  expect(secondQueued.text).toContain('brief revision 2')
  const secondMessage = test.steeredMessages.at(-1)?.content
    .filter(block => block.type === 'text').map(block => block.text).join('\n')
  expect(secondMessage).toContain(second.id)
  expect(secondMessage).toContain('"revision":2')
  await run(test, ' consider cancel')
  test.session.append('turn/end', { turn: 2, reason: { kind: 'completed' } })

  vi.spyOn(test.skills, 'get').mockResolvedValue(undefined)
  const missingSkills = await run(test, ` consider ${activity.id} 2 Which responsibility is still warranted?`)
  expect(missingSkills.kind).toBe('error')
  expect(missingSkills.text).toContain('using-sensemaking, strategic-repository-analysis')
  expect(test.steeredMessages).toHaveLength(2)
})

it('leaves an uncertain persistence result for inspection and does not retry it', async () => {
  const test = await harness()
  const activity = await test.ctx.homeActivities.create({
    name: 'Uncertain persistence', objective: 'Keep failed writes honest.',
    boundaries: { inScope: ['Record a decision.'], outOfScope: ['Do not retry an uncertain write.'] },
  })
  const source = await saveSourceBrief(test, activity.id)
  await run(test, ` consider ${activity.id} ${source.revision} Is the saved evidence enough?`)
  const taskText = test.steeredMessages[0]?.content.filter(block => block.type === 'text').map(block => block.text).join('\n') ?? ''
  const requestId = /Request ID: ([0-9a-f-]{36})/u.exec(taskText)?.[1]
  if (requestId === undefined) throw new Error('The explicit reconsideration did not retain its request id')
  const recorder = test.registeredTools.get('record_activity_strategic_deliberation')?.definition
  if (recorder?.execute === undefined) throw new Error('Activity Strategic Deliberation recorder was not registered')
  claimSteered(test.ctx, test.agent, test.steeredMessages)
  const execution = { agent: test.agent, callId: ToolCallId('uncertain-persistence'), signal: new AbortController().signal } as never
  await expect(recorder.execute(null, execution)).rejects.toThrow('arguments must be an object')
  await expect(recorder.execute({ requestId, conclusionJson: [] }, execution)).rejects.toThrow('require only string')
  await expect(recorder.execute({ requestId, conclusionJson: '{}', extra: true }, execution)).rejects.toThrow('require only string')
  if (recorder.output?.render === undefined) throw new Error('Activity Strategic Deliberation output renderer was not registered')
  expect(recorder.output.render({}, { saved: false })).toEqual([{
    type: 'text', text: 'Activity Strategic Deliberation result could not be confirmed. Inspect /activity decisions before relying on it.',
  }])
  expect(recorder.output.render({}, { saved: true, deliberationId: 'decision-id', revision: 1, recordedAt: '2026-11-23T10:00:00.000Z' }))
    .toMatchObject([{ type: 'text', text: expect.stringContaining('Saved advisory reconsideration decision-id') }])
  const persist = vi.spyOn(test.ctx.homeActivityStrategicDeliberations, 'record')
    .mockRejectedValue(new ActivityStrategicDeliberationStorageError(new Error('synthetic storage failure')))
  const conclusionJson = JSON.stringify({
    decisionQuestion: 'Is the saved evidence enough?', outcome: 'insufficient-evidence', disposition: 'defer',
    proposedResponsibility: null, scope: 'within-activity', rationale: 'Current repository state was not checked.',
    evidenceUses: [{ evidenceId: 'E1', treatment: 'limits', rationale: 'It predates the current decision.' }],
    uncertaintyReviews: [{ uncertaintyId: 'U1', treatment: 'remains-open', rationale: 'Freshness is unknown.' }],
    newUncertainties: [],
  })
  await expect(recorder.execute(
    { requestId, conclusionJson },
    execution,
  )).rejects.toThrow('Inspect /activity decisions before retrying.')
  expect(persist).toHaveBeenCalledTimes(1)
  expect(guardDenial(test, 'shell', 'after-uncertain-persistence')).toContain('canceled or could not be confirmed')
})

it('requires an explicit assessment command and steers the active Agent with loaded Sensemaking Skills', async () => {
  const test = await harness()
  const activity = await test.ctx.homeActivities.create({
    name: 'Sensemaking integration',
    objective: 'Improve the practical integration of Sensemaking capabilities into DeepSeek Harness development workflows.',
    boundaries: { inScope: ['Assess selected repository sources.'], outOfScope: ['Do not start implementation.'] },
  })
  const startActivation = vi.spyOn(test.ctx.subagents, 'startActivation')
  const selectedIds = [...test.workspaces.keys()]
  const started = await run(test, ` assess ${activity.id} ${selectedIds[0]} ${selectedIds[1]}`)

  expect(started).toMatchObject({ kind: 'success' })
  expect(started.text).toContain('Advisory assessment queued')
  expect(started.text).toContain('separate one-shot approval of the exact task and two selected Workspaces')
  expect(started.text).toContain('one read-only DSH child Session per Workspace')
  expect(started.text).toContain('cannot implement or mutate either repository')
  expect(test.skillLookups.slice(-2).map(lookup => lookup.scope)).toEqual([test.agent, test.agent])
  expect(test.steeredMessages).toHaveLength(1)
  claimSteered(test.ctx, test.agent, test.steeredMessages)
  const message = test.steeredMessages[0]
  if (message === undefined) throw new Error('The explicit assessment did not steer the active Agent')
  const text = message.content.map(block => block.type === 'text' ? block.text : '').join('\n')
  expect(text).toContain(activity.objective)
  expect(text).toContain('Loaded test content for using-sensemaking.')
  expect(text).toContain('Loaded test content for multi-repository-strategic-analysis.')
  expect(text).toContain('coordinate_repositories')
  expect(text).toContain('Do not start implementation')
  expect(guardDenial(test, 'shell', 'guard-shell-before-read')).toContain('Activity Strategic Brief is active')
  expect(guardDenial(test, 'coordinate_repositories', 'guard-coordinator-before-read')).toContain('permits one coordinator call')
  const siblingAgent = { ...test.agent, id: brandString('sibling-agent') } as Agent
  expect(guardDenial(test, 'shell', 'guard-sibling-shell', siblingAgent)).toContain('another Agent')
  expect(test.registeredTools.get('record_activity_strategic_brief')?.options.when).toBeDefined()
  expect(test.ctx.homeActivityStrategicEpisodes.list(activity.id)).toEqual([])
  expect(startActivation).not.toHaveBeenCalled()

  const recorder = test.registeredTools.get('record_activity_strategic_brief')?.definition
  if (recorder?.execute === undefined) throw new Error('Activity Strategic Brief recorder was not registered')
  const requestId = /Request ID: ([0-9a-f-]{36})/u.exec(text)?.[1]
  if (requestId === undefined) throw new Error('The assessment request id was not included in its Session instruction')
  const workspaceRows = [...test.workspaces.values()]
  const briefData = (firstRevision: string, secondRevision: string, status: 'complete' | 'incomplete' = 'complete') => JSON.stringify({
    status,
    repositories: workspaceRows.map((workspace, index) => ({
      workspaceId: workspace.id,
      title: workspace.title,
      status: 'observed',
      revision: index === 0 ? firstRevision : secondRevision,
      workingTree: 'clean',
      sourceChanged: false,
      observedAtStart: '2000-01-01T00:00:00.000Z',
      observedAtEnd: '2000-01-01T00:00:10.000Z',
    })),
    evidence: workspaceRows.map((workspace, index) => ({
      id: `E${index + 1}`,
      workspaceId: workspace.id,
      revision: index === 0 ? firstRevision : secondRevision,
      path: index === 0 ? 'packages/home/activity/README.md' : 'skills/using-sensemaking/SKILL.md',
      note: `Coordinator result for ${workspace.title}.`,
    })),
    findings: [{ kind: 'source-observation', category: 'capability', statement: 'Both selected repositories were inspected.', evidenceIds: ['E1', 'E2'] }],
    alternatives: [
      { name: 'Reuse existing Skills', consequence: 'Keeps one reasoning policy.', evidenceIds: ['E1', 'E2'], uncertaintyIds: ['U1'] },
      { name: 'Add a native adapter', consequence: 'Adds a new integration surface.', evidenceIds: ['E1', 'E2'], uncertaintyIds: ['U1'] },
    ],
    uncertainties: [{ id: 'U1', statement: 'More evidence may change the choice.', evidenceIds: ['E1', 'E2'] }],
    recommendation: { disposition: 'INVESTIGATE', responsibility: 'Compare the loaded Skill retrieval path.', rationale: 'The coordinator result identifies the source revisions.', scope: 'within-activity', evidenceIds: ['E1', 'E2'], uncertaintyIds: ['U1'] },
  })
  const executeRecorder = (briefJson: string) => recorder.execute?.(
    { requestId, briefJson },
    { agent: test.agent, callId: ToolCallId('strategic-recorder-call'), signal: new AbortController().signal } as never,
  )

  await expect(executeRecorder(briefData('a'.repeat(40), 'b'.repeat(40))))
    .rejects.toThrow('requires a successful read-only coordinator result')
  expect(test.ctx.homeActivityStrategicEpisodes.list(activity.id)).toEqual([])

  const coordinatorCallId = ToolCallId('strategic-coordinator-call')
  const coordinatorCall = test.session.append('tool/call', {
    turn: 1,
    step: 1,
    callId: coordinatorCallId,
    name: 'coordinate_repositories',
    arguments: JSON.stringify({ repositories: workspaceRows.map(workspace => workspace.path), task: 'read selected repositories' }),
  })
  expect(guardDenial(test, 'coordinate_repositories', String(coordinatorCallId))).toBeUndefined()
  expect(guardDenial(test, 'coordinate_repositories', 'strategic-second-coordinator-call'))
    .toContain('permits one coordinator call')
  test.session.append('tool/result', {
    turn: 1,
    step: 1,
    message: createToolResultMessage({ callId: coordinatorCallId, content: [{ type: 'text', text: 'Read-only results' }], isError: false }),
    meta: { repositories: workspaceRows.map((workspace, index) => ({
      workspaceId: workspace.id,
      root: workspace.path,
      head: index === 0 ? 'a'.repeat(40) : 'b'.repeat(40),
      execution: 'result',
      childSessionId: `child-${index}`,
      runId: `run-${index}`,
      sourceChanged: false,
      stagedCount: index === 0 ? 1 : 0,
      unstagedCount: 0,
      untrackedCount: 0,
      observedAtStart: `2026-11-22T10:00:0${index}.000Z`,
      observedAtEnd: `2026-11-22T10:00:1${index}.000Z`,
    })) },
  }, { surfaceOp: 'append', sourceEventSeqs: [coordinatorCall.seq] })
  expect(guardDenial(test, 'record_activity_strategic_brief', 'guard-recorder-after-read')).toBeUndefined()
  expect(test.registeredTools.get('record_activity_strategic_brief')?.options.when?.({ agent: test.agent } as never)).toBe(true)
  await expect(executeRecorder(briefData('a'.repeat(40), 'b'.repeat(40))))
    .rejects.toThrow('cannot be complete when a selected Workspace has uncommitted source changes')
  await expect(executeRecorder(briefData('c'.repeat(40), 'b'.repeat(40), 'incomplete'))).rejects.toThrow('evidence must cite the observed revision')
  let resolveWrite!: () => void
  let signalWriteStarted!: () => void
  const writeGate = new Promise<void>((resolve) => { resolveWrite = resolve })
  const writeStarted = new Promise<void>((resolve) => { signalWriteStarted = resolve })
  const originalRecord = test.ctx.homeActivityStrategicEpisodes.record.bind(test.ctx.homeActivityStrategicEpisodes)
  vi.spyOn(test.ctx.homeActivityStrategicEpisodes, 'record').mockImplementation(async (request) => {
    signalWriteStarted()
    await writeGate
    return originalRecord(request)
  })
  const saveRequest = executeRecorder(briefData('a'.repeat(40), 'b'.repeat(40), 'incomplete'))
  await writeStarted
  const cancelDuringSave = await run(test, ' assess cancel')
  expect(cancelDuringSave.kind).toBe('error')
  expect(cancelDuringSave.text).toContain('save has already started')
  resolveWrite()
  const saved = await saveRequest
  expect(saved).toMatchObject({ saved: true, revision: 1 })
  expect(guardDenial(test, 'shell', 'guard-shell-after-save')).toContain('is saved')
  expect(await run(test, ' assess cancel')).toMatchObject({
    kind: 'success',
    text: 'This Activity Strategic Brief is already saved and cannot be canceled.',
  })
  test.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  expect(guardDenial(test, 'shell', 'guard-shell-after-turn-end')).toBeUndefined()
  const episode = test.ctx.homeActivityStrategicEpisodes.list(activity.id)[0]
  expect(episode).toMatchObject({
    objective: activity.objective,
    status: 'incomplete',
    originSessionId: String(test.session.id),
    repositories: [
      { workspaceId: workspaceRows[0]?.id, revision: 'a'.repeat(40), status: 'observed', workingTree: 'dirty', sourceChanged: false },
      { workspaceId: workspaceRows[1]?.id, revision: 'b'.repeat(40), status: 'observed' },
    ],
  })
  expect(typeof episode?.requestedAt).toBe('string')
  expect(episode?.repositories[0]?.observedAtStart).toBe('2026-11-22T10:00:00.000Z')
  expect(episode?.repositories[0]?.observedAtEnd).toBe('2026-11-22T10:00:10.000Z')
  expect(episode?.repositories[0]?.observedAtStart).not.toBe('2000-01-01T00:00:00.000Z')
  expect(episode?.repositories[0]?.workingTree).toBe('dirty')
  if (episode === undefined) throw new Error('The strategic episode was not saved')
  await test.ctx.homeActivityStrategicEpisodes.record({
    activityId: activity.id,
    originSessionId: String(test.secondarySession.id),
    requestId: randomUUID(),
    skillDigests: episode.skillDigests,
    status: 'complete',
    repositories: episode.repositories.map(repository => ({ ...repository, workingTree: 'clean', sourceChanged: false })),
    evidence: episode.evidence,
    findings: episode.findings,
    alternatives: episode.alternatives,
    uncertainties: episode.uncertainties,
    recommendation: episode.recommendation,
    requestedAt: new Date().toISOString(),
  })
  const reopened = await run(test, ` open ${activity.id}`, test.secondaryAgent)
  expect(reopened.text).toContain('Latest Activity Strategic Brief (agent-authored; not independently verified or user-accepted):')
  expect(reopened.text).toContain(`1 earlier brief remains saved; run /activity brief ${activity.id} <revision> to inspect one.`)
  expect(reopened.text).toContain('Recommendation: INVESTIGATE — Compare the loaded Skill retrieval path. (within-activity) [Evidence: E1, E2; uncertainty: U1]')
  expect(reopened.text).not.toContain('Assessment 1:')
  const historical = await run(test, ` brief ${activity.id} 1`, test.secondaryAgent)
  expect(historical.text).toContain('Activity Strategic Brief revision 1')
  expect(historical.text).toContain('working tree dirty')
  expect(historical.text).toContain('HEAD is only the committed base')
  expect(historical.text).toContain('citation may refer to staged or working-tree content not retained here')
  expect(historical.text).toContain('observed 2026-11-22T10:00:00.000Z to 2026-11-22T10:00:10.000Z')
  expect(historical.text).toContain('a later saved observation is at aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa')
  expect(historical.text).toContain('Uncertainty U1: More evidence may change the choice. [Evidence: E1, E2]')
  expect((await run(test, ` brief ${activity.id} 3`, test.secondaryAgent)).text)
    .toContain('has no saved strategic brief revision 3')
  expect(reopened.text).toContain('this is the latest saved observation; current repository state has not been checked since then')
  expect(startActivation).not.toHaveBeenCalled()
})

it('releases an assessment after an errored or unattributed coordinator result without retrying', async () => {
  for (const isError of [true, false]) {
    const test = await harness()
    const activity = await test.ctx.homeActivities.create({
      name: 'Sensemaking integration', objective: 'Assess selected repository sources.',
      boundaries: { inScope: ['Read selected sources.'], outOfScope: ['Do not implement.'] },
    })
    const selectedIds = [...test.workspaces.keys()]
    const queued = await run(test, ` assess ${activity.id} ${selectedIds[0]} ${selectedIds[1]}`)
    expect(queued.kind).toBe('success')
    expect(test.steeredMessages).toHaveLength(1)
    claimSteered(test.ctx, test.agent, test.steeredMessages)

    const workspaceRows = [...test.workspaces.values()]
    const call = test.session.append('tool/call', {
      turn: 1,
      step: 1,
      callId: ToolCallId(`strategic-failed-coordinator-${String(isError)}`),
      name: 'coordinate_repositories',
      arguments: JSON.stringify({ repositories: workspaceRows.map(workspace => workspace.path), task: 'read selected repositories' }),
    })
    test.session.append('tool/result', {
      turn: 1,
      step: 1,
      message: createToolResultMessage({
        callId: call.data.callId,
        content: [{ type: 'text', text: 'No complete attributed repository result.' }],
        isError,
      }),
      meta: {},
    }, { surfaceOp: 'append', sourceEventSeqs: [call.seq] })

    expect(guardDenial(test, 'shell', `strategic-shell-after-coordinator-${String(isError)}`)).toContain('was canceled')
    expect(test.registeredTools.get('record_activity_strategic_brief')?.options.when?.({ agent: test.agent } as never)).toBe(false)
    expect(test.ctx.homeActivityStrategicEpisodes.list(activity.id)).toEqual([])
    test.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    expect(guardDenial(test, 'shell', `strategic-shell-after-turn-${String(isError)}`)).toBeUndefined()

    const retried = await run(test, ` assess ${activity.id} ${selectedIds[0]} ${selectedIds[1]}`)
    expect(retried.kind).toBe('success')
    expect(test.steeredMessages).toHaveLength(2)
  }
})

it('releases a claimed assessment whose turn ends without an attributable coordinator result', async () => {
  const test = await harness()
  const activity = await test.ctx.homeActivities.create({
    name: 'Sensemaking integration', objective: 'Assess selected repository sources.',
    boundaries: { inScope: ['Read selected sources.'], outOfScope: ['Do not implement.'] },
  })
  const selectedIds = [...test.workspaces.keys()]
  await expect(run(test, ` assess ${activity.id} ${selectedIds[0]} ${selectedIds[1]}`))
    .resolves.toMatchObject({ kind: 'success' })
  claimSteered(test.ctx, test.agent, test.steeredMessages)

  test.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })

  expect(guardDenial(test, 'shell', 'strategic-shell-after-empty-assessment-turn')).toBeUndefined()
  expect(test.ctx.homeActivityStrategicEpisodes.list(activity.id)).toEqual([])
  await expect(run(test, ` assess ${activity.id} ${selectedIds[0]} ${selectedIds[1]}`))
    .resolves.toMatchObject({ kind: 'success' })
  expect(test.steeredMessages).toHaveLength(2)
})

it('keeps an unclaimed assessment guarded across an unrelated turn end', async () => {
  const test = await harness()
  const activity = await test.ctx.homeActivities.create({
    name: 'Unrelated turn', objective: 'Do not release a queued assessment before a claim.',
    boundaries: { inScope: ['Read selected sources.'], outOfScope: ['Do not implement.'] },
  })
  const selectedIds = [...test.workspaces.keys()]
  await expect(run(test, ` assess ${activity.id} ${selectedIds[0]} ${selectedIds[1]}`))
    .resolves.toMatchObject({ kind: 'success' })
  expect(test.agent.inbox.nextStep).toHaveLength(1)
  test.ctx.emit('agent/inbox/claimed', {
    agent: test.agent,
    message: createUserMessage({ content: [{ type: 'text', text: 'An unrelated claimed message.' }], source: { kind: 'user' } }),
    turn: 1,
  })
  expect(guardDenial(test, 'shell', 'unrelated-claim-shell')).toContain('no model turn has claimed it')

  test.session.append('turn/end', { turn: 1, reason: { kind: 'aborted', reason: { kind: 'user' } } })
  expect(guardDenial(test, 'shell', 'unclaimed-unrelated-turn-shell'))
    .toContain('no model turn has claimed it')
  expect(test.agent.inbox.nextStep).toHaveLength(1)

  claimSteered(test.ctx, test.agent, test.steeredMessages, 2)
  expect(guardDenial(test, 'shell', 'claimed-unrelated-turn-shell'))
    .toContain('Activity Strategic Brief is active')
  test.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  expect(guardDenial(test, 'shell', 'claimed-other-turn-end-shell'))
    .toContain('Activity Strategic Brief is active')
  test.session.append('turn/end', { turn: 2, reason: { kind: 'completed' } })
  expect(guardDenial(test, 'shell', 'claimed-own-turn-end-shell')).toBeUndefined()
})

it('removes an unclaimed assessment message when it is canceled or expires', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  try {
    const test = await harness()
    const activity = await test.ctx.homeActivities.create({
      name: 'Queued cleanup', objective: 'Never leave a protected instruction without its guard.',
      boundaries: { inScope: ['Read selected sources.'], outOfScope: ['Do not implement.'] },
    })
    const selectedIds = [...test.workspaces.keys()]
    const line = ` assess ${activity.id} ${selectedIds[0]} ${selectedIds[1]}`

    await expect(run(test, line)).resolves.toMatchObject({ kind: 'success' })
    expect(test.agent.inbox.nextStep).toHaveLength(1)
    expect((await run(test, ' assess cancel')).text).toContain('before a turn claimed it')
    expect(test.agent.inbox.nextStep).toEqual([])
    expect(guardDenial(test, 'shell', 'unclaimed-cancel-guard')).toBeUndefined()

    await expect(run(test, line)).resolves.toMatchObject({ kind: 'success' })
    const startedAt = Date.now()
    vi.setSystemTime(startedAt + 45 * 60 * 1000 + 1)
    expect(guardDenial(test, 'shell', 'unclaimed-expiry-guard')).toContain('request expired')
    expect(test.agent.inbox.nextStep).toEqual([])
    expect(guardDenial(test, 'shell', 'unclaimed-expiry-released')).toBeUndefined()
    expect(await run(test, line)).toMatchObject({ kind: 'success' })
  } finally {
    vi.useRealTimers()
  }
})

it('releases a saved assessment after a persistence write settles past turn end', async () => {
  const test = await harness()
  const activity = await test.ctx.homeActivities.create({
    name: 'Save race', objective: 'Report a settled save truthfully after its turn ends.',
    boundaries: { inScope: ['Read selected sources.'], outOfScope: ['Do not implement.'] },
  })
  const selectedIds = [...test.workspaces.keys()]
  await expect(run(test, ` assess ${activity.id} ${selectedIds[0]} ${selectedIds[1]}`))
    .resolves.toMatchObject({ kind: 'success' })
  claimSteered(test.ctx, test.agent, test.steeredMessages)
  const instruction = test.steeredMessages.at(-1)?.content
    .map(block => block.type === 'text' ? block.text : '').join('\n') ?? ''
  const requestId = /Request ID: ([0-9a-f-]{36})/u.exec(instruction)?.[1]
  if (requestId === undefined) throw new Error('The assessment instruction did not retain its request id')
  const recorder = test.registeredTools.get('record_activity_strategic_brief')?.definition
  if (recorder?.execute === undefined) throw new Error('The strategic brief recorder was not registered')

  const rows = [...test.workspaces.values()]
  const call = test.session.append('tool/call', {
    turn: 1,
    step: 1,
    callId: ToolCallId('save-race-coordinator'),
    name: 'coordinate_repositories',
    arguments: JSON.stringify({ repositories: rows.map(workspace => workspace.path), task: 'read selected repositories' }),
  })
  test.session.append('tool/result', {
    turn: 1,
    step: 1,
    message: createToolResultMessage({ callId: call.data.callId, content: [{ type: 'text', text: 'Read-only results' }], isError: false }),
    meta: { repositories: rows.map((workspace, index) => ({
      workspaceId: workspace.id,
      root: workspace.path,
      head: index === 0 ? 'a'.repeat(40) : 'b'.repeat(40),
      execution: 'result',
      childSessionId: `child-${String(index)}`,
      runId: `run-${String(index)}`,
      sourceChanged: false,
      stagedCount: 0,
      unstagedCount: 0,
      untrackedCount: 0,
      observedAtStart: `2026-11-23T10:00:0${String(index)}.000Z`,
      observedAtEnd: `2026-11-23T10:00:1${String(index)}.000Z`,
    })) },
  }, { surfaceOp: 'append', sourceEventSeqs: [call.seq] })

  const briefJson = JSON.stringify({
    status: 'incomplete',
    repositories: rows.map((workspace, index) => ({
      workspaceId: workspace.id,
      title: workspace.title,
      status: 'observed',
      revision: index === 0 ? 'a'.repeat(40) : 'b'.repeat(40),
      workingTree: 'clean',
      sourceChanged: false,
      observedAtStart: `2026-11-23T10:00:0${String(index)}.000Z`,
      observedAtEnd: `2026-11-23T10:00:1${String(index)}.000Z`,
    })),
    evidence: rows.map((workspace, index) => ({
      id: `E${String(index + 1)}`,
      workspaceId: workspace.id,
      revision: index === 0 ? 'a'.repeat(40) : 'b'.repeat(40),
      path: index === 0 ? 'README.md' : 'SKILL.md',
      note: `Coordinator result for ${workspace.title}.`,
    })),
    findings: [{ kind: 'source-observation', category: 'capability', statement: 'Both repositories were inspected.', evidenceIds: ['E1', 'E2'] }],
    alternatives: [],
    uncertainties: [],
    recommendation: { disposition: 'INVESTIGATE', responsibility: 'Compare the result.', rationale: 'The coordinator reported both sources.', scope: 'within-activity', evidenceIds: ['E1', 'E2'], uncertaintyIds: [] },
  })
  let releaseWrite!: () => void
  let signalWriteStarted!: () => void
  const writeGate = new Promise<void>((resolve) => { releaseWrite = resolve })
  const writeStarted = new Promise<void>((resolve) => { signalWriteStarted = resolve })
  const originalRecord = test.ctx.homeActivityStrategicEpisodes.record.bind(test.ctx.homeActivityStrategicEpisodes)
  vi.spyOn(test.ctx.homeActivityStrategicEpisodes, 'record').mockImplementation(async (request) => {
    signalWriteStarted()
    await writeGate
    return originalRecord(request)
  })
  const saving = recorder.execute(
    { requestId, briefJson },
    { agent: test.agent, callId: ToolCallId('save-race-recorder'), signal: new AbortController().signal } as never,
  )
  await writeStarted
  test.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  expect(guardDenial(test, 'shell', 'save-race-during-write')).toContain('Activity Strategic Brief is active')
  releaseWrite()
  await expect(saving).resolves.toMatchObject({ saved: true, revision: 1 })
  expect(guardDenial(test, 'shell', 'save-race-after-write')).toBeUndefined()
  const afterSave = await run(test, ' assess cancel')
  expect(afterSave).toMatchObject({ kind: 'success', text: 'No unfinished Activity Strategic Brief request is waiting in this Session.' })
  expect(afterSave.text).not.toContain('No record')
  expect(test.ctx.homeActivityStrategicEpisodes.list(activity.id)).toHaveLength(1)
})

it('withholds coordinator and recorder authority until the assessment is claimed', async () => {
  const test = await harness()
  const activity = await test.ctx.homeActivities.create({
    name: 'Claim authority', objective: 'Do not let an unrelated turn use the assessment permission.',
    boundaries: { inScope: ['Read selected sources.'], outOfScope: [] },
  })
  const selectedIds = [...test.workspaces.keys()]
  await expect(run(test, ` assess ${activity.id} ${selectedIds[0]} ${selectedIds[1]}`))
    .resolves.toMatchObject({ kind: 'success' })
  const instruction = test.steeredMessages.at(-1)?.content
    .map(block => block.type === 'text' ? block.text : '').join('\n') ?? ''
  expect(instruction).toContain('out-of-scope statements: (none)')
  const rows = [...test.workspaces.values()]
  test.session.append('tool/call', {
    turn: 1,
    step: 1,
    callId: ToolCallId('preclaim-coordinator'),
    name: 'coordinate_repositories',
    arguments: JSON.stringify({ repositories: rows.map(workspace => workspace.path), task: 'read selected repositories' }),
  })
  expect(guardDenial(test, 'coordinate_repositories', 'preclaim-coordinator'))
    .toContain('no model turn has claimed it')
  expect(guardDenial(test, 'record_activity_strategic_brief', 'preclaim-recorder'))
    .toContain('no model turn has claimed it')
  expect(test.registeredTools.get('record_activity_strategic_brief')?.options.when?.({ agent: test.agent } as never)).toBe(false)

  claimSteered(test.ctx, test.agent, test.steeredMessages)
  expect(guardDenial(test, 'coordinate_repositories', 'preclaim-coordinator'))
    .toContain('permits one coordinator call')
  expect(guardDenial(test, 'record_activity_strategic_brief', 'claimed-recorder-before-result'))
    .toContain('recorded only after the selected repository coordinator returns a result')
  test.session.append('tool/call', {
    turn: 1,
    step: 2,
    callId: ToolCallId('claimed-coordinator'),
    name: 'coordinate_repositories',
    arguments: JSON.stringify({ repositories: rows.map(workspace => workspace.path), task: 'read selected repositories' }),
  })
  expect(guardDenial(test, 'coordinate_repositories', 'claimed-coordinator')).toBeUndefined()
  test.session.append('tool/result', {
    turn: 1,
    step: 2,
    message: createToolResultMessage({
      callId: ToolCallId('unknown-coordinator-result'),
      content: [{ type: 'text', text: 'Unrelated result.' }],
      isError: false,
    }),
    meta: {},
  }, { surfaceOp: 'append' })
  expect(guardDenial(test, 'shell', 'unknown-result-still-active')).toContain('Activity Strategic Brief is active')
})

it('keeps an expired claimed assessment guarded while another Session starts', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  try {
    const test = await harness()
    const activity = await test.ctx.homeActivities.create({
      name: 'Expired independence', objective: 'Keep active turn protection independent across Sessions.',
      boundaries: { inScope: ['Read selected sources.'], outOfScope: ['Do not implement.'] },
    })
    const selectedIds = [...test.workspaces.keys()]
    const line = ` assess ${activity.id} ${selectedIds[0]} ${selectedIds[1]}`
    await expect(run(test, line)).resolves.toMatchObject({ kind: 'success' })
    claimSteered(test.ctx, test.agent, test.steeredMessages)
    const startedAt = Date.now()
    vi.setSystemTime(startedAt + 45 * 60 * 1000 + 1)
    expect(guardDenial(test, 'shell', 'expired-a-direct')).toContain('request expired')

    await expect(run(test, line, test.secondaryAgent)).resolves.toMatchObject({ kind: 'success' })
    expect(guardDenial(test, 'shell', 'expired-a-shell')).toContain('canceled')
    expect(guardDenial(test, 'coordinate_repositories', 'expired-a-coordinator')).toContain('canceled')
    expect(guardDenial(test, 'spawn', 'expired-a-provider')).toContain('canceled')
    expect(guardDenial(test, 'delegate', 'expired-a-delegation')).toContain('canceled')
    expect(guardDenial(test, 'shell', 'unclaimed-b-shell', test.secondaryAgent))
      .toContain('no model turn has claimed it')

    claimSteered(test.ctx, test.secondaryAgent, test.secondarySteeredMessages)
    expect(guardDenial(test, 'shell', 'claimed-b-shell', test.secondaryAgent))
      .toContain('Activity Strategic Brief is active')
    test.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    expect(guardDenial(test, 'shell', 'expired-a-released')).toBeUndefined()
    expect(guardDenial(test, 'shell', 'claimed-b-still-active', test.secondaryAgent))
      .toContain('Activity Strategic Brief is active')
    test.secondarySession.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    expect(guardDenial(test, 'shell', 'claimed-b-released', test.secondaryAgent)).toBeUndefined()
  } finally {
    vi.useRealTimers()
  }
})

it('keeps an expired assessment guarded while its coordinator call is outstanding', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  try {
    const test = await harness()
    const activity = await test.ctx.homeActivities.create({
      name: 'Coordinator expiry', objective: 'Retain protection until an approved read returns.',
      boundaries: { inScope: ['Read selected sources.'], outOfScope: ['Do not implement.'] },
    })
    const selectedIds = [...test.workspaces.keys()]
    await expect(run(test, ` assess ${activity.id} ${selectedIds[0]} ${selectedIds[1]}`))
      .resolves.toMatchObject({ kind: 'success' })
    claimSteered(test.ctx, test.agent, test.steeredMessages)
    const rows = [...test.workspaces.values()]
    const call = test.session.append('tool/call', {
      turn: 1,
      step: 1,
      callId: ToolCallId('expired-inflight-coordinator'),
      name: 'coordinate_repositories',
      arguments: JSON.stringify({ repositories: rows.map(workspace => workspace.path), task: 'read selected repositories' }),
    })
    const startedAt = Date.now()
    vi.setSystemTime(startedAt + 45 * 60 * 1000 + 1)
    expect(guardDenial(test, 'shell', 'expired-inflight-shell')).toContain('Activity Strategic Brief is active')
    test.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    expect(guardDenial(test, 'shell', 'expired-inflight-turn-end'))
      .toContain('in-flight coordinator call must return before the guard is released')
    test.session.append('tool/result', {
      turn: 1,
      step: 1,
      message: createToolResultMessage({
        callId: call.data.callId,
        content: [{ type: 'text', text: 'The approved read returned late.' }],
        isError: true,
      }),
      meta: {},
    }, { surfaceOp: 'append', sourceEventSeqs: [call.seq] })
    expect(guardDenial(test, 'shell', 'expired-inflight-released')).toBeUndefined()
    expect(test.registeredTools.get('record_activity_strategic_brief')?.options.when?.({ agent: test.agent } as never)).toBe(false)
  } finally {
    vi.useRealTimers()
  }
})

it('releases a failed assessment write after turn end and never retries it', async () => {
  const test = await harness()
  const activity = await test.ctx.homeActivities.create({
    name: 'Failed save', objective: 'Report an uncertain write without retrying automatically.',
    boundaries: { inScope: ['Read selected sources.'], outOfScope: ['Do not implement.'] },
  })
  const selectedIds = [...test.workspaces.keys()]
  await expect(run(test, ` assess ${activity.id} ${selectedIds[0]} ${selectedIds[1]}`))
    .resolves.toMatchObject({ kind: 'success' })
  claimSteered(test.ctx, test.agent, test.steeredMessages)
  const instruction = test.steeredMessages.at(-1)?.content
    .map(block => block.type === 'text' ? block.text : '').join('\n') ?? ''
  const requestId = /Request ID: ([0-9a-f-]{36})/u.exec(instruction)?.[1]
  if (requestId === undefined) throw new Error('The assessment instruction did not retain its request id')
  const recorder = test.registeredTools.get('record_activity_strategic_brief')?.definition
  if (recorder?.execute === undefined) throw new Error('The strategic brief recorder was not registered')
  appendSuccessfulCoordinatorResult(test, test.session, 'failed-save-coordinator')

  let rejectWrite!: () => void
  let signalWriteStarted!: () => void
  const writeGate = new Promise<void>((_resolve, reject) => { rejectWrite = () => { reject(new Error('disk unavailable')) } })
  const writeStarted = new Promise<void>((resolve) => { signalWriteStarted = resolve })
  const record = vi.spyOn(test.ctx.homeActivityStrategicEpisodes, 'record').mockImplementation(async () => {
    signalWriteStarted()
    await writeGate
    throw new Error('disk unavailable')
  })
  const saving = recorder.execute(
    { requestId, briefJson: incompleteBriefJson([...test.workspaces.values()]) },
    { agent: test.agent, callId: ToolCallId('failed-save-recorder'), signal: new AbortController().signal } as never,
  )
  await writeStarted
  test.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  expect(guardDenial(test, 'shell', 'failed-save-during-write')).toContain('Activity Strategic Brief is active')
  rejectWrite()
  await expect(saving).rejects.toThrow('Activity Strategic Brief could not be confirmed in storage. Open the Activity before retrying.')
  expect(guardDenial(test, 'shell', 'failed-save-after-write')).toBeUndefined()
  expect(test.ctx.homeActivityStrategicEpisodes.list(activity.id)).toEqual([])
  await expect(recorder.execute(
    { requestId, briefJson: incompleteBriefJson([...test.workspaces.values()]) },
    { agent: test.agent, callId: ToolCallId('failed-save-retry'), signal: new AbortController().signal } as never,
  )).rejects.toThrow('does not match a live explicit assessment request')
  expect(record).toHaveBeenCalledTimes(1)
})

it('retains a saved assessment guard through plugin unload until its turn ends', async () => {
  const test = await harness()
  const activity = await test.ctx.homeActivities.create({
    name: 'Saved unload', objective: 'Keep a confirmed brief guarded until its turn ends.',
    boundaries: { inScope: ['Read selected sources.'], outOfScope: ['Do not implement.'] },
  })
  const selectedIds = [...test.workspaces.keys()]
  await expect(run(test, ` assess ${activity.id} ${selectedIds[0]} ${selectedIds[1]}`))
    .resolves.toMatchObject({ kind: 'success' })
  claimSteered(test.ctx, test.agent, test.steeredMessages)
  appendSuccessfulCoordinatorResult(test, test.session, 'saved-unload-coordinator')
  const recorder = pendingAssessmentRecorder(test)
  await expect(recorder.execute(incompleteBriefJson([...test.workspaces.values()]), 'saved-unload-recorder'))
    .resolves.toMatchObject({ saved: true, revision: 1 })
  expect(guardDenial(test, 'shell', 'saved-before-unload')).toContain('is saved')

  await test.commandFiber.dispose()
  expect(test.registeredTools.has('record_activity_strategic_brief')).toBe(false)
  expect(guardDenial(test, 'shell', 'saved-after-unload')).toContain('is saved')
  test.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  expect(guardDenial(test, 'shell', 'saved-after-turn-end')).toBeUndefined()
  expect(test.ctx.homeActivityStrategicEpisodes.list(activity.id)).toHaveLength(1)
})

it('retains an in-flight save through plugin unload and releases after settlement', async () => {
  const test = await harness()
  const activity = await test.ctx.homeActivities.create({
    name: 'Unload during save', objective: 'Retain the guard while persistence is unresolved.',
    boundaries: { inScope: ['Read selected sources.'], outOfScope: ['Do not implement.'] },
  })
  const selectedIds = [...test.workspaces.keys()]
  await expect(run(test, ` assess ${activity.id} ${selectedIds[0]} ${selectedIds[1]}`))
    .resolves.toMatchObject({ kind: 'success' })
  claimSteered(test.ctx, test.agent, test.steeredMessages)
  appendSuccessfulCoordinatorResult(test, test.session, 'unload-save-coordinator')
  const recorder = pendingAssessmentRecorder(test)
  let releaseWrite!: () => void
  let signalWriteStarted!: () => void
  const writeGate = new Promise<void>((resolve) => { releaseWrite = resolve })
  const writeStarted = new Promise<void>((resolve) => { signalWriteStarted = resolve })
  const originalRecord = test.ctx.homeActivityStrategicEpisodes.record.bind(test.ctx.homeActivityStrategicEpisodes)
  vi.spyOn(test.ctx.homeActivityStrategicEpisodes, 'record').mockImplementation(async (request) => {
    signalWriteStarted()
    await writeGate
    return originalRecord(request)
  })
  const saving = recorder.execute(incompleteBriefJson([...test.workspaces.values()]), 'unload-save-recorder')
  await writeStarted
  test.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  await test.commandFiber.dispose()
  expect(guardDenial(test, 'shell', 'unload-save-during-write')).toContain('Activity Strategic Brief is active')
  releaseWrite()
  await expect(saving).resolves.toMatchObject({ saved: true, revision: 1 })
  expect(guardDenial(test, 'shell', 'unload-save-after-write')).toBeUndefined()
  expect(test.ctx.homeActivityStrategicEpisodes.list(activity.id)).toHaveLength(1)
})

it('retains an in-flight save when its requesting Agent is disposed', async () => {
  const test = await harness()
  const activity = await test.ctx.homeActivities.create({
    name: 'Agent disposal during save', objective: 'Do not release a guard before persistence settles.',
    boundaries: { inScope: ['Read selected sources.'], outOfScope: ['Do not implement.'] },
  })
  const selectedIds = [...test.workspaces.keys()]
  await expect(run(test, ` assess ${activity.id} ${selectedIds[0]} ${selectedIds[1]}`))
    .resolves.toMatchObject({ kind: 'success' })
  claimSteered(test.ctx, test.agent, test.steeredMessages)
  appendSuccessfulCoordinatorResult(test, test.session, 'dispose-save-coordinator')
  const recorder = pendingAssessmentRecorder(test)
  let releaseWrite!: () => void
  let signalWriteStarted!: () => void
  const writeGate = new Promise<void>((resolve) => { releaseWrite = resolve })
  const writeStarted = new Promise<void>((resolve) => { signalWriteStarted = resolve })
  const originalRecord = test.ctx.homeActivityStrategicEpisodes.record.bind(test.ctx.homeActivityStrategicEpisodes)
  vi.spyOn(test.ctx.homeActivityStrategicEpisodes, 'record').mockImplementation(async (request) => {
    signalWriteStarted()
    await writeGate
    return originalRecord(request)
  })
  const saving = recorder.execute(incompleteBriefJson([...test.workspaces.values()]), 'dispose-save-recorder')
  await writeStarted
  test.ctx.emit('agent/disposed', { agent: test.agent })
  expect(guardDenial(test, 'shell', 'dispose-save-during-write'))
    .toContain('Its save must settle before the guard is released')
  releaseWrite()
  await expect(saving).resolves.toMatchObject({ saved: true, revision: 1 })
  expect(guardDenial(test, 'shell', 'dispose-save-after-write')).toBeUndefined()
  expect(test.ctx.homeActivityStrategicEpisodes.list(activity.id)).toHaveLength(1)
})

it('keeps a canceled in-flight save guarded after a duplicate inbox discard', async () => {
  const test = await harness()
  const activity = await test.ctx.homeActivities.create({
    name: 'Discard during save', objective: 'A duplicate discard must not release a pending save.',
    boundaries: { inScope: ['Read selected sources.'], outOfScope: ['Do not implement.'] },
  })
  const selectedIds = [...test.workspaces.keys()]
  await expect(run(test, ` assess ${activity.id} ${selectedIds[0]} ${selectedIds[1]}`))
    .resolves.toMatchObject({ kind: 'success' })
  const message = test.steeredMessages.at(-1)
  if (message === undefined) throw new Error('The assessment did not queue an instruction')
  claimSteered(test.ctx, test.agent, test.steeredMessages)
  appendSuccessfulCoordinatorResult(test, test.session, 'discard-save-coordinator')
  const recorder = pendingAssessmentRecorder(test)
  let releaseWrite!: () => void
  let signalWriteStarted!: () => void
  const writeGate = new Promise<void>((resolve) => { releaseWrite = resolve })
  const writeStarted = new Promise<void>((resolve) => { signalWriteStarted = resolve })
  const originalRecord = test.ctx.homeActivityStrategicEpisodes.record.bind(test.ctx.homeActivityStrategicEpisodes)
  vi.spyOn(test.ctx.homeActivityStrategicEpisodes, 'record').mockImplementation(async (request) => {
    signalWriteStarted()
    await writeGate
    return originalRecord(request)
  })
  const saving = recorder.execute(incompleteBriefJson([...test.workspaces.values()]), 'discard-save-recorder')
  await writeStarted
  test.ctx.emit('agent/inbox/discarded', { agent: test.agent, message })
  expect(guardDenial(test, 'shell', 'discard-save-during-write'))
    .toContain('Its save must settle and the current turn must end')
  test.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  releaseWrite()
  await expect(saving).resolves.toMatchObject({ saved: true, revision: 1 })
  expect(guardDenial(test, 'shell', 'discard-save-after-write')).toBeUndefined()
  expect(test.ctx.homeActivityStrategicEpisodes.list(activity.id)).toHaveLength(1)
})

it('removes an unclaimed assessment on inbox discard or requesting Agent disposal', async () => {
  const test = await harness()
  const activity = await test.ctx.homeActivities.create({
    name: 'Inbox lifecycle', objective: 'Release only when the queued instruction is safely removed.',
    boundaries: { inScope: ['Read selected sources.'], outOfScope: ['Do not implement.'] },
  })
  const selectedIds = [...test.workspaces.keys()]
  const line = ` assess ${activity.id} ${selectedIds[0]} ${selectedIds[1]}`

  await expect(run(test, line)).resolves.toMatchObject({ kind: 'success' })
  const discarded = test.agent.inbox.nextStep[0]
  if (discarded === undefined) throw new Error('The assessment did not queue an instruction')
  test.ctx.emit('agent/inbox/discarded', {
    agent: test.agent,
    message: createUserMessage({ content: [{ type: 'text', text: 'An unrelated inbox message.' }], source: { kind: 'user' } }),
  })
  expect(guardDenial(test, 'shell', 'unrelated-discard-guard')).toContain('no model turn has claimed it')
  test.ctx.emit('agent/inbox/discarded', { agent: test.agent, message: discarded })
  expect(test.agent.inbox.nextStep).toEqual([])
  expect(guardDenial(test, 'shell', 'discarded-assessment-guard')).toBeUndefined()

  await expect(run(test, line)).resolves.toMatchObject({ kind: 'success' })
  test.ctx.emit('agent/disposed', { agent: { ...test.agent, id: SessionId('other-agent') } })
  expect(guardDenial(test, 'shell', 'other-agent-dispose-guard')).toContain('no model turn has claimed it')
  test.ctx.emit('agent/disposed', { agent: test.agent })
  expect(test.agent.inbox.nextStep).toEqual([])
  expect(guardDenial(test, 'shell', 'disposed-assessment-guard')).toBeUndefined()
})

it('retains a claimed assessment when a duplicate discard arrives before turn end', async () => {
  const test = await harness()
  const activity = await test.ctx.homeActivities.create({
    name: 'Claimed discard', objective: 'Do not release a claimed assessment before its turn ends.',
    boundaries: { inScope: ['Read selected sources.'], outOfScope: ['Do not implement.'] },
  })
  const selectedIds = [...test.workspaces.keys()]
  await expect(run(test, ` assess ${activity.id} ${selectedIds[0]} ${selectedIds[1]}`))
    .resolves.toMatchObject({ kind: 'success' })
  const message = test.steeredMessages.at(-1)
  if (message === undefined) throw new Error('The assessment did not queue an instruction')
  claimSteered(test.ctx, test.agent, test.steeredMessages)
  test.ctx.emit('agent/inbox/discarded', { agent: test.agent, message })
  expect(guardDenial(test, 'shell', 'claimed-discard-guard')).toContain('canceled')
  test.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  expect(guardDenial(test, 'shell', 'claimed-discard-released')).toBeUndefined()
})

it('removes only recognized orphaned assessment instructions on Agent creation', async () => {
  const test = await harness()
  const orphan = createUserMessage({
    content: [{
      type: 'text',
      text: 'The user explicitly requested an advisory Activity Strategic Brief. Request ID: 00000000-0000-4000-8000-000000000099.\nActivity ID: fixture\nActivity name: fixture',
    }],
    source: { kind: 'user' },
  })
  const lookalike = createUserMessage({
    content: [{ type: 'text', text: 'The user explicitly requested an advisory Activity Strategic Brief. Request ID: not-a-request-id.\nActivity ID: fixture' }],
    source: { kind: 'user' },
  })
  const ordinary = createUserMessage({ content: [{ type: 'text', text: 'An ordinary queued message.' }], source: { kind: 'user' } })
  test.agent.inbox.append('next-step', orphan)
  test.agent.inbox.append('next-step', lookalike)
  test.agent.inbox.append('next-step', ordinary)
  test.ctx.emit('agent/created', { agent: test.agent, source: 'startup' })
  expect(test.agent.inbox.nextStep).toEqual([lookalike, ordinary])

  test.agent.inbox.clear()
  const activity = await test.ctx.homeActivities.create({
    name: 'Orphan sweep', objective: 'Keep a live request while removing only stale instructions.',
    boundaries: { inScope: ['Read selected sources.'], outOfScope: ['Do not implement.'] },
  })
  const selectedIds = [...test.workspaces.keys()]
  await expect(run(test, ` assess ${activity.id} ${selectedIds[0]} ${selectedIds[1]}`))
    .resolves.toMatchObject({ kind: 'success' })
  test.ctx.emit('agent/created', { agent: test.agent, source: 'startup' })
  expect(test.agent.inbox.nextStep).toHaveLength(1)
})

it('removes an unclaimed assessment when the command plugin unloads', async () => {
  const test = await harness()
  const activity = await test.ctx.homeActivities.create({
    name: 'Unload queued assessment', objective: 'Do not leave a queued instruction without its guard.',
    boundaries: { inScope: ['Read selected sources.'], outOfScope: ['Do not implement.'] },
  })
  const selectedIds = [...test.workspaces.keys()]
  await expect(run(test, ` assess ${activity.id} ${selectedIds[0]} ${selectedIds[1]}`))
    .resolves.toMatchObject({ kind: 'success' })
  await test.commandFiber.dispose()
  expect(test.agent.inbox.nextStep).toEqual([])
  expect(guardDenial(test, 'shell', 'unloaded-assessment-guard')).toBeUndefined()
  expect(test.toolGuards).toHaveLength(0)
  expect(test.registeredTools.has('record_activity_strategic_brief')).toBe(false)
})

it('ignores tool executions without an Agent identity and requires a live Agent to cancel', async () => {
  const test = await harness()
  for (const guard of test.toolGuards) {
    expect(guard({
      name: 'shell',
      callId: ToolCallId('anonymous-guard'),
      arguments: {},
      signal: new AbortController().signal,
    } as never)).toBeUndefined()
  }
  const detached = { ...test.agent, id: SessionId('detached-agent') } as Agent
  const detachedResult = cancelActivityStrategicAssessment(test.ctx, { agent: detached } as never)
  expect(detachedResult.kind).toBe('error')
  expect(detachedResult.text).toContain('live requesting Agent')
  await test.commandFiber.dispose()
  expect(() => cancelActivityStrategicAssessment(test.ctx, { agent: test.agent } as never))
    .toThrow('recorder is not registered')
})

it('rejects an unknown Activity, failed Skill loading, missing Skills, and oversized Skills before queueing', async () => {
  const test = await harness()
  const selectedIds = [...test.workspaces.keys()]
  const missingActivity = randomUUID()
  expect((await run(test, ` assess ${missingActivity} ${selectedIds[0]} ${selectedIds[1]}`)).text)
    .toContain('No saved Activity')
  const activity = await test.ctx.homeActivities.create({
    name: 'Setup failures', objective: 'Fail visibly before starting an assessment.',
    boundaries: { inScope: ['Read selected sources.'], outOfScope: ['Do not implement.'] },
  })
  const line = ` assess ${activity.id} ${selectedIds[0]} ${selectedIds[1]}`
  const getSkill = test.skills.get.bind(test.skills)

  const loadFailure = vi.spyOn(test.skills, 'get').mockRejectedValue(new Error('Skill source unavailable'))
  expect((await run(test, line)).text).toContain('Sensemaking Skills could not be loaded')
  loadFailure.mockRestore()

  const missing = vi.spyOn(test.skills, 'get').mockResolvedValue(undefined)
  expect((await run(test, line)).text).toContain('Required Sensemaking Skills are unavailable')
  missing.mockRestore()

  const oversized = vi.spyOn(test.skills, 'get').mockImplementation(async (name) => {
    const skill = await getSkill(name)
    return skill === undefined ? undefined : { ...skill, content: 'x'.repeat(70_000) }
  })
  expect((await run(test, line)).text).toContain('exceed the assessment context limit')
  oversized.mockRestore()

  expect(test.steeredMessages).toEqual([])
  expect(guardDenial(test, 'shell', 'setup-failure-no-guard')).toBeUndefined()
})

it('removes a queued assessment when steering fails', async () => {
  const test = await harness()
  const activity = await test.ctx.homeActivities.create({
    name: 'Steering failure', objective: 'Remove an instruction that was never queued.',
    boundaries: { inScope: ['Read selected sources.'], outOfScope: ['Do not implement.'] },
  })
  const selectedIds = [...test.workspaces.keys()]
  vi.spyOn(test.agent, 'steer').mockImplementationOnce(() => { throw new Error('inbox rejected') })
  expect((await run(test, ` assess ${activity.id} ${selectedIds[0]} ${selectedIds[1]}`)).text)
    .toContain('was not queued')
  expect(test.agent.inbox.nextStep).toEqual([])
  expect(guardDenial(test, 'shell', 'steering-failure-guard')).toBeUndefined()
  await expect(run(test, ` assess ${activity.id} ${selectedIds[0]} ${selectedIds[1]}`))
    .resolves.toMatchObject({ kind: 'success' })
})

it('rejects the thirty-third concurrently pending assessment', async () => {
  const test = await harness()
  const activity = await test.ctx.homeActivities.create({
    name: 'Request cap', objective: 'Bound concurrent assessment requests.',
    boundaries: { inScope: ['Read selected sources.'], outOfScope: ['Do not implement.'] },
  })
  const selectedIds = [...test.workspaces.keys()]
  const line = ` assess ${activity.id} ${selectedIds[0]} ${selectedIds[1]}`
  const agents: Agent[] = []
  for (let index = 0; index < 32; index += 1) {
    const created = await createAgent(test.ctx, SessionId(`assessment-cap-${String(index)}-${randomUUID()}`))
    agents.push(created.agent)
    expect(await run(test, line, created.agent)).toMatchObject({ kind: 'success' })
  }
  const extra = await createAgent(test.ctx, SessionId(`assessment-cap-extra-${randomUUID()}`))
  expect((await run(test, line, extra.agent)).text).toContain('Too many Activity Strategic Brief requests')
})

it('renders unavailable observations, stale applicability, source ranges, and no-change briefs', () => {
  const activityId = ActivityId(randomUUID())
  const revision = (character: string): string => character.repeat(40)
  const episode = (
    number: number,
    overrides: Partial<ActivityStrategicEpisode>,
  ): ActivityStrategicEpisode => ({
    id: `episode-${String(number)}` as ActivityStrategicEpisode['id'],
    activityId,
    revision: number,
    originSessionId: `session-${String(number)}`,
    producer: 'dsh-active-agent',
    requestId: `request-${String(number)}`,
    objective: 'Render every strategic history state.',
    status: 'incomplete',
    repositories: [],
    skillDigests: [],
    evidence: [],
    findings: [],
    alternatives: [],
    uncertainties: [],
    recommendation: {
      disposition: 'NO_CHANGE',
      responsibility: null,
      rationale: 'No next responsibility is warranted.',
      scope: 'within-activity',
      evidenceIds: [],
      uncertaintyIds: [],
    },
    requestedAt: `2026-11-2${String(number)}T10:00:00.000Z`,
    recordedAt: `2026-11-2${String(number)}T10:01:00.000Z`,
    ...overrides,
  })
  const first = episode(1, {
    repositories: [
      {
        workspaceId: 'workspace-one', title: 'One', status: 'observed', revision: revision('a'),
        workingTree: 'dirty', sourceChanged: null, observedAtStart: '2026-11-21T10:00:00.000Z', observedAtEnd: null,
      },
      {
        workspaceId: 'workspace-two', title: 'Two', status: 'unavailable', revision: null,
        workingTree: 'unknown', sourceChanged: null, observedAtStart: null, observedAtEnd: null,
      },
    ],
    evidence: [
      { id: 'E1', workspaceId: 'workspace-one', revision: revision('a'), path: 'README.md', lineStart: 3, note: 'First range.' },
      { id: 'E2', workspaceId: 'workspace-one', revision: revision('a'), path: 'README.md', lineStart: 4, lineEnd: 4, note: 'Equal range.' },
      { id: 'E3', workspaceId: 'workspace-one', revision: revision('a'), path: 'README.md', lineStart: 5, lineEnd: 9, note: 'Spanning range.' },
    ],
    findings: [{ kind: 'interpretation', category: 'opportunity', statement: 'No cited evidence.', evidenceIds: [] }],
    alternatives: [{ name: 'Do nothing', consequence: 'No source support.', evidenceIds: [], uncertaintyIds: [] }],
    uncertainties: [{ id: 'U1', statement: 'No evidence.', evidenceIds: [] }],
  })
  const second = episode(2, {
    repositories: [
      {
        workspaceId: 'workspace-one', title: 'One', status: 'observed', revision: revision('b'),
        workingTree: 'clean', sourceChanged: false, observedAtStart: '2026-11-22T10:00:00.000Z', observedAtEnd: '2026-11-22T10:10:00.000Z',
      },
      {
        workspaceId: 'workspace-two', title: 'Two', status: 'observed', revision: revision('c'),
        workingTree: 'unknown', sourceChanged: false, observedAtStart: '2026-11-22T10:00:00.000Z', observedAtEnd: '2026-11-22T10:10:00.000Z',
      },
    ],
  })
  const third = episode(3, {
    repositories: [
      {
        workspaceId: 'workspace-one', title: 'One', status: 'unavailable', revision: null,
        workingTree: 'unknown', sourceChanged: null, observedAtStart: null, observedAtEnd: null,
      },
      {
        workspaceId: 'workspace-two', title: 'Two', status: 'observed', revision: revision('d'),
        workingTree: 'clean', sourceChanged: true, observedAtStart: '2026-11-23T10:00:00.000Z', observedAtEnd: '2026-11-23T10:10:00.000Z',
      },
    ],
    recommendation: {
      disposition: 'BUILD', responsibility: 'Proceed with the bounded change.', rationale: 'The latest evidence supports it.',
      scope: 'within-activity', evidenceIds: [], uncertaintyIds: [],
    },
  })

  const latest = renderActivityStrategicEpisodes([first, second, third], activityId).join('\n')
  expect(latest).toContain('2 earlier briefs remain saved')
  expect(latest).toContain('unavailable during this assessment; no source claims are confirmed')
  expect(latest).toContain('Recommendation: BUILD — Proceed with the bounded change.')
  expect(latest).toContain('this is the latest saved observation')
  expect(latest).toContain('source changed during observation; findings may be stale')

  const historical = renderActivityStrategicEpisodes([first, second, third], activityId, 1).join('\n')
  expect(historical).toContain('Activity Strategic Brief revision 1')
  expect(historical).toContain('Recommendation: NO_CHANGE — no next responsibility selected')
  expect(historical).toContain('working tree dirty')
  expect(historical).toContain('source stability is unknown')
  expect(historical).toContain('end time unavailable')
  expect(historical).toContain('a later assessment could not observe this Workspace')
  expect(historical).toContain('No cited evidence. [no source reference]')
  expect(historical).toContain('Alternative: Do nothing — No source support.')
  expect(historical).toContain('Uncertainty U1: No evidence.')
  expect(historical).toContain('E1: workspace-one@')
  expect(historical).toContain('README.md:3')
  expect(historical).toContain('README.md:4')
  expect(historical).not.toContain('README.md:4-4')
  expect(historical).toContain('README.md:5-9')
  expect(historical).toContain('citation may refer to staged or working-tree content')
})

it('rejects malformed coordinator reports without arming the recorder', async () => {
  const test = await harness()
  const activity = await test.ctx.homeActivities.create({
    name: 'Coordinator validation', objective: 'Treat coordinator output as untrusted.',
    boundaries: { inScope: ['Read selected sources.'], outOfScope: ['Do not implement.'] },
  })
  const selectedIds = [...test.workspaces.keys()]
  const rows = [...test.workspaces.values()]
  const validRow = (index: number) => ({
    workspaceId: rows[index]?.id,
    root: rows[index]?.path,
    head: index === 0 ? 'a'.repeat(40) : 'b'.repeat(40),
    execution: 'result',
    childSessionId: `child-${String(index)}`,
    runId: `run-${String(index)}`,
    sourceChanged: false,
    stagedCount: 0,
    unstagedCount: 0,
    untrackedCount: 0,
    observedAtStart: `2026-11-24T10:00:0${String(index)}.000Z`,
    observedAtEnd: `2026-11-24T10:00:1${String(index)}.000Z`,
  })
  const malformed: unknown[] = [
    { repositories: 'two' },
    { repositories: [] },
    { repositories: [validRow(0), null] },
    { repositories: [validRow(0), { ...validRow(1), workspaceId: 5 }] },
    { repositories: [validRow(0), { ...validRow(1), root: 5 }] },
    { repositories: [validRow(0), { ...validRow(1), head: 5 }] },
    { repositories: [validRow(0), { ...validRow(1), head: 'c'.repeat(39) }] },
    { repositories: [validRow(0), { ...validRow(1), execution: 'other' }] },
    { repositories: [validRow(0), { ...validRow(1), sourceChanged: 'no' }] },
    { repositories: [validRow(0), { ...validRow(1), childSessionId: 5 }] },
    { repositories: [validRow(0), { ...validRow(1), runId: 5 }] },
    { repositories: [validRow(0), { ...validRow(1), stagedCount: -1 }] },
    { repositories: [validRow(0), { ...validRow(1), unstagedCount: 1.5 }] },
    { repositories: [validRow(0), { ...validRow(1), untrackedCount: '0' }] },
    { repositories: [validRow(0), { ...validRow(1), observedAtStart: 'not-a-date' }] },
    { repositories: [validRow(0), { ...validRow(1), observedAtEnd: 'not-a-date' }] },
    { repositories: [validRow(0), { ...validRow(1), workspaceId: validRow(0).workspaceId }] },
  ]

  for (const [index, meta] of malformed.entries()) {
    const turn = index + 1
    await expect(run(test, ` assess ${activity.id} ${selectedIds[0]} ${selectedIds[1]}`))
      .resolves.toMatchObject({ kind: 'success' })
    claimSteered(test.ctx, test.agent, test.steeredMessages, turn)
    const call = test.session.append('tool/call', {
      turn,
      step: 1,
      callId: ToolCallId(`malformed-coordinator-${String(index)}`),
      name: 'coordinate_repositories',
      arguments: JSON.stringify({ repositories: rows.map(workspace => workspace.path), task: 'read selected repositories' }),
    })
    test.session.append('tool/result', {
      turn,
      step: 1,
      message: createToolResultMessage({
        callId: call.data.callId,
        content: [{ type: 'text', text: 'Malformed report.' }],
        isError: false,
      }),
      meta: meta as never,
    }, { surfaceOp: 'append', sourceEventSeqs: [call.seq] })
    expect(guardDenial(test, 'shell', `malformed-shell-${String(index)}`)).toContain('canceled')
    expect(test.registeredTools.get('record_activity_strategic_brief')?.options.when?.({ agent: test.agent } as never)).toBe(false)
    test.session.append('turn/end', { turn, reason: { kind: 'completed' } })
    expect(guardDenial(test, 'shell', `malformed-released-${String(index)}`)).toBeUndefined()
  }
})

it('rejects coordinator call arguments that do not match the selected roots', async () => {
  const test = await harness()
  const activity = await test.ctx.homeActivities.create({
    name: 'Coordinator arguments', objective: 'Authorize only the exact selected roots.',
    boundaries: { inScope: ['Read selected sources.'], outOfScope: ['Do not implement.'] },
  })
  const selectedIds = [...test.workspaces.keys()]
  const rows = [...test.workspaces.values()]
  const variants = [
    'not-json',
    JSON.stringify({ repositories: 'two' }),
    JSON.stringify({ repositories: [rows[0]?.path] }),
    JSON.stringify({ repositories: [rows[0]?.path, 5] }),
    JSON.stringify({ repositories: [rows[0]?.path, rows[0]?.path] }),
    JSON.stringify({ repositories: ['C:\\other-one', 'C:\\other-two'] }),
  ]
  for (const [index, argumentsJson] of variants.entries()) {
    const turn = index + 1
    await expect(run(test, ` assess ${activity.id} ${selectedIds[0]} ${selectedIds[1]}`))
      .resolves.toMatchObject({ kind: 'success' })
    claimSteered(test.ctx, test.agent, test.steeredMessages, turn)
    test.session.append('tool/call', {
      turn,
      step: 1,
      callId: ToolCallId(`unmatched-coordinator-${String(index)}`),
      name: 'coordinate_repositories',
      arguments: argumentsJson,
    })
    expect(guardDenial(test, 'coordinate_repositories', `unmatched-coordinator-${String(index)}`))
      .toContain('permits one coordinator call')
    test.session.append('turn/end', { turn, reason: { kind: 'completed' } })
  }
})

it('sweeps an existing orphan at registration and tolerates repeated disposal', async () => {
  const test = await harness()
  const orphan = createUserMessage({
    content: [{
      type: 'text',
      text: 'The user explicitly requested an advisory Activity Strategic Brief. Request ID: 00000000-0000-4000-8000-000000000097.\nActivity ID: fixture',
    }],
    source: { kind: 'user' },
  })
  test.agent.inbox.append('next-step', orphan)
  const dispose = registerActivityStrategicBriefTool(test.ctx)
  const secondRegistration = registerActivityStrategicBriefTool(test.ctx)
  expect(test.agent.inbox.nextStep).toEqual([])
  dispose()
  dispose()
  secondRegistration()
  expect(test.registeredTools.has('record_activity_strategic_brief')).toBe(false)
})

it('blocks a sibling Agent while assessment Skills are loading', async () => {
  const test = await harness()
  const activity = await test.ctx.homeActivities.create({
    name: 'Sibling setup', objective: 'Keep Agent identity scoped during setup.',
    boundaries: { inScope: ['Read selected sources.'], outOfScope: ['Do not implement.'] },
  })
  const selectedIds = [...test.workspaces.keys()]
  let releaseSkills!: () => void
  let reportLoading!: () => void
  const skillsGate = new Promise<void>((resolve) => { releaseSkills = resolve })
  const skillsLoading = new Promise<void>((resolve) => { reportLoading = resolve })
  const getSkill = test.skills.get.bind(test.skills)
  vi.spyOn(test.skills, 'get').mockImplementation(async (name) => {
    reportLoading()
    await skillsGate
    return getSkill(name)
  })
  const preparing = run(test, ` assess ${activity.id} ${selectedIds[0]} ${selectedIds[1]}`)
  await skillsLoading
  const sibling = { ...test.agent, id: SessionId('sibling-during-setup') } as Agent
  expect(guardDenial(test, 'shell', 'sibling-during-setup', sibling)).toContain('another Agent')
  releaseSkills()
  await expect(preparing).resolves.toMatchObject({ kind: 'success' })
})

it('reports an already-canceled claimed assessment on a repeated cancel', async () => {
  const test = await harness()
  const activity = await test.ctx.homeActivities.create({
    name: 'Repeated cancel', objective: 'Keep cancellation truthful and idempotent.',
    boundaries: { inScope: ['Read selected sources.'], outOfScope: ['Do not implement.'] },
  })
  const selectedIds = [...test.workspaces.keys()]
  await expect(run(test, ` assess ${activity.id} ${selectedIds[0]} ${selectedIds[1]}`))
    .resolves.toMatchObject({ kind: 'success' })
  claimSteered(test.ctx, test.agent, test.steeredMessages)
  expect((await run(test, ' assess cancel')).text).toContain('Canceled unfinished Activity Strategic Brief')
  expect((await run(test, ' assess cancel')).text).toContain('already canceled')
})

it('renders a generic result when the recorder output is malformed', async () => {
  const test = await harness()
  const recorder = test.registeredTools.get('record_activity_strategic_brief')?.definition
  if (recorder?.output.render === undefined) throw new Error('The recorder has no output renderer')
  const render = recorder.output.render.bind(recorder.output)
  expect(render(undefined, {})[0]).toMatchObject({
    type: 'text',
    text: 'Saved advisory Activity Strategic Brief. It has not been independently verified or accepted.',
  })
  const rendered = render(undefined, {
    saved: true, episodeId: 'episode-9', revision: 9, recordedAt: '2026-11-24T10:00:00.000Z',
  })
  expect(rendered[0]).toMatchObject({ type: 'text' })
  expect(rendered[0]?.type === 'text' ? rendered[0].text : '').toContain('revision 9')
  await expect(recorder?.execute?.(
    { requestId: 'anonymous', briefJson: '{}' },
    { agent: undefined, callId: ToolCallId('anonymous-recorder'), signal: new AbortController().signal } as never,
  )).rejects.toThrow('recording requires the live requesting Agent')
})

it('prunes an unclaimed expired assessment when another Session starts', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  try {
    const test = await harness()
    const activity = await test.ctx.homeActivities.create({
      name: 'Prune unclaimed', objective: 'Remove an expired instruction that no turn claimed.',
      boundaries: { inScope: ['Read selected sources.'], outOfScope: ['Do not implement.'] },
    })
    const selectedIds = [...test.workspaces.keys()]
    const line = ` assess ${activity.id} ${selectedIds[0]} ${selectedIds[1]}`
    await expect(run(test, line)).resolves.toMatchObject({ kind: 'success' })
    const startedAt = Date.now()
    vi.setSystemTime(startedAt + 45 * 60 * 1000 + 1)
    await expect(run(test, line, test.secondaryAgent)).resolves.toMatchObject({ kind: 'success' })
    expect(test.agent.inbox.nextStep).toEqual([])
    expect(guardDenial(test, 'shell', 'pruned-unclaimed-shell')).toBeUndefined()
    expect(guardDenial(test, 'shell', 'pruned-unclaimed-new-session', test.secondaryAgent))
      .toContain('no model turn has claimed it')
  } finally {
    vi.useRealTimers()
  }
})

it('validates recorder arguments, workspace identity, and complete-brief evidence', async () => {
  const test = await harness()
  const activity = await test.ctx.homeActivities.create({
    name: 'Recorder validation', objective: 'Reject malformed or unsupported briefs before storage.',
    boundaries: { inScope: ['Read selected sources.'], outOfScope: ['Do not implement.'] },
  })
  const selectedIds = [...test.workspaces.keys()]
  const rows = [...test.workspaces.values()]
  const callLine = () => ` assess ${activity.id} ${selectedIds[0]} ${selectedIds[1]}`
  const prepare = async (turn: number, meta: unknown) => {
    await expect(run(test, callLine())).resolves.toMatchObject({ kind: 'success' })
    claimSteered(test.ctx, test.agent, test.steeredMessages, turn)
    const call = test.session.append('tool/call', {
      turn,
      step: 1,
      callId: ToolCallId(`recorder-validation-${String(turn)}`),
      name: 'coordinate_repositories',
      arguments: JSON.stringify({ repositories: rows.map(workspace => workspace.path), task: 'read selected repositories' }),
    })
    test.session.append('tool/result', {
      turn,
      step: 1,
      message: createToolResultMessage({ callId: call.data.callId, content: [{ type: 'text', text: 'Coordinator report.' }], isError: false }),
      meta: meta as never,
    }, { surfaceOp: 'append', sourceEventSeqs: [call.seq] })
    return pendingAssessmentRecorder(test)
  }
  const validRows = rows.map((workspace, index) => ({
    workspaceId: workspace.id,
    root: workspace.path,
    head: index === 0 ? 'a'.repeat(40) : 'b'.repeat(40),
    execution: 'result',
    childSessionId: `child-${String(index)}`,
    runId: `run-${String(index)}`,
    sourceChanged: false,
    stagedCount: 0,
    unstagedCount: 0,
    untrackedCount: 0,
    observedAtStart: `2026-11-24T10:00:0${String(index)}.000Z`,
    observedAtEnd: `2026-11-24T10:00:1${String(index)}.000Z`,
  }))
  const recorder = await prepare(1, { repositories: validRows })
  await expect(recorder.execute(incompleteBriefJson(rows), 'invalid-recorder', randomUUID()))
    .rejects.toThrow('does not match a live explicit assessment request')
  await expect(recorder.execute('x'.repeat(64 * 1024 + 1), 'oversized-recorder'))
    .rejects.toThrow('exceeds the 64 KiB limit')
  await expect(recorder.execute('not-json', 'invalid-json-recorder'))
    .rejects.toThrow('must be valid JSON')
  await expect(recorder.execute('{}', 'invalid-schema-recorder'))
    .rejects.toThrow('Activity Strategic Brief was not saved')
  const wrongWorkspace = JSON.parse(incompleteBriefJson(rows)) as {
    repositories: { workspaceId: string }[]
    evidence: { workspaceId: string }[]
  }
  const otherWorkspace = randomUUID()
  if (wrongWorkspace.repositories[0] !== undefined) wrongWorkspace.repositories[0].workspaceId = otherWorkspace
  if (wrongWorkspace.evidence[0] !== undefined) wrongWorkspace.evidence[0].workspaceId = otherWorkspace
  await expect(recorder.execute(JSON.stringify(wrongWorkspace), 'wrong-workspace-recorder'))
    .rejects.toThrow('must report exactly the two explicitly selected Workspaces')
  test.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })

  const unavailableRows = validRows.map((row, index) => index === 0
    ? { ...row, execution: 'startup-error', childSessionId: null, runId: null, observedAtEnd: null }
    : row)
  const unavailable = await prepare(2, { repositories: unavailableRows })
  const complete = JSON.parse(incompleteBriefJson(rows)) as { status: string }
  complete.status = 'complete'
  await expect(unavailable.execute(JSON.stringify(complete), 'unavailable-recorder'))
    .rejects.toThrow('cannot be complete when a selected Workspace was unavailable')
  test.session.append('turn/end', { turn: 2, reason: { kind: 'completed' } })

  const unknownStabilityRows = validRows.map(row => ({ ...row, sourceChanged: null }))
  const unknownStability = await prepare(3, { repositories: unknownStabilityRows })
  await expect(unknownStability.execute(JSON.stringify(complete), 'unknown-stability-recorder'))
    .rejects.toThrow('cannot be complete when a selected Workspace changed during observation')
  test.session.append('turn/end', { turn: 3, reason: { kind: 'completed' } })

  const wrongIdRows = validRows.map((row, index) => ({ ...row, workspaceId: `other-${String(index)}` }))
  const wrongIds = await prepare(4, { repositories: wrongIdRows })
  await expect(wrongIds.execute(incompleteBriefJson(rows), 'wrong-id-recorder'))
    .rejects.toThrow('requires a successful read-only coordinator result')
  test.session.append('turn/end', { turn: 4, reason: { kind: 'completed' } })

  const domainFailure = await prepare(5, { repositories: validRows })
  const storageError = new Error('Storage exploded.')
  storageError.name = 'ActivityStrategicEpisodeStorageError'
  vi.spyOn(test.ctx.homeActivityStrategicEpisodes, 'record').mockRejectedValueOnce(storageError)
  await expect(domainFailure.execute(incompleteBriefJson(rows), 'domain-failure-recorder'))
    .rejects.toThrow('Storage exploded.')
  test.session.append('turn/end', { turn: 5, reason: { kind: 'completed' } })
})

it('treats coordinator roots case-sensitively outside win32', async () => {
  const test = await harness()
  const activity = await test.ctx.homeActivities.create({
    name: 'Path normalization', objective: 'Authorize only exact platform-normalized roots.',
    boundaries: { inScope: ['Read selected sources.'], outOfScope: ['Do not implement.'] },
  })
  const selectedIds = [...test.workspaces.keys()]
  const rows = [...test.workspaces.values()]
  await expect(run(test, ` assess ${activity.id} ${selectedIds[0]} ${selectedIds[1]}`))
    .resolves.toMatchObject({ kind: 'success' })
  claimSteered(test.ctx, test.agent, test.steeredMessages)
  const descriptor = Object.getOwnPropertyDescriptor(process, 'platform')
  if (descriptor === undefined) throw new Error('process.platform is unavailable')
  try {
    Object.defineProperty(process, 'platform', { ...descriptor, value: 'linux' })
    test.session.append('tool/call', {
      turn: 1,
      step: 1,
      callId: ToolCallId('case-mismatched-coordinator'),
      name: 'coordinate_repositories',
      arguments: JSON.stringify({ repositories: rows.map(workspace => workspace.path.toUpperCase()), task: 'read selected repositories' }),
    })
    expect(guardDenial(test, 'coordinate_repositories', 'case-mismatched-coordinator'))
      .toContain('permits one coordinator call')
  } finally {
    Object.defineProperty(process, 'platform', descriptor)
  }
})

it('passes the Session working directory to Skill loading', async () => {
  const test = await harness()
  const created = await createAgent(test.ctx, SessionId(`cwd-assessment-${randomUUID()}`), 'C:\\session-cwd')
  const getSkill = vi.spyOn(test.skills, 'get')
  const activity = await test.ctx.homeActivities.create({
    name: 'Session cwd', objective: 'Load Skills relative to the Session working directory.',
    boundaries: { inScope: ['Read selected sources.'], outOfScope: ['Do not implement.'] },
  })
  const selectedIds = [...test.workspaces.keys()]
  await expect(run(test, ` assess ${activity.id} ${selectedIds[0]} ${selectedIds[1]}`, created.agent))
    .resolves.toMatchObject({ kind: 'success' })
  expect(getSkill).toHaveBeenCalledWith('using-sensemaking', expect.objectContaining({ cwd: 'C:\\session-cwd' }))
  expect(test.skillLookups.at(-1)?.cwd).toBe('C:\\session-cwd')
})

it('rejects assessment before setup when the active profile has no repository coordinator', async () => {
  const test = await harness()
  test.setCoordinatorAvailable(false)
  const getSkill = vi.spyOn(test.skills, 'get')
  const activity = await test.ctx.homeActivities.create({
    name: 'Sensemaking integration', objective: 'Assess selected repository sources.',
    boundaries: { inScope: ['Read selected sources.'], outOfScope: ['Do not implement.'] },
  })
  const selectedIds = [...test.workspaces.keys()]
  const result = await run(test, ` assess ${activity.id} ${selectedIds[0]} ${selectedIds[1]}`)

  expect(result).toMatchObject({ kind: 'error' })
  expect(result.text).toContain('coordinator is unavailable to this Agent')
  expect(result.text).toContain('Agent tool restrictions')
  expect(getSkill).not.toHaveBeenCalled()
  expect(test.steeredMessages).toEqual([])
  expect(test.ctx.homeActivityStrategicEpisodes.list(activity.id)).toEqual([])
  expect(guardDenial(test, 'shell', 'guard-shell-without-coordinator')).toBeUndefined()
})

it('serializes same-Session assessment setup and lets the user discard an unfinished brief', async () => {
  const test = await harness()
  const activity = await test.ctx.homeActivities.create({
    name: 'Sensemaking integration', objective: 'Assess selected repository sources.',
    boundaries: { inScope: ['Read selected sources.'], outOfScope: ['Do not implement.'] },
  })
  const selectedIds = [...test.workspaces.keys()]
  const [first, concurrent] = await Promise.all([
    run(test, ` assess ${activity.id} ${selectedIds[0]} ${selectedIds[1]}`),
    run(test, ` assess ${activity.id} ${selectedIds[0]} ${selectedIds[1]}`),
  ])
  expect([first.kind, concurrent.kind].sort()).toEqual(['error', 'success'])
  const recorder = test.registeredTools.get('record_activity_strategic_brief')
  if (recorder?.options.when === undefined) throw new Error('The request-scoped recorder has no visibility condition')
  expect(recorder.options.when({ agent: test.agent } as never)).toBe(false)
  claimSteered(test.ctx, test.agent, test.steeredMessages)

  const workspaceRows = [...test.workspaces.values()]
  const coordinatorCall = test.session.append('tool/call', {
    turn: 1,
    step: 1,
    callId: ToolCallId('strategic-inflight-coordinator'),
    name: 'coordinate_repositories',
    arguments: JSON.stringify({ repositories: workspaceRows.map(workspace => workspace.path), task: 'read selected repositories' }),
  })

  const canceled = await run(test, ' assess cancel')
  expect(canceled.text).toContain('It cannot be saved')
  expect(canceled.text).toContain('does not stop reads that were already approved and running')
  expect(canceled.text).toContain('until the current turn ends and any approved coordinator call returns')
  expect(recorder.options.when({ agent: test.agent } as never)).toBe(false)
  expect(guardDenial(test, 'coordinate_repositories', 'strategic-retry-after-cancel')).toContain('canceled')
  expect(guardDenial(test, 'shell', 'guard-shell-after-cancel')).toContain('canceled')
  expect(guardDenial(test, 'shell', 'guard-shell-after-cancel')).toContain('in-flight coordinator call must return')
  test.session.append('tool/result', {
    turn: 1,
    step: 1,
    message: createToolResultMessage({
      callId: coordinatorCall.data.callId,
      content: [{ type: 'text', text: 'The approved repository read completed after cancellation.' }],
      isError: false,
    }),
    meta: {},
  }, { surfaceOp: 'append', sourceEventSeqs: [coordinatorCall.seq] })
  expect(guardDenial(test, 'shell', 'guard-shell-after-canceled-read')).toContain('canceled')
  test.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  expect(guardDenial(test, 'shell', 'guard-shell-after-canceled-turn')).toBeUndefined()
  expect(test.ctx.homeActivityStrategicEpisodes.list(activity.id)).toEqual([])
})

it('cancels assessment setup while Sensemaking Skills are loading', async () => {
  const test = await harness()
  const activity = await test.ctx.homeActivities.create({
    name: 'Sensemaking integration', objective: 'Assess selected repository sources.',
    boundaries: { inScope: ['Read selected sources.'], outOfScope: ['Do not implement.'] },
  })
  const selectedIds = [...test.workspaces.keys()]
  let releaseSkills!: () => void
  let reportLoading!: () => void
  const skillsGate = new Promise<void>((resolve) => { releaseSkills = resolve })
  const skillsLoading = new Promise<void>((resolve) => { reportLoading = resolve })
  const getSkill = test.skills.get.bind(test.skills)
  vi.spyOn(test.skills, 'get').mockImplementation(async (name) => {
    reportLoading()
    await skillsGate
    return getSkill(name)
  })

  const preparing = run(test, ` assess ${activity.id} ${selectedIds[0]} ${selectedIds[1]}`)
  await skillsLoading
  const canceled = await run(test, ' assess cancel')
  expect(canceled.kind).toBe('success')
  expect(canceled.text).toContain('Canceled Activity Strategic Brief setup')
  releaseSkills()
  const preparationResult = await preparing
  expect(preparationResult.kind).toBe('error')
  expect(preparationResult.text).toContain('setup was canceled')
  expect(test.steeredMessages).toEqual([])
  expect(test.ctx.homeActivityStrategicEpisodes.list(activity.id)).toEqual([])
})

it('aborts Skill setup when its command plugin is removed before queueing', async () => {
  const test = await harness()
  const activity = await test.ctx.homeActivities.create({
    name: 'Sensemaking integration', objective: 'Assess selected repository sources.',
    boundaries: { inScope: ['Read selected sources.'], outOfScope: ['Do not implement.'] },
  })
  const selectedIds = [...test.workspaces.keys()]
  let releaseSkills!: () => void
  let reportLoading!: () => void
  const skillsGate = new Promise<void>((resolve) => { releaseSkills = resolve })
  const skillsLoading = new Promise<void>((resolve) => { reportLoading = resolve })
  const getSkill = test.skills.get.bind(test.skills)
  vi.spyOn(test.skills, 'get').mockImplementation(async (name) => {
    reportLoading()
    await skillsGate
    return getSkill(name)
  })

  const preparing = run(test, ` assess ${activity.id} ${selectedIds[0]} ${selectedIds[1]}`)
  await skillsLoading
  await test.commandFiber.dispose()
  expect(guardDenial(test, 'shell', 'guard-shell-after-setup-plugin-removal')).toContain('Skills are loading')
  test.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  expect(guardDenial(test, 'shell', 'guard-shell-after-setup-turn-end')).toContain('Skills are loading')
  releaseSkills()

  const result = await preparing
  expect(result.kind).toBe('error')
  expect(result.text).toContain('setup was canceled')
  expect(test.steeredMessages).toEqual([])
  expect(test.ctx.homeActivityStrategicEpisodes.list(activity.id)).toEqual([])
  expect(guardDenial(test, 'shell', 'guard-shell-after-setup-plugin-removal-settled')).toBeUndefined()
})

it('keeps the active request guard until its turn ends when the command plugin is removed', async () => {
  const test = await harness()
  const activity = await test.ctx.homeActivities.create({
    name: 'Sensemaking integration', objective: 'Assess selected repository sources.',
    boundaries: { inScope: ['Read selected sources.'], outOfScope: ['Do not implement.'] },
  })
  const selectedIds = [...test.workspaces.keys()]
  await expect(run(test, ` assess ${activity.id} ${selectedIds[0]} ${selectedIds[1]}`))
    .resolves.toMatchObject({ kind: 'success' })
  claimSteered(test.ctx, test.agent, test.steeredMessages)
  const workspaces = [...test.workspaces.values()]
  const coordinatorCall = test.session.append('tool/call', {
    turn: 1,
    step: 1,
    callId: ToolCallId('strategic-coordinator-during-plugin-removal'),
    name: 'coordinate_repositories',
    arguments: JSON.stringify({ repositories: workspaces.map(workspace => workspace.path), task: 'read selected repositories' }),
  })
  await test.commandFiber.dispose()

  expect(test.registeredTools.has('record_activity_strategic_brief')).toBe(false)
  expect(guardDenial(test, 'shell', 'guard-shell-after-plugin-removal')).toContain('was canceled')
  test.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  expect(guardDenial(test, 'shell', 'guard-shell-after-plugin-removal-in-flight')).toContain('in-flight coordinator call must return before the guard is released')
  test.session.append('tool/result', {
    turn: 1,
    step: 1,
    message: createToolResultMessage({
      callId: coordinatorCall.data.callId,
      content: [{ type: 'text', text: 'The approved read ended after its owner was removed.' }],
      isError: true,
    }),
    meta: {},
  }, { surfaceOp: 'append', sourceEventSeqs: [coordinatorCall.seq] })
  expect(guardDenial(test, 'shell', 'guard-shell-after-plugin-removal-turn-end')).toBeUndefined()
})

it('rejects invalid repository selections before loading Skills or steering the Agent', async () => {
  const test = await harness()
  const activity = await test.ctx.homeActivities.create({
    name: 'Source review', objective: 'Read only the selected sources.',
    boundaries: { inScope: ['Read source.'], outOfScope: ['Write source.'] },
  })
  const selectedIds = [...test.workspaces.keys()]
  const repeated = await run(test, ` assess ${activity.id} ${selectedIds[0]} ${selectedIds[0]}`)
  const unknown = await run(test, ` assess ${activity.id} ${selectedIds[0]} 00000000-0000-4000-8000-000000000099`)

  expect(repeated.kind).toBe('error')
  expect(repeated.text).toContain('two distinct')
  expect(unknown.kind).toBe('error')
  expect(unknown.text).toContain('Both selected Workspace IDs')
  expect(test.steeredMessages).toEqual([])
  expect(test.ctx.homeActivityStrategicEpisodes.list(activity.id)).toEqual([])
})

it('rejects continuation without an explicit existing in-scope selection before starting work', async () => {
  const test = await harness()
  const activity = await test.ctx.homeActivities.create({
    name: 'Release readiness',
    objective: 'Prepare the next release for review.',
    boundaries: { inScope: ['Review the release checklist.'], outOfScope: ['Do not publish.'] },
  })
  const start = vi.spyOn(test.ctx.subagents, 'startActivation')

  const omittedSelection = await run(test, ` continue ${activity.id} spawn Review the release checklist.`)
  const unrelatedSelection = await run(test, ` continue ${activity.id} spawn out-of-scope:1 Publish the release.`)
  const unknownSelection = await run(test, ` continue ${activity.id} spawn in-scope:2 Publish the release.`)

  expect(omittedSelection).toMatchObject({ kind: 'error' })
  expect(omittedSelection.text).toContain('Usage: /activity continue')
  expect(unrelatedSelection).toMatchObject({ kind: 'error' })
  expect(unrelatedSelection.text).toContain('An out-of-scope statement cannot be continued.')
  expect(unknownSelection).toMatchObject({ kind: 'error' })
  expect(unknownSelection.text).toContain('Choose an existing in-scope statement numbered 1–1')
  expect(unknownSelection.text).toContain(`run /activity open ${activity.id} to see the numbered statements`)
  expect(test.ctx.homeActivityDelegations.list(activity.id)).toEqual([])
  expect(start).not.toHaveBeenCalled()
})

it('rejects invalid JSON, missing scope, malformed ids, and unknown Activities clearly', async () => {
  const test = await harness()
  const invalidJson = await run(test, ' create {')
  expect(invalidJson.kind).toBe('error')
  expect(invalidJson.text).toContain('valid JSON')
  const missingScope = await run(test, ' create {"name":"x","objective":"y","boundaries":{"inScope":[],"outOfScope":[]}}')
  expect(missingScope.kind).toBe('error')
  expect(missingScope.text).toContain('invalid')
  const malformedId = await run(test, ' open nope')
  expect(malformedId.kind).toBe('error')
  expect(malformedId.text).toContain('UUID')
  const unknownActivity = await run(test, ' open 00000000-0000-4000-8000-000000000000')
  expect(unknownActivity.kind).toBe('error')
  expect(unknownActivity.text).toContain('No saved Activity')
  const unsupported = await run(test, ' delete all')
  expect(unsupported.kind).toBe('error')
  expect(unsupported.text).toContain('Usage: /activity')
  expect(unsupported.text).toContain('link <activity-id> workspace|session <context-id>')
})

it('records user-supplied external handoffs for discovery from another Session without starting native work', async () => {
  const test = await harness()
  const activity = await test.ctx.homeActivities.create({
    name: 'External review', objective: 'Keep the separately obtained review attached.',
    boundaries: { inScope: ['Save the source reference.'], outOfScope: ['Do not import an external transcript.'] },
  })
  const startActivation = vi.spyOn(test.ctx.subagents, 'startActivation')
  const raw = JSON.stringify({
    source: 'Claude Code interface',
    summary: 'The external report recommends reviewing two tests.',
    sourceReference: 'https://example.invalid/review/42',
    artifacts: [{ label: 'Review notes', location: 'reports/review.md', revision: 'a'.repeat(40) }],
  })
  const recorded = await run(test, ` handoff add ${activity.id} ${raw}`)
  expect(recorded.kind).toBe('success')
  expect(recorded.text).toContain('Origin: user-supplied external report')
  expect(recorded.text).toContain(`Recorded in DSH Session: ${test.session.id}`)
  expect(recorded.text).toContain('does not import a native Session or confirm external execution')
  const handoff = test.ctx.homeActivityHandoffs.list(activity.id)[0]
  if (handoff === undefined) throw new Error('The user-supplied handoff was not saved')

  const reopened = await run(test, ` open ${activity.id}`, test.secondaryAgent)
  expect(reopened.kind).toBe('success')
  expect(reopened.text).toContain(`External handoff: Claude Code interface — ${handoff.id}`)
  expect(reopened.text).toContain(`Recorded in DSH Session: ${test.session.id}`)
  expect(reopened.text).toContain('User-supplied source reference: https://example.invalid/review/42')
  expect(reopened.text).toContain('User-supplied artifact reference: Review notes — reports/review.md')
  expect(reopened.text).toContain('not been independently verified or accepted')
  expect(startActivation).not.toHaveBeenCalled()
})

it('corrects only the user annotation and shows its history beside the unchanged provider report', async () => {
  const test = await harness()
  const activity = await test.ctx.homeActivities.create({
    name: 'Release review', objective: 'Review the reported release state.',
    boundaries: { inScope: ['Compare provider results with current checks.'], outOfScope: ['Do not release.'] },
  })
  const delegation = await test.ctx.homeActivityDelegations.createRequest({
    activityId: activity.id, provider: 'spawn', task: 'Report release readiness.', parentSessionId: test.session.id,
  })
  const admission = {
    childSessionId: SessionId('annotation-child-session'),
    activationName: 'activity-annotation-review',
    admittedAt: '2026-11-17T00:00:01.000Z',
    source: 'subagents.startActivation' as const,
  }
  await test.ctx.homeActivityDelegations.recordAdmitted(delegation.id, admission)
  const report = await test.ctx.homeActivityDelegations.recordReported(delegation.id, admission, {
    stopReason: 'stop', outputText: 'The build is ready for release.', nonTextBlockTypes: [], outputTruncated: false,
    reportedAt: '2026-11-17T00:00:02.000Z', source: 'subagent-activation-result',
  })
  const startActivation = vi.spyOn(test.ctx.subagents, 'startActivation')
  const beforeCommandEvents = test.session.snapshotEvents().filter(event => event.type === 'turn/start' || event.type === 'turn/end')

  const first = await run(test, ` annotate ${activity.id} {"text":"The release appears ready based on the provider report."}`)
  expect(first.kind).toBe('success')
  expect(first.text).toContain('This starts the annotation history.')
  const correction = await run(test, ` annotate ${activity.id} {"text":"Correction: the release remains blocked because migration validation failed."}`)
  expect(correction.kind).toBe('success')
  expect(correction.text).toContain('revision 2')
  expect(correction.text).toContain('Earlier user annotations remain in history.')
  expect(correction.text).toContain('Provider-reported and specialist-authored facts were not changed.')

  const opened = await run(test, ` open ${activity.id}`, test.secondaryAgent)
  expect(opened.kind).toBe('success')
  expect(opened.text).toContain('Current annotation (revision 2): Correction: the release remains blocked because migration validation failed.')
  expect(opened.text).toContain('Revision 1 (')
  expect(opened.text).toContain('The release appears ready based on the provider report.')
  expect(opened.text).toContain('supersedes')
  expect(opened.text).toContain('Provider-reported output: The build is ready for release.')
  expect(opened.text).toContain('Provider report: received; DSH has not independently verified it.')
  expect(test.ctx.homeActivityDelegations.get(delegation.id)).toEqual(report)
  expect(test.ctx.homeActivityAnnotations.list(activity.id)).toHaveLength(2)
  expect(startActivation).not.toHaveBeenCalled()
  expect(test.session.snapshotEvents().filter(event => event.type === 'turn/start' || event.type === 'turn/end'))
    .toEqual(beforeCommandEvents)
})

it('requires a DSH restart before inspecting annotation history after a write failure', async () => {
  const test = await harness()
  const activity = await test.ctx.homeActivities.create({
    name: 'Write recovery', objective: 'Inspect annotation state after a storage failure.',
    boundaries: { inScope: ['Preserve the saved note.'], outOfScope: ['Do not retry automatically.'] },
  })
  vi.spyOn(test.ctx.homeActivityAnnotations, 'correct').mockRejectedValue(
    new ActivityAnnotationStorageError(new Error('injected storage failure')),
  )

  const result = await run(test, ` annotate ${activity.id} {"text":"A correction."}`)

  expect(result.kind).toBe('error')
  expect(result.text).toContain('persistence may be uncertain')
  expect(result.text).toContain(`Restart DSH, then run /activity open ${activity.id}`)
  expect(result.text).toContain('before deciding whether to retry')
})

it('bounds opened annotation history while retaining the full saved revision list', async () => {
  const test = await harness()
  const activity = await test.ctx.homeActivities.create({
    name: 'Long review history', objective: 'Inspect the latest coordination note.',
    boundaries: { inScope: ['Review saved notes.'], outOfScope: ['Do not execute work.'] },
  })
  const revisions: ActivityAnnotation[] = []
  for (let index = 0; index < 256; index += 1) {
    const previous = revisions.at(-1)
    revisions.push({
      id: brandString<ActivityAnnotationId>(randomUUID()),
      activityId: activity.id,
      revision: index + 1,
      text: `${index + 1}: ${'x'.repeat(3_990)}`,
      ...(previous === undefined ? {} : { supersedes: previous.id }),
      source: 'user-command',
      recordedAt: '2026-11-18T00:00:00.000Z',
    })
  }
  vi.spyOn(test.ctx.homeActivityAnnotations, 'list').mockReturnValue(Object.freeze(revisions))

  const opened = await run(test, ` open ${activity.id}`)

  expect(opened.kind).toBe('success')
  expect(opened.text).toContain('Current annotation (revision 256): 256:')
  expect(opened.text).toContain('248 earlier revisions are saved; this view shows the latest 8.')
  expect(opened.text).toContain('Revision 249 (')
  expect(opened.text).toContain('Revision 256 (')
  expect(opened.text).not.toContain('Revision 248 (')
  expect(opened.text?.length).toBeLessThan(50_000)
})

it('describes the visible annotation subset when the history limit is reached', async () => {
  const test = await harness()
  const activity = await test.ctx.homeActivities.create({
    name: 'Capped review history', objective: 'Keep the visible history limit accurate.',
    boundaries: { inScope: ['Review the current note.'], outOfScope: ['Do not change saved history.'] },
  })
  vi.spyOn(test.ctx.homeActivityAnnotations, 'correct').mockRejectedValue(
    new ActivityAnnotationError('annotation-limit', 'An Activity can have at most 256 annotation revisions.'),
  )

  const result = await run(test, ` annotate ${activity.id} {"text":"A new note."}`)

  expect(result.kind).toBe('error')
  expect(result.text).toContain('An Activity can have at most 256 annotation revisions.')
  expect(result.text).toContain(
    `Run /activity open ${activity.id} to view the current note and latest 8 revisions; older revisions remain saved but are not shown by that command.`,
  )
})

it('links selected Workspaces and Sessions independently and reopens them from another Session', async () => {
  const test = await harness()
  const saved = await run(test, ' create {"name":"Release readiness","objective":"Prepare the next release for review.","boundaries":{"inScope":["Review release notes"],"outOfScope":["Do not publish"]}}')
  const activityId = /ID: ([0-9a-f-]{36})/u.exec(saved.text ?? '')?.[1]
  expect(activityId).toBeDefined()
  const beforeSourceEvents = test.session.snapshotEvents()
  const firstWorkspace = '00000000-0000-4000-8000-000000000011'
  const secondWorkspace = '00000000-0000-4000-8000-000000000012'
  const otherSession = SessionId('stored-session-two')
  test.persistedSessions.set(otherSession, snapshot(otherSession))

  const workspaces = await run(test, ' workspaces', test.secondaryAgent)
  expect(workspaces.text).toContain(`Workspace: Project one — ${firstWorkspace}`)
  expect(workspaces.text).toContain(`Workspace: Project two — ${secondWorkspace}`)
  const sessions = await run(test, ' sessions', test.secondaryAgent)
  expect(sessions.text).toContain(`DSH Session: ${test.session.id}`)
  expect(sessions.text).toContain(`DSH Session: ${otherSession}`)

  const firstLink = await run(test, ` link ${activityId} workspace ${firstWorkspace}`, test.secondaryAgent)
  expect(firstLink.kind).toBe('success')
  expect(firstLink.text).toContain('records a reference only')
  await run(test, ` link ${activityId} workspace ${secondWorkspace}`, test.secondaryAgent)
  await run(test, ` link ${activityId} session ${test.session.id}`, test.secondaryAgent)
  await run(test, ` link ${activityId} session ${otherSession}`, test.secondaryAgent)
  const duplicateLink = await run(test, ` link ${activityId} session ${otherSession}`, test.secondaryAgent)
  expect(duplicateLink.kind).toBe('success')
  expect(duplicateLink.text).toContain('already linked')

  const opened = await run(test, ` open ${activityId}`, test.secondaryAgent)
  expect(opened.kind).toBe('success')
  expect(opened.text).toContain(`Workspace: Project one — ${firstWorkspace}`)
  expect(opened.text).toContain(`Workspace: Project two — ${secondWorkspace}`)
  expect(opened.text).toContain(`DSH Session: ${test.session.id}`)
  expect(opened.text).toContain(`DSH Session: ${otherSession}`)
  expect(opened.text).toContain('these links do not assign Sessions to Workspaces')
  expect(test.session.snapshotEvents()).toEqual(beforeSourceEvents)
  expect(test.persistence.open).not.toHaveBeenCalled()

  test.workspaces.delete(firstWorkspace)
  test.persistedSessions.delete(otherSession)
  const stale = await run(test, ` open ${activityId}`, test.secondaryAgent)
  expect(stale.text).toContain(`Unavailable Workspace: ${firstWorkspace}`)
  expect(stale.text).toContain(`Unavailable DSH Session: ${otherSession}`)
  expect(test.ctx.homeActivityAssociations.get(ActivityId(activityId!))).toMatchObject({
    workspaceIds: [WorkspaceId(firstWorkspace), WorkspaceId(secondWorkspace)],
    sessionIds: [test.session.id, otherSession],
  })
  expect(test.session.snapshotEvents()).toEqual(beforeSourceEvents)
})

it('reports association limits with a safe recovery command', async () => {
  const test = await harness()
  const activity = await test.ctx.homeActivities.create({
    name: 'Review', objective: 'Review the change.',
    boundaries: { inScope: ['Inspect the patch.'], outOfScope: ['Do not merge.'] },
  })
  const workspaceId = '10000000-0000-4000-8000-000000000001'
  const linkWorkspace = vi.spyOn(test.ctx.homeActivityAssociations, 'linkWorkspace').mockRejectedValueOnce(
    new HomeActivityAssociationError(
      'association-limit',
      'An Activity can have at most 256 Workspace references. Remove an existing Workspace reference before adding another.',
    ),
  )

  const result = await run(test, ` link ${activity.id} workspace ${workspaceId}`)
  expect(result).toMatchObject({ kind: 'error' })
  expect(result.text).toContain('An Activity can have at most 256 Workspace references.')
  expect(result.text).toContain(`Run /activity open ${activity.id}`)
  expect(result.text).toContain(`/activity unlink ${activity.id} workspace <workspace-id>`)
  expect(linkWorkspace).toHaveBeenCalledWith(
    ActivityId(activity.id), WorkspaceId(workspaceId),
  )
})

it('records user-linked artifact pointers for two Workspace contexts and shows absent revisions as unknown', async () => {
  const test = await harness()
  const activity = await test.ctx.homeActivities.create({
    name: 'Two repository review', objective: 'Inspect separately delegated outputs.',
    boundaries: { inScope: ['Review each output in its own Workspace.'], outOfScope: ['Do not merge or release.'] },
  })
  const firstWorkspace = WorkspaceId('00000000-0000-4000-8000-000000000011')
  const secondWorkspace = WorkspaceId('00000000-0000-4000-8000-000000000012')
  await test.ctx.homeActivityAssociations.linkWorkspace(activity.id, firstWorkspace)
  await test.ctx.homeActivityAssociations.linkWorkspace(activity.id, secondWorkspace)
  const firstDelegation = await test.ctx.homeActivityDelegations.createRequest({
    activityId: activity.id, provider: 'spawn', task: 'Inspect repository one output.', parentSessionId: test.session.id,
  })
  const secondDelegation = await test.ctx.homeActivityDelegations.createRequest({
    activityId: activity.id, provider: 'spawn', task: 'Inspect repository two output.', parentSessionId: test.secondarySession.id,
  })
  const eventsBefore = test.session.snapshotEvents()
  const first = await run(test, ` artifact add ${activity.id} ${firstDelegation.id} ${firstWorkspace} {"label":"Repository one report","location":"reports/review.md"}`)
  const second = await run(test, ` artifact add ${activity.id} ${secondDelegation.id} ${secondWorkspace} {"label":"Repository two patch","location":"src/change.ts","revision":"${'b'.repeat(40)}"}`)
  expect(first.kind).toBe('success')
  expect(first.text).toContain('Source revision: unknown')
  expect(first.text).toContain(`Requesting Session: ${test.session.id}`)
  expect(first.text).toContain('This is a user-linked pointer only')
  expect(second.kind).toBe('success')
  expect(second.text).toContain(`User-selected Workspace context: ${secondWorkspace}`)
  expect(second.text).toContain(`Requesting Session: ${test.secondarySession.id}`)
  expect(second.text).toContain('does not verify execution context')
  const eventsAfter = test.session.snapshotEvents()
  expect(eventsAfter.filter(event => !event.type.startsWith('command/')))
    .toEqual(eventsBefore.filter(event => !event.type.startsWith('command/')))

  const opened = await run(test, ` open ${activity.id}`, test.secondaryAgent)
  expect(opened.kind).toBe('success')
  expect(opened.text).toContain(`Workspace: Project one — ${firstWorkspace}`)
  expect(opened.text).toContain(`Workspace: Project two — ${secondWorkspace}`)
  expect(opened.text).toContain(`Delegation: ${firstDelegation.id}`)
  expect(opened.text).toContain(`Delegation: ${secondDelegation.id}`)
  expect(opened.text).toContain(`Requesting Session: ${test.session.id}`)
  expect(opened.text).toContain(`Requesting Session: ${test.secondarySession.id}`)
  expect(opened.text).toContain('execution Workspace unverified')
  expect(opened.text).toContain('Source location: reports/review.md')
  expect(opened.text).toContain(`Source revision: ${'b'.repeat(40)}`)
  expect(opened.text).toContain('Source revision: unknown')
  expect(opened.text).toContain('producer and contents are not independently verified')
  expect(opened.text).not.toContain('user-accepted')
})

it('rejects a pointer whose Workspace is not linked to the Activity', async () => {
  const test = await harness()
  const activity = await test.ctx.homeActivities.create({
    name: 'Workspace ownership', objective: 'Keep references attributed.',
    boundaries: { inScope: ['Record a pointer.'], outOfScope: ['Do not change the source.'] },
  })
  const delegation = await test.ctx.homeActivityDelegations.createRequest({
    activityId: activity.id, provider: 'spawn', task: 'Review output.', parentSessionId: test.session.id,
  })
  const result = await run(test, ` artifact add ${activity.id} ${delegation.id} 00000000-0000-4000-8000-000000000012 {"label":"Misattributed","location":"report.md"}`)
  expect(result).toMatchObject({ kind: 'error' })
  expect(result.text).toContain('Workspace is not linked to this Activity')
  expect(test.ctx.homeActivityArtifacts.list(activity.id)).toEqual([])
})

it('shows a user-selected Workspace separately when it differs from the delegation Session', async () => {
  const test = await harness()
  const activity = await test.ctx.homeActivities.create({
    name: 'Unverified artifact context', objective: 'Keep the source context visible.',
    boundaries: { inScope: ['Record a pointer.'], outOfScope: ['Do not treat a pointer as proof.'] },
  })
  const firstWorkspace = WorkspaceId('00000000-0000-4000-8000-000000000011')
  const secondWorkspace = WorkspaceId('00000000-0000-4000-8000-000000000012')
  await test.ctx.homeActivityAssociations.linkWorkspace(activity.id, firstWorkspace)
  await test.ctx.homeActivityAssociations.linkWorkspace(activity.id, secondWorkspace)
  const delegation = await test.ctx.homeActivityDelegations.createRequest({
    activityId: activity.id, provider: 'spawn', task: 'Inspect a result.', parentSessionId: test.session.id,
  })

  const recorded = await run(
    test,
    ` artifact add ${activity.id} ${delegation.id} ${secondWorkspace} {"label":"User-selected context","location":"report.md"}`,
  )
  expect(recorded.kind).toBe('success')
  const opened = await run(test, ` open ${activity.id}`, test.secondaryAgent)
  expect(opened.text).toContain(`Delegation: ${delegation.id}`)
  expect(opened.text).toContain(`Requesting Session: ${test.session.id}`)
  expect(opened.text).toContain('User-selected Workspace context (execution Workspace unverified): Project two')
  expect(opened.text).toContain('Reference recorded by user command; its producer and contents are not independently verified.')
})

it('separates unknown references from storage failures and supports unlink correction', async () => {
  const test = await harness()
  const activity = await test.ctx.homeActivities.create({
    name: 'Review', objective: 'Review the change.',
    boundaries: { inScope: ['Inspect the patch.'], outOfScope: ['Do not merge.'] },
  })
  const unknownWorkspace = '00000000-0000-4000-8000-000000000099'
  const missingActivity = await run(test, ' link 00000000-0000-4000-8000-000000000098 workspace ' + unknownWorkspace)
  expect(missingActivity.kind).toBe('error')
  expect(missingActivity.text).toContain('Run /activity list')
  const unknownSession = SessionId('unknown-session')
  const missingWorkspace = await run(test, ` link ${activity.id} workspace ${unknownWorkspace}`)
  expect(missingWorkspace.kind).toBe('error')
  expect(missingWorkspace.text).toContain('Run /activity workspaces')
  const missingSession = await run(test, ` link ${activity.id} session ${unknownSession}`)
  expect(missingSession.kind).toBe('error')
  expect(missingSession.text).toContain('Run /activity sessions')
  const firstWorkspace = '00000000-0000-4000-8000-000000000011'
  const replacementWorkspace = '00000000-0000-4000-8000-000000000012'
  await run(test, ` link ${activity.id} workspace ${firstWorkspace}`)
  const unlinked = await run(test, ` unlink ${activity.id} workspace ${firstWorkspace}`)
  expect(unlinked.kind).toBe('success')
  expect(unlinked.text).toContain('Workspace record remain unchanged')
  await run(test, ` link ${activity.id} workspace ${replacementWorkspace}`)
  expect(test.ctx.homeActivities.get(activity.id)).toEqual(activity)
  expect(test.ctx.homeActivityAssociations.get(activity.id)).toEqual({
    workspaceIds: [WorkspaceId(replacementWorkspace)], sessionIds: [],
  })

  vi.spyOn(test.ctx.homeActivityAssociations, 'linkWorkspace').mockRejectedValueOnce(new StorageError('unknown-state', 'private path'))
  const storageFailure = await run(test, ` link ${activity.id} workspace ${replacementWorkspace}`)
  expect(storageFailure.kind).toBe('error')
  expect(storageFailure.text).toContain('Activity association storage failed')
})

it('handles empty catalogs and rejects oversized command input', async () => {
  const test = await harness()
  const empty = await run(test, ' list')
  expect(empty.kind).toBe('success')
  expect(empty.text).toContain('No saved Activities')
  const oversized = await run(test, ` ${'x'.repeat(16_385)}`)
  expect(oversized.kind).toBe('error')
  expect(oversized.text).toContain('must not exceed 16384 bytes')
  const oversizedAssociation = await run(test, ` workspaces ${'x'.repeat(16_385)}`)
  expect(oversizedAssociation.kind).toBe('error')
  expect(oversizedAssociation.text).toContain('must not exceed 16384 bytes')
})

it('renders unavailable, empty, and unreadable Workspace and Session catalogs', async () => {
  const test = await harness()
  const firstWorkspace = test.workspaces.get('00000000-0000-4000-8000-000000000011')!
  vi.spyOn(firstWorkspace, 'status').mockResolvedValue('missing-dir')
  const withoutCwdId = SessionId('session-without-cwd')
  const withoutCwd = snapshot(withoutCwdId)
  const { cwd: _cwd, ...header } = withoutCwd.header
  test.persistedSessions.set(withoutCwdId, { ...withoutCwd, header })

  const workspaces = await run(test, ' workspaces')
  expect(workspaces.text).toContain('Directory status: unavailable.')
  const sessions = await run(test, ' sessions')
  expect(sessions.text).toContain(`DSH Session: ${withoutCwdId}`)
  expect(sessions.text).not.toContain(`Session working directory: C:\\sessions\\${withoutCwdId}`)
  const activity = await test.ctx.homeActivities.create({
    name: 'Review', objective: 'Review the change.',
    boundaries: { inScope: ['Inspect the patch.'], outOfScope: ['Do not merge.'] },
  })
  await test.ctx.homeActivityAssociations.linkWorkspace(activity.id, WorkspaceId(firstWorkspace.id))
  await test.ctx.homeActivityAssociations.linkSession(activity.id, withoutCwdId)
  const opened = await run(test, ` open ${activity.id}`)
  expect(opened.text).toContain('Directory status: unavailable; the Workspace record remains linked.')
  expect(opened.text).not.toContain(`Session working directory: C:\\sessions\\${withoutCwdId}`)

  test.workspaces.clear()
  test.persistedSessions.clear()
  expect((await run(test, ' workspaces')).text).toContain('No Workspaces are registered.')
  expect((await run(test, ' sessions')).text).toContain('No stored DSH Sessions are available.')

  vi.spyOn(test.workspaceRegistry, 'list').mockImplementation(() => { throw new Error('private Workspace path') })
  expect(await run(test, ' workspaces')).toEqual({
    kind: 'error', text: 'The Workspace catalog could not be read; no available contexts were confirmed.',
  })
  vi.spyOn(test.persistence, 'list').mockRejectedValueOnce(new Error('private Session path'))
  expect(await run(test, ' sessions')).toEqual({
    kind: 'error', text: 'The DSH Session catalog could not be read; no available Sessions were confirmed.',
  })
})

it('validates link and unlink identities and reports changed and unchanged results', async () => {
  const test = await harness()
  const activity = await test.ctx.homeActivities.create({
    name: 'Review', objective: 'Review the change.',
    boundaries: { inScope: ['Inspect the patch.'], outOfScope: ['Do not merge.'] },
  })
  const workspaceId = '00000000-0000-4000-8000-000000000011'
  const sessionId = SessionId('session-to-unlink')
  test.persistedSessions.set(sessionId, snapshot(sessionId))

  for (const action of ['link', 'unlink']) {
    expect((await run(test, ` ${action} malformed workspace ${workspaceId}`)).text).toContain('Activity id must be a UUID.')
    expect((await run(test, ` ${action} ${activity.id} workspace invalid`)).text).toContain('Workspace id must be a UUID.')
    expect((await run(test, ` ${action} ${activity.id} session ${'s'.repeat(257)}`)).text)
      .toContain('Session id must be one non-whitespace token of at most 256 characters.')
  }
  expect((await run(test, ' workspaces extra')).text).toContain('Usage: /activity')

  expect((await run(test, ` unlink ${activity.id} workspace ${workspaceId}`)).text).toContain('no context was changed')
  expect((await run(test, ` unlink ${activity.id} session ${sessionId}`)).text).toContain('no context was changed')
  expect((await run(test, ` unlink 00000000-0000-4000-8000-000000000098 session ${sessionId}`)).text)
    .toContain('Run /activity list')
  await run(test, ` link ${activity.id} workspace ${workspaceId}`)
  await run(test, ` link ${activity.id} session ${sessionId}`)
  expect((await run(test, ` unlink ${activity.id} workspace ${workspaceId}`)).text).toContain('Workspace record remain unchanged')
  expect((await run(test, ` unlink ${activity.id} session ${sessionId}`)).text).toContain('Session log remain unchanged')

  vi.spyOn(test.ctx.homeActivityAssociations, 'linkWorkspace').mockRejectedValueOnce(
    new HomeActivityAssociationStorageError(new Error('private storage path')),
  )
  expect((await run(test, ` link ${activity.id} workspace ${workspaceId}`)).text).toContain('Activity association storage failed')
  vi.spyOn(test.ctx.homeActivityAssociations, 'linkWorkspace').mockRejectedValueOnce(new Error('untrusted registry error'))
  expect((await run(test, ` link ${activity.id} workspace ${workspaceId}`)).text)
    .toContain('The selected context could not be verified')
})

it('returns expected Activity errors and a safe message for other create failures', async () => {
  const test = await harness()
  vi.spyOn(test.ctx.homeActivities, 'create').mockRejectedValueOnce(new ActivityError('invalid-request', 'specific validation failure'))
  await expect(run(test, ' create {"name":"x","objective":"y","boundaries":{"inScope":["z"],"outOfScope":[]}}'))
    .resolves.toEqual({ kind: 'error', text: 'specific validation failure' })
  vi.spyOn(test.ctx.homeActivities, 'create').mockRejectedValueOnce(new Error('private storage location'))
  await expect(run(test, ' create {"name":"x","objective":"y","boundaries":{"inScope":["z"],"outOfScope":[]}}'))
    .resolves.toEqual({
      kind: 'error',
      text: 'Activity could not be saved. Run /activity list before retrying.',
    })
})

it('does not expose details when Activity reads fail', async () => {
  const test = await harness()
  vi.spyOn(test.ctx.homeActivities, 'list').mockImplementation(() => { throw new Error('private storage location') })
  await expect(run(test, ' list')).resolves.toEqual({
    kind: 'error',
    text: 'Activity or saved strategic and context history could not be read; no current link state was confirmed.',
  })
  const activity = await test.ctx.homeActivities.create({
    name: 'Read failure', objective: 'Keep an existing Activity intact.',
    boundaries: { inScope: ['Read saved reports.'], outOfScope: ['Do not start execution.'] },
  })
  vi.spyOn(test.ctx.homeActivityDelegations, 'list').mockImplementation(() => { throw new Error('private provider data') })
  await expect(run(test, ` open ${activity.id}`)).resolves.toEqual({
    kind: 'error',
    text: 'Activity or saved strategic and context history could not be read; no current link state was confirmed.',
  })
})

it('reports an ambiguous storage failure with a safe list-before-retry instruction', async () => {
  const test = await harness()
  vi.spyOn(test.ctx.homeActivities, 'create').mockRejectedValue(new StorageError('unknown-state', 'private storage path'))
  await expect(run(test, ' create {"name":"x","objective":"y","boundaries":{"inScope":["z"],"outOfScope":[]}}'))
    .resolves.toEqual({
      kind: 'error',
      text: 'Activity storage could not confirm the save. Run /activity list before retrying.',
    })
})

it('keeps a successful provider report separate from failed verification and the user disposition across Sessions', async () => {
  const test = await harness()
  const activity = await test.ctx.homeActivities.create({
    name: 'Release review', objective: 'Review a reported release change.',
    boundaries: { inScope: ['Inspect the report and evidence.'], outOfScope: ['Do not publish the release.'] },
  })
  const delegation = await test.ctx.homeActivityDelegations.createRequest({
    activityId: activity.id,
    provider: 'spawn',
    task: 'Review the release change.',
    parentSessionId: test.session.id,
  })
  const admission = {
    childSessionId: SessionId('review-child'),
    activationName: 'activity-review',
    admittedAt: '2026-11-18T12:00:00.000Z',
    source: 'subagents.startActivation' as const,
  }
  await test.ctx.homeActivityDelegations.recordAdmitted(delegation.id, admission)
  await test.ctx.homeActivityDelegations.recordReported(delegation.id, admission, {
    stopReason: 'stop',
    outputText: 'The provider reported the requested change complete.',
    nonTextBlockTypes: [],
    outputTruncated: false,
    reportedAt: '2026-11-18T12:01:00.000Z',
    source: 'subagent-activation-result',
  })
  const providerReport = test.ctx.homeActivityDelegations.get(delegation.id)
  const startActivation = vi.spyOn(test.ctx.subagents, 'startActivation')

  const initial = await run(test, ` open ${activity.id}`, test.secondaryAgent)
  expect(initial.text).toContain('Delegation state: reported.')
  expect(initial.text).toContain('Provider report: received; DSH has not independently verified it.')
  expect(initial.text).toContain('User disposition: pending; no review has been recorded.')
  expect(initial.text).toContain('Verification evidence: none recorded.')

  const recorded = await run(test, ` review set ${activity.id} ${delegation.id} {"disposition":"requires-investigation","evidence":{"source":"Release CI run","result":"failed","summary":"The publish validation job failed.","reference":"https://example.test/checks/release-validation","observedAt":"2026-11-18T12:02:00.000Z"}}`)
  expect(recorded).toMatchObject({ kind: 'success' })
  expect(recorded.text).toContain('User-supplied evidence recorded: Release CI run reports failed.')
  expect(recorded.text).toContain('DSH did not verify its source or result.')
  expect(recorded.text).toContain('provider execution report was not changed')

  const conflicting = await run(test,
    ` review set ${activity.id} ${delegation.id} {"disposition":"requires-investigation","evidence":{"source":"Independent smoke check","result":"passed","summary":"The smoke check reported success."}}`)
  expect(conflicting.text).toContain('Independent smoke check reports passed.')

  const reopened = await run(test, ` open ${activity.id}`, test.secondaryAgent)
  expect(reopened.text).toContain('Delegation state: reported.')
  expect(reopened.text).toContain('Provider report: received; DSH has not independently verified it.')
  expect(reopened.text).toContain('User disposition: requires investigation')
  expect(reopened.text).toContain('Release CI run reports failed.')
  expect(reopened.text).toContain('The publish validation job failed.')
  expect(reopened.text).toContain('Evidence observed: 2026-11-18T12:02:00.000Z')
  expect(reopened.text).toContain('Independent smoke check reports passed.')
  expect(reopened.text).toContain('The smoke check reported success.')
  expect(reopened.text).toContain('not checked by DSH')
  expect(test.ctx.homeActivityDelegations.get(delegation.id)).toEqual(providerReport)

  const accepted = await run(test, ` review set ${activity.id} ${delegation.id} {"disposition":"accepted"}`)
  expect(accepted.text).toContain('User disposition recorded: accepted.')
  expect(accepted.text).toContain('previously recorded evidence was retained')
  const acceptedView = await run(test, ` open ${activity.id}`, test.secondaryAgent)
  expect(acceptedView.text).toContain('Delegation state: reported.')
  expect(acceptedView.text).toContain('Provider report: received; DSH has not independently verified it.')
  expect(acceptedView.text).toContain('User disposition: accepted')
  expect(acceptedView.text).not.toContain('not verified or accepted')
  expect(acceptedView.text).toContain('Release CI run reports failed.')
  expect(test.ctx.homeActivityDelegations.get(delegation.id)).toEqual(providerReport)
  expect(startActivation).not.toHaveBeenCalled()
})

it('classifies known provider stop reasons and shows report source and freshness', async () => {
  const test = await harness()
  const activity = await test.ctx.homeActivities.create({
    name: 'Provider outcome review', objective: 'Inspect outcome source fields.',
    boundaries: { inScope: ['Compare provider status with its report.'], outOfScope: ['Do not retry work.'] },
  })
  const cases = [
    ['completed', 'provider-reported completion; not independently verified'],
    ['error', 'provider-reported failure; output may be partial'],
    ['aborted', 'provider-reported interruption; output may be partial'],
    ['max-tokens', 'partial output; the provider reached its token limit'],
    ['refusal', 'provider refusal; the requested task was not completed'],
    ['provider-specific-stop', 'unknown; the provider stop reason is not classified'],
  ] as const
  for (const [index, [stopReason]] of cases.entries()) {
    const delegation = await test.ctx.homeActivityDelegations.createRequest({
      activityId: activity.id,
      provider: 'spawn',
      task: `Inspect outcome ${stopReason}.`,
      parentSessionId: test.session.id,
    })
    const admission = {
      childSessionId: SessionId(`outcome-child-${index}`),
      activationName: 'activity-outcome-review',
      admittedAt: `2026-11-18T12:00:${String(index).padStart(2, '0')}.000Z`,
      source: 'subagents.startActivation' as const,
    }
    await test.ctx.homeActivityDelegations.recordAdmitted(delegation.id, admission)
    await test.ctx.homeActivityDelegations.recordReported(delegation.id, admission, {
      stopReason,
      outputText: `Provider output for ${stopReason}.`,
      nonTextBlockTypes: [],
      outputTruncated: false,
      reportedAt: `2026-11-18T12:01:${String(index).padStart(2, '0')}.000Z`,
      source: 'subagent-activation-result',
    })
  }
  const startActivation = vi.spyOn(test.ctx.subagents, 'startActivation')

  const opened = await run(test, ` open ${activity.id}`, test.secondaryAgent)

  for (const [, expected] of cases) expect(opened.text).toContain(`Reported outcome: ${expected}.`)
  expect(opened.text).toContain('Provider report source: subagent-activation-result.')
  expect(opened.text).toContain('Provider report observed at: 2026-11-18T12:01:00.000Z.')
  expect(opened.text).toContain('Freshness: unknown; DSH has no freshness check for this saved report, so it may be stale.')
  expect(opened.text).toContain('Provider stop reason: provider-specific-stop')
  expect(opened.text).toContain('Provider report: received; DSH has not independently verified it.')
  expect(startActivation).not.toHaveBeenCalled()
})

it('distinguishes rejected startup from unknown recovery and records available source times', async () => {
  const test = await harness()
  const activity = await test.ctx.homeActivities.create({
    name: 'Recovered outcomes', objective: 'Inspect unresolved execution facts.',
    boundaries: { inScope: ['Inspect saved outcome facts.'], outOfScope: ['Do not restart them.'] },
  })
  const failed = await test.ctx.homeActivityDelegations.createRequest({
    activityId: activity.id, provider: 'spawn', task: 'Record a rejected start.', parentSessionId: test.session.id,
  })
  await test.ctx.homeActivityDelegations.markNotAdmitted(failed.id, 'The selected provider is unavailable.')
  const uncertain = await test.ctx.homeActivityDelegations.createRequest({
    activityId: activity.id, provider: 'spawn', task: 'Record an uncertain start.', parentSessionId: test.session.id,
  })
  await test.ctx.homeActivityDelegations.markUnconfirmed(uncertain.id, undefined, 'restart-before-admission-recorded')
  const startActivation = vi.spyOn(test.ctx.subagents, 'startActivation')

  const opened = await run(test, ` open ${activity.id}`, test.secondaryAgent)

  expect(opened.text).toContain('Outcome: startup failed before DSH admission; no activation was published.')
  expect(opened.text).toContain('Failure source: subagents.startActivation.')
  expect(opened.text).toContain('Failure observed at: unavailable (the failure time was not recorded).')
  expect(opened.text).toContain('Outcome: unknown; no provider result was recorded.')
  expect(opened.text).toContain('Uncertainty source: application restart recovery.')
  expect(opened.text).toMatch(/Uncertainty observed at: 2026-\d\d-\d\dT/u)
  expect(opened.text).toContain('Opening an Activity displays saved intent and reported facts; it does not start work or activate a Goal.')
  expect(startActivation).not.toHaveBeenCalled()
})

it('does not imply verification evidence exists when recording a disposition alone', async () => {
  const test = await harness()
  const activity = await test.ctx.homeActivities.create({
    name: 'Evidence-free review', objective: 'Review a reported provider result.',
    boundaries: { inScope: ['Inspect the provider report.'], outOfScope: ['Do not rerun the provider.'] },
  })
  const delegation = await test.ctx.homeActivityDelegations.createRequest({
    activityId: activity.id,
    provider: 'spawn',
    task: 'Summarize the requested change.',
    parentSessionId: test.session.id,
  })
  const admission = {
    childSessionId: SessionId('evidence-free-child'),
    activationName: 'activity-review',
    admittedAt: '2026-11-18T12:00:00.000Z',
    source: 'subagents.startActivation' as const,
  }
  await test.ctx.homeActivityDelegations.recordAdmitted(delegation.id, admission)
  await test.ctx.homeActivityDelegations.recordReported(delegation.id, admission, {
    stopReason: 'stop',
    outputText: 'The provider reported completion.',
    nonTextBlockTypes: [],
    outputTruncated: false,
    reportedAt: '2026-11-18T12:01:00.000Z',
    source: 'subagent-activation-result',
  })

  const recorded = await run(test, ` review set ${activity.id} ${delegation.id} {"disposition":"accepted"}`)

  expect(recorded.text).toContain('User disposition recorded: accepted.')
  expect(recorded.text).toContain('No verification evidence is currently recorded.')
  expect(recorded.text).not.toContain('previously recorded evidence was retained')
})

it('validates review commands and reports safe selection, read, and write failures', async () => {
  const test = await harness()
  const activity = await test.ctx.homeActivities.create({
    name: 'Release review', objective: 'Review a reported release change.',
    boundaries: { inScope: ['Inspect the report.'], outOfScope: ['Do not publish.'] },
  })
  const delegation = await test.ctx.homeActivityDelegations.createRequest({
    activityId: activity.id,
    provider: 'spawn',
    task: 'Review the release change.',
    parentSessionId: test.session.id,
  })
  const foreignActivity = await test.ctx.homeActivities.create({
    name: 'Other release', objective: 'Review a separate report.',
    boundaries: { inScope: ['Inspect the other report.'], outOfScope: ['Do not publish.'] },
  })
  const foreignDelegation = await test.ctx.homeActivityDelegations.createRequest({
    activityId: foreignActivity.id,
    provider: 'spawn',
    task: 'Review the other release.',
    parentSessionId: test.session.id,
  })
  const details = '{"disposition":"accepted"}'

  const prematureReview = await run(test, ` review set ${activity.id} ${delegation.id} ${details}`)
  expect(prematureReview.kind).toBe('error')
  expect(prematureReview.text).toContain('A provider report is required before recording a review.')
  expect(prematureReview.text).toContain(`Run /activity open ${activity.id} after its provider report is recorded, then retry the review.`)
  expect(test.ctx.homeActivityReviews.get(activity.id, delegation.id)).toBeUndefined()

  expect((await run(test, ' review')).text).toContain('Usage: /activity review set')
  expect((await run(test, ` review set invalid ${delegation.id} ${details}`)).text).toContain('Activity id must be a UUID.')
  expect((await run(test, ` review set ${activity.id} invalid ${details}`)).text).toContain('Delegation id must be a UUID.')
  expect((await run(test, ` review set ${activity.id} ${delegation.id} {`)).text).toContain('Review details must be valid JSON.')
  expect((await run(test, ` review set ${activity.id} ${delegation.id} {"disposition":"unknown"}`)).text)
    .toContain('Review details are invalid:')
  expect((await run(test, ` review set ${'x'.repeat(16_500)}`)).text).toContain('must not exceed 16384 bytes')
  expect((await run(test, ` create ${'x'.repeat(16_500)}`)).text).toContain('must not exceed 16384 bytes')

  expect((await run(test, ` review set 00000000-0000-4000-8000-000000000098 ${delegation.id} ${details}`)).text)
    .toContain('Run /activity list to choose a saved Activity id.')
  expect((await run(test, ` review set ${activity.id} 00000000-0000-4000-8000-000000000099 ${details}`)).text)
    .toContain(`Run /activity open ${activity.id} to choose a saved delegation id.`)
  expect((await run(test, ` review set ${activity.id} ${foreignDelegation.id} ${details}`)).text)
    .toContain('Choose a delegation recorded for this Activity.')

  const admission = {
    childSessionId: SessionId('review-validation-child'),
    activationName: 'activity-review',
    admittedAt: '2026-11-18T12:00:00.000Z',
    source: 'subagents.startActivation' as const,
  }
  await test.ctx.homeActivityDelegations.recordAdmitted(delegation.id, admission)
  await test.ctx.homeActivityDelegations.recordReported(delegation.id, admission, {
    stopReason: 'stop',
    outputText: 'The provider reported completion.',
    nonTextBlockTypes: [],
    outputTruncated: false,
    reportedAt: '2026-11-18T12:01:00.000Z',
    source: 'subagent-activation-result',
  })

  vi.spyOn(test.ctx.homeActivityReviews, 'record').mockRejectedValueOnce(
    new ActivityReviewError('evidence-limit', 'No further evidence can be added.'),
  )
  expect((await run(test, ` review set ${activity.id} ${delegation.id} ${details}`)).text)
    .toContain(`Inspect saved review evidence with /activity open ${activity.id}.`)
  vi.spyOn(test.ctx.homeActivityReviews, 'record').mockRejectedValueOnce(
    new ActivityReviewStorageError(new Error('private storage path')),
  )
  expect((await run(test, ` review set ${activity.id} ${delegation.id} ${details}`)).text)
    .toContain('Activity review storage failed; no updated review was confirmed.')
  vi.spyOn(test.ctx.homeActivityReviews, 'record').mockRejectedValueOnce(new Error('private service state'))
  expect((await run(test, ` review set ${activity.id} ${delegation.id} ${details}`)).text)
    .toContain('The selected Activity and delegation could not be confirmed; no updated review was recorded.')

  await test.ctx.homeActivityReviews.record({
    activityId: activity.id, delegationId: delegation.id, disposition: 'pending',
  })
  expect((await run(test, ` open ${activity.id}`)).text).toContain('Verification evidence: none recorded.')
  vi.spyOn(test.ctx.homeActivityReviews, 'get').mockImplementationOnce(() => {
    throw new ActivityReviewStorageError(new Error('private storage path'))
  })
  expect((await run(test, ` open ${activity.id}`)).text)
    .toContain('User review state could not be read; no current disposition or evidence was confirmed.')
})

it('issues, inspects, and revokes a bounded owner standing mandate over linked Activity members', async () => {
  const test = await harness()
  expect(existsSync(join(test.dshHome, 'standing-mandate-host.lock'))).toBe(true)
  const activity = await test.ctx.homeActivities.create({
    name: 'Bounded supervision Activity',
    objective: 'Exercise a bounded standing mandate.',
    boundaries: { inScope: ['Do the bounded work.'], outOfScope: ['Do not merge or deploy.'] },
  })
  const workspaceId = WorkspaceId('00000000-0000-4000-8000-000000000011')
  const workspace = test.workspaces.get(workspaceId)
  if (workspace === undefined) throw new Error('workspace fixture missing')
  Object.defineProperty(workspace, 'sessionIds', { value: [test.secondarySession.id], configurable: true })
  await test.ctx.homeActivityAssociations.linkWorkspace(activity.id, workspaceId)
  await test.ctx.homeActivityAssociations.linkSession(activity.id, test.session.id)
  await test.ctx.homeActivityAssociations.linkSession(activity.id, test.secondarySession.id)
  const expiresAt = new Date(Date.now() + 60 * 60 * 1000).toISOString()
  const details = JSON.stringify({
    activityId: activity.id,
    supervisorSessionId: String(test.session.id),
    workspaceIds: [String(workspaceId)],
    targetSessionIds: [String(test.secondarySession.id)],
    allowedChangeKinds: ['read-only', 'analysis'],
    allocationTokens: 50_000,
    expiresAt,
    label: 'Bounded supervision',
  })

  const issued = await run(test, ` mandate issue ${details}`)
  expect(issued.kind).toBe('success')
  expect(issued.text).toContain('Standing mandate issued:')
  expect(issued.text).toContain('Cumulative provider-token allocation: 50,000')
  const mandateId = /Standing mandate issued: ([0-9a-f-]+)/u.exec(issued.text ?? '')?.[1]
  if (mandateId === undefined) throw new Error('mandate id missing')
  const duplicate = await run(test, ` mandate issue ${details}`)
  expect(duplicate.kind).toBe('error')
  expect(duplicate.text).toContain('already has an active standing mandate')
  const status = await run(test, ` mandate status ${mandateId}`)
  expect(status.kind).toBe('success')
  expect(status.text).toContain('Selected target Sessions:')
  expect(status.text).toContain('Available for new reservations: 50,000')
  expect(status.text).toContain('Principal: local owner')
  const revoked = await run(test, ` mandate revoke ${mandateId}`)
  expect(revoked.kind).toBe('success')
  expect(revoked.text).toContain('no new responsibility may reserve')
  const inactive = await run(test, ` mandate status ${mandateId}`)
  expect(inactive.text).toContain('State: inactive')
  const outside = await run(test, ` mandate issue ${JSON.stringify({
    ...JSON.parse(details),
    targetSessionIds: [String(test.session.id)],
  })}`)
  expect(outside.kind).toBe('error')
  expect(outside.text).toContain('cannot also be a target')
  const wrongSession = await run(test, ` mandate issue ${details}`, test.secondaryAgent)
  expect(wrongSession.kind).toBe('error')
  expect(wrongSession.text).toContain('must be issued from the supervising Session')
})
