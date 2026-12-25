import { afterAll, expect, it, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import type { Agent, AgentStatus } from '@deepseek-ai/dsh-agent'
import { createInboxStub, unsupportedModel } from '@deepseek-ai/dsh-agent-loop-testkit'
import { SessionId } from '@deepseek-ai/dsh-session'
import SessionStore from '@deepseek-ai/dsh-session-store'
import { createTestSession } from './fixtures/sessions.ts'
import { MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import { ToolCallId, createToolResultMessage, createUserMessage } from '@deepseek-ai/dsh-llm'
import type { ToolDefinition, ToolExecutionToken, ToolRunContext } from '@deepseek-ai/dsh-tools'
import HomeActivityService, { ActivityId } from '@deepseek-ai/dsh-home-activity'
import HomeActivityAssociationService from '@deepseek-ai/dsh-home-activity/associations'
import HomeActivityResponsibilityService, { activityResponsibilityRequestId } from '@deepseek-ai/dsh-home-activity/responsibilities'
import Storage from '@deepseek-ai/dsh-storage'
import * as StorageDomain from '@deepseek-ai/dsh-storage-domain'
import * as StorageJson from '@deepseek-ai/dsh-storage-json'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { classifyDetectedPaths, classifyPathDelta, describeTargetBaseline, governedExpenditureStream, registerActivityObjectiveTools } from '../src/objective-dispatch.ts'
import { registerDefaultExpenditureGovernance } from '../src/index.ts'
import { ExpenditureEnvelope } from '../src/expenditure-envelope.ts'
import { ExpenditureEnvelopeStore } from '../src/expenditure-store.ts'
import { StandingMandateStore } from '../src/standing-mandate.ts'

const RECEIPT_PREFIX = 'Accepted objective prompt receipt: '
const PURSUE = 'pursue_activity_objective'
const COLLECT = 'collect_activity_objective_results'
const INTERRUPT = 'interrupt_activity_objective'
const VERIFY = 'record_activity_verification'

const roots: string[] = []
const contexts: Context[] = []
const originalAutonomy = process.env.DSH_SUPERAGENT_AUTONOMY

afterAll(async () => {
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
  if (originalAutonomy === undefined) delete process.env.DSH_SUPERAGENT_AUTONOMY
  else process.env.DSH_SUPERAGENT_AUTONOMY = originalAutonomy
})

/** One registered Workspace stand-in carrying only what the dispatch path reads. */
interface FakeWorkspace {
  readonly id: string
  readonly title: string
  readonly path: string
  readonly sessionIds: SessionId[]
}

/** Passive Session state the fake Session Controller samples. */
interface FakeState {
  cursor: number
  active: boolean
  running: boolean
  queue: unknown[]
  pendingInput: string[]
}

/** One prompt the fake Session Controller accepted. */
interface PromptRecord {
  readonly requestId: string
  readonly sessionId: SessionId
  readonly text: string
}

/** Exact bounded responsibility supplied for one target. */
interface TargetInput {
  readonly path: string
  readonly task: string
  readonly expectedOutcome: string
  readonly inScope: string[]
  readonly outOfScope: string[]
  readonly prerequisites: string[]
  readonly conflictingWork: string[]
  readonly allowedPaths?: string[]
  readonly protectedPaths?: string[]
  readonly verification?: string[]
  readonly tokenBudget?: number
  readonly hardTokenEnvelope?: number
  readonly sessionId?: string
  readonly freshSession?: boolean
  readonly handoff?: string
}

/** Minimal structural view of the receipt the pursue result ends with. */
interface ReceiptTarget {
  readonly title: string
  readonly path: string
  readonly workspaceId: string
  readonly sessionId: string
  readonly hardTokenEnvelope?: number
  readonly selection?: string
  readonly responsibilityId: string
  readonly requestId: string
  readonly afterSeq: number
  readonly changeKind?: string
  readonly allowedPaths?: string[]
  readonly verification?: string[]
  readonly tokenBudget?: number
  readonly baselinePathCount: number
}

interface Receipt {
  readonly activityId: string
  readonly coordinatorSessionId: string
  readonly coordinatorWorkspaceId: string
  readonly targets: ReceiptTarget[]
}

async function harness(options: {
  approval?: 'allowed-once' | 'rejected'
  policy?: 'ask' | 'never'
  delegated?: boolean
  userQuestionAnswer?: 'Allow once' | 'Reject'
  userQuestions?: boolean
  defaultHardTokenEnvelope?: number
  coordinatorReserveRatio?: number
} = {}) {
  // The dispatch path reads this Host process setting. Pin the untrusted default so an
  // ambient trusted deployment cannot bypass the one-shot approval these fakes observe.
  process.env.DSH_SUPERAGENT_AUTONOMY = 'untrusted'
  const root = await mkdtemp(join(tmpdir(), 'dsh-objective-dispatch-'))
  roots.push(root)
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(Storage)
  await ctx.plugin(StorageJson, { root: join(root, 'storage') })
  await ctx.plugin(StorageDomain, { backend: 'json' })
  await ctx.plugin(SessionStore)
  await ctx.plugin(MemorySessionDataService)

  const workspaces = new Map<string, FakeWorkspace>()
  const workspace = (id: string, title: string, path: string): FakeWorkspace => {
    const row: FakeWorkspace = { id, title, path, sessionIds: [] }
    workspaces.set(id, row)
    return row
  }
  const coordinatorWorkspace = workspace('00000000-0000-4000-8000-000000000001', 'Coordinator', join(root, 'coordinator'))
  const consumerWorkspace = workspace('00000000-0000-4000-8000-000000000002', 'Consumer project', join(root, 'consumer'))
  const apiWorkspace = workspace('00000000-0000-4000-8000-000000000003', 'API project', join(root, 'api'))
  const archivedSessionIds: SessionId[] = []
  ctx.provide('workspaceRegistry', {
    get: (id: string) => workspaces.get(id),
    list: () => [...workspaces.values()],
    archivedSessionIds,
  } as never)

  const sandboxMode = { value: 'read-only' }
  const agents = new Map<string, Agent>()
  ctx.provide('agents', { get: (id: SessionId) => agents.get(id) } as never)
  ctx.provide('sandboxPolicy', { resolve: () => ({ mode: sandboxMode.value }) } as never)
  ctx.provide('permissionPresets', {
    set: (session: { append: (type: string, data: unknown) => void }, name: string) => {
      session.append('permission/preset', { preset: name })
      session.append('sandbox/mode', { mode: name === 'read-only' ? 'read-only' : sandboxMode.value })
    },
  } as never)

  const states = new Map<string, FakeState>()
  const stateOf = (sessionId: SessionId): FakeState => {
    const existing = states.get(sessionId)
    if (existing !== undefined) return existing
    const created: FakeState = { cursor: -1, active: true, running: false, queue: [], pendingInput: [] }
    states.set(sessionId, created)
    return created
  }
  const prompts: PromptRecord[] = []
  const creations: string[] = []
  const cancellations: string[] = []
  const unreachable = new Set<string>()
  const sessionSummaries: SessionSummaryFixture[] = []
  ctx.provide('sessionController', {
    async list() {
      return { items: sessionSummaries }
    },
    async state(request: { sessionId: SessionId }) {
      return stateOf(request.sessionId)
    },
    async create(request: { workspaceId?: string }) {
      const workspace = request.workspaceId === undefined ? undefined : workspaces.get(request.workspaceId)
      if (workspace === undefined) throw new Error('The fake Session Controller needs one registered Workspace.')
      const session = await createTestSession(ctx, SessionId(randomUUID()), { meta: { cwd: workspace.path } })
      workspace.sessionIds.push(session.id)
      creations.push(workspace.id)
      return { sessionId: session.id }
    },
    async prompt(request: { requestId: string; sessionId: SessionId; content: readonly { type: string; text: string }[] }) {
      if (unreachable.has(request.sessionId)) throw new Error('target Session is unreachable')
      prompts.push({
        requestId: request.requestId,
        sessionId: request.sessionId,
        text: request.content.map(part => part.text).join('\n'),
      })
      return { accepted: true }
    },
    async cancel(request: { sessionId: SessionId }) {
      cancellations.push(request.sessionId)
      stateOf(request.sessionId).running = false
      return { accepted: true }
    },
    async wait(request: { sessionId: SessionId }) {
      return { reason: 'completed', state: stateOf(request.sessionId), output: { records: [], truncated: false } }
    },
  } as never)

  ctx.provide('sessionQuery', {
    async observeSession(sessionId: SessionId) {
      const session = ctx.sessions.get(sessionId)
      if (session === undefined) throw new Error('Session is unavailable')
      return {
        source: 'live',
        header: session.header,
        inheritedEventCount: 0,
        events: session.snapshotEvents(),
        cursor: session.seq,
        retain() { return this },
        [Symbol.dispose]() {},
      }
    },
  } as never)

  const approvalRequests: string[] = []
  const approvalReasons: string[] = []
  ctx.provide('approval', {
    async request(request: { toolName: string; reason?: string }) {
      approvalRequests.push(request.toolName)
      if (request.reason !== undefined) approvalReasons.push(request.reason)
      return options.approval ?? 'rejected'
    },
    effectivePolicy() {
      return options.policy ?? 'ask'
    },
    delegatesTo() {
      return options.delegated === true
    },
  } as never)

  let userQuestionAsks = 0
  if (options.userQuestions !== false) {
    ctx.provide('userQuestions', {
      async ask() {
        userQuestionAsks += 1
        return {
          answers: [{
            id: 'activity-objective-authorization',
            selected: [options.userQuestionAnswer ?? 'Reject'],
          }],
        }
      },
    } as never)
  }

  const storedEvents = new Map<string, SessionEvent[]>()
  let persistenceUnreadable = false
  const persistence = {
    async stat(id: SessionId) {
      const session = ctx.sessions.get(id)
      return session === undefined ? undefined : { header: session.header }
    },
    async open(id: SessionId) {
      if (persistenceUnreadable) throw new Error('Session storage is unavailable.')
      const session = ctx.sessions.get(id)
      if (session === undefined) throw new Error(`No stored Session has id ${String(id)}.`)
      return {
        id,
        header: session.header,
        async read(offset = 0, length = Number.MAX_SAFE_INTEGER) {
          return {
            eventState: 'detached' as const,
            events: (storedEvents.get(id) ?? []).filter(event => event.seq >= offset).slice(0, length),
          }
        },
        async close() {},
      }
    },
  }
  ctx.provide('sessionPersistence', persistence as never)

  const registeredTools = new Map<string, ToolDefinition>()
  const guards: ((execution: { name: string; agent?: Agent }) => string | undefined)[] = []
  ctx.provide('tools', {
    include(registry: { getAll(): readonly ToolDefinition[] }) {
      const definitions = registry.getAll()
      for (const definition of definitions) registeredTools.set(definition.name, definition)
      return () => { for (const definition of definitions) registeredTools.delete(definition.name) }
    },
    register(definition: ToolDefinition) {
      registeredTools.set(definition.name, definition)
      return () => { registeredTools.delete(definition.name) }
    },
    guard(guard: (execution: { name: string; agent?: Agent }) => string | undefined) {
      guards.push(guard)
      return () => { guards.splice(guards.indexOf(guard), 1) }
    },
  } as never)

  await ctx.plugin(HomeActivityService)
  await ctx.plugin(HomeActivityAssociationService)
  await ctx.plugin(HomeActivityResponsibilityService)

  const createAgent = async (cwd: string): Promise<Agent> => {
    const session = await createTestSession(ctx, SessionId(randomUUID()), { meta: { cwd } })
    let status: AgentStatus = 'idle'
    const agent: Agent = {
      id: session.id,
      options: {},
      session,
      model: unsupportedModel(),
      inbox: createInboxStub(),
      ctx: new Context(),
      get status() { return status },
      send: () => {},
      followup: () => {},
      steer: () => {},
      inject() {},
      cancel() { status = 'idle' },
      runMaintenance: task => task(new AbortController().signal),
      whenIdle: () => Promise.resolve(),
    }
    agents.set(session.id, agent)
    return agent
  }

  const coordinator = await createAgent(coordinatorWorkspace.path)
  coordinatorWorkspace.sessionIds.push(coordinator.session.id)
  const secondaryCoordinator = await createAgent(join(root, 'secondary'))
  const consumer = await createAgent(consumerWorkspace.path)
  consumerWorkspace.sessionIds.push(consumer.session.id)
  const api = await createAgent(apiWorkspace.path)
  apiWorkspace.sessionIds.push(api.session.id)

  const standingMandates = new StandingMandateStore(ctx)
  ctx.effect(() => registerActivityObjectiveTools(ctx, {
    ...(options.defaultHardTokenEnvelope === undefined ? {} : { defaultHardTokenEnvelope: options.defaultHardTokenEnvelope }),
    ...(options.coordinatorReserveRatio === undefined ? {} : { coordinatorReserveRatio: options.coordinatorReserveRatio }),
    standingMandates,
  }), 'objective-dispatch test registration')

  const activity = await ctx.homeActivities.create({
    name: 'Bounded objective',
    objective: 'Complete one bounded objective in each project.',
    boundaries: { inScope: ['Read the named project'], outOfScope: ['Do not change repository state'] },
  })

  return {
    ctx,
    activity,
    standingMandates,
    root,
    coordinator,
    secondaryCoordinator,
    consumer,
    api,
    coordinatorWorkspace,
    consumerWorkspace,
    apiWorkspace,
    registeredTools,
    approvalRequests,
    approvalReasons,
    get userQuestionAsks() { return userQuestionAsks },
    prompts,
    creations,
    cancellations,
    guards,
    sessionSummaries,
    sandboxMode,
    archivedSessionIds,
    stateOf,
    unreachable,
    storedEvents,
    setPersistenceUnreadable: (value: boolean) => { persistenceUnreadable = value },
  }
}

interface SessionSummaryFixture {
  sessionId: string
  updatedAt: number
  running: boolean
  blank: boolean
  projections?: { values: { title?: string } }
}

type Harness = Awaited<ReturnType<typeof harness>>

function target(workspace: FakeWorkspace, task: string, options: {
  expectedOutcome?: string
  inScope?: string[]
  outOfScope?: string[]
  prerequisites?: string[]
  conflictingWork?: string[]
  allowedPaths?: string[]
  protectedPaths?: string[]
  verification?: string[]
  tokenBudget?: number
  hardTokenEnvelope?: number
  freshSession?: boolean
  handoff?: string
  sessionId?: string
} = {}): TargetInput {
  return {
    path: workspace.path,
    task,
    expectedOutcome: options.expectedOutcome ?? `A bounded result for ${task}`,
    inScope: options.inScope ?? [`Read ${workspace.title}`],
    outOfScope: options.outOfScope ?? [],
    prerequisites: options.prerequisites ?? [],
    conflictingWork: options.conflictingWork ?? [],
    ...(options.allowedPaths === undefined ? {} : { allowedPaths: options.allowedPaths }),
    ...(options.protectedPaths === undefined ? {} : { protectedPaths: options.protectedPaths }),
    ...(options.verification === undefined ? {} : { verification: options.verification }),
    ...(options.tokenBudget === undefined ? {} : { tokenBudget: options.tokenBudget }),
    ...(options.hardTokenEnvelope === undefined ? {} : { hardTokenEnvelope: options.hardTokenEnvelope }),
    ...(options.freshSession === undefined ? {} : { freshSession: options.freshSession }),
    ...(options.handoff === undefined ? {} : { handoff: options.handoff }),
    ...(options.sessionId === undefined ? {} : { sessionId: options.sessionId }),
  }
}

function pursueArgs(test: Harness, objective: string, targets: readonly TargetInput[]) {
  return { activityName: test.activity.name, objective, targets }
}

/** Run one dispatch under the owner-selected trusted deployment mode, then restore the setting. */
async function withTrustedAutonomy<T>(run: () => Promise<T>): Promise<T> {
  const previous = process.env.DSH_SUPERAGENT_AUTONOMY
  process.env.DSH_SUPERAGENT_AUTONOMY = 'trusted'
  try {
    return await run()
  } finally {
    process.env.DSH_SUPERAGENT_AUTONOMY = previous
  }
}

/** Seed one responsibility targeting the consumer Session, with optional settlement and prompt evidence. */
async function seedTargetResponsibility(
  test: Harness,
  options: { settlement?: 'accepted' | 'uncertain'; prompt?: boolean } = {},
): Promise<{ readonly responsibilityId: string; readonly promptRequestId: string }> {
  const proposal = await test.ctx.homeActivityResponsibilities.createProposal({
    activityId: test.activity.id,
    requestId: activityResponsibilityRequestId(randomUUID()),
    coordinatingSessionId: test.coordinator.session.id,
    target: { workspaceId: WorkspaceId(test.consumerWorkspace.id), sessionId: test.consumer.session.id },
    task: 'A bounded delivered assignment',
    inScope: ['Read the named project'],
    outOfScope: [],
    expectedOutcome: 'A bounded report',
    prerequisites: [],
    conflictingWork: [],
  })
  await test.ctx.homeActivityResponsibilities.confirm({
    activityId: test.activity.id,
    responsibilityId: proposal.responsibilityId,
    requestId: activityResponsibilityRequestId(randomUUID()),
    proposalFactId: proposal.id,
    proposal: proposal.proposal,
    principal: { kind: 'owner' },
  })
  const promptRequestId = randomUUID()
  const dispatch = {
    activityId: test.activity.id,
    responsibilityId: proposal.responsibilityId,
    promptRequestId: activityResponsibilityRequestId(promptRequestId),
  }
  await test.ctx.homeActivityResponsibilities.beginDispatch(dispatch)
  if (options.settlement !== undefined) {
    await test.ctx.homeActivityResponsibilities.settleDispatch({ ...dispatch, outcome: options.settlement })
  }
  if (options.prompt === true) {
    test.consumer.session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'The assignment was delivered.' }],
      source: { kind: 'user', rpcId: promptRequestId },
    }), { surfaceOp: 'append' })
  }
  return { responsibilityId: proposal.responsibilityId, promptRequestId }
}

async function invoke(test: Harness, name: string, args: unknown, agent: Agent = test.coordinator): Promise<string> {
  const definition = test.registeredTools.get(name)
  if (definition === undefined) throw new Error(`${name} was not registered`)
  const callId = ToolCallId(`${name}-${randomUUID()}`)
  const execution: ToolRunContext = {
    token: Symbol() as ToolExecutionToken,
    callId,
    rootCallId: callId,
    name,
    arguments: args,
    agent,
    signal: new AbortController().signal,
    deferContext() {},
    concludeTurn() {},
  }
  const result = await definition.execute(args, execution)
  if (typeof result !== 'string') throw new Error(`${name} did not return text`)
  return result
}

function receiptOf(result: string): Receipt {
  const lastLine = result.split('\n').at(-1) ?? ''
  expect(lastLine.startsWith(RECEIPT_PREFIX)).toBe(true)
  return JSON.parse(lastLine.slice(RECEIPT_PREFIX.length)) as Receipt
}

function historyKinds(test: Harness): string[] {
  return test.ctx.homeActivityResponsibilities.list(test.activity.id)
    .flatMap(history => history.facts.map(fact => fact.kind))
}

function reportedFacts(test: Harness): number {
  return test.ctx.homeActivityResponsibilities.list(test.activity.id)
    .flatMap(history => history.facts)
    .filter(fact => fact.kind === 'reported').length
}

function event(type: string, seq: number, data: object): SessionEvent {
  return { type, seq, data, time: 0 } as SessionEvent
}

it('dispatches through an active standing mandate without one-shot approval and reserves its cumulative allocation', async () => {
  const test = await harness()
  const mandate = await test.standingMandates.create({
    activityId: String(test.activity.id),
    label: 'Bounded objective mandate',
    supervisorSessionId: String(test.coordinator.session.id),
    workspaceIds: [test.consumerWorkspace.id],
    targetSessionIds: [String(test.consumer.session.id)],
    allowedChangeKinds: ['read-only'],
    allocationTokens: 50_000,
    expiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
  })
  const result = await invoke(test, PURSUE, {
    ...pursueArgs(test, 'Survey the consumer module', [
      target(test.consumerWorkspace, 'Survey the consumer module', {
        sessionId: String(test.consumer.session.id),
        hardTokenEnvelope: 20_000,
      }),
    ]),
    mandateId: mandate.id,
  })

  expect(result).toContain('Objective authorization (standing-mandate)')
  expect(result).toContain(`Standing mandate: ${mandate.id}`)
  expect(result).not.toContain('Coordination was not authorized')
  expect(test.approvalRequests).toEqual([])
  expect(test.prompts).toHaveLength(1)
  expect(test.prompts[0]?.text).toContain(`Standing mandate: ${mandate.id}`)
  const summary = await test.standingMandates.get(mandate.id)
  expect(summary?.reservedTokens).toBe(20_000)
  expect(summary?.availableTokens).toBe(30_000)
  expect(summary?.reservations[0]?.responsibilityId).toBeDefined()
  const call = test.coordinator.session.append('tool/call', {
    turn: 1, step: 1, callId: ToolCallId(`mandate-${randomUUID()}`), name: PURSUE, arguments: '{}',
  })
  test.coordinator.session.append('tool/result', {
    turn: 1, step: 1, message: createToolResultMessage({ callId: call.data.callId, content: [{ type: 'text', text: result }], isError: false }),
  }, { surfaceOp: 'append', sourceEventSeqs: [call.seq] })
  const sent = receiptOf(result).targets[0]
  if (sent === undefined) throw new Error('No target admitted')
  await invoke(test, COLLECT, { sessionIds: [sent.sessionId] })
  const settled = await test.standingMandates.get(mandate.id)
  expect(settled?.reservedTokens).toBe(0)
  expect(settled?.availableTokens).toBe(50_000)
})

it('requires an explicit target Session under a standing mandate and refuses automatic substitution', async () => {
  const test = await harness()
  const mandate = await test.standingMandates.create({
    activityId: String(test.activity.id),
    label: 'Explicit-session mandate',
    supervisorSessionId: String(test.coordinator.session.id),
    workspaceIds: [test.consumerWorkspace.id],
    targetSessionIds: [String(test.consumer.session.id)],
    allowedChangeKinds: ['read-only'],
    allocationTokens: 50_000,
    expiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
  })
  await expect(invoke(test, PURSUE, {
    ...pursueArgs(test, 'Survey the consumer module', [
      target(test.consumerWorkspace, 'Survey the consumer module', { hardTokenEnvelope: 20_000 }),
    ]),
    mandateId: mandate.id,
  })).rejects.toThrow(/must explicitly select its Session/)
  expect(test.approvalRequests).toEqual([])
  expect(test.prompts).toEqual([])
  expect((await test.standingMandates.get(mandate.id))?.reservedTokens).toBe(0)
})

it('refuses to overwrite a target envelope still open under a standing mandate', async () => {
  const test = await harness()
  const mandate = await test.standingMandates.create({
    activityId: String(test.activity.id),
    label: 'Open-target mandate',
    supervisorSessionId: String(test.coordinator.session.id),
    workspaceIds: [test.consumerWorkspace.id],
    targetSessionIds: [String(test.consumer.session.id)],
    allowedChangeKinds: ['read-only'],
    allocationTokens: 80_000,
    expiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
  })
  const args = {
    ...pursueArgs(test, 'Survey the consumer module', [
      target(test.consumerWorkspace, 'Survey the consumer module', {
        sessionId: String(test.consumer.session.id),
        hardTokenEnvelope: 20_000,
      }),
    ]),
    mandateId: mandate.id,
  }
  const first = await invoke(test, PURSUE, args)
  expect(first).toContain('Objective authorization (standing-mandate)')
  const second = await invoke(test, PURSUE, {
    ...args,
    objective: 'Survey the consumer module again',
  })
  expect(second).toContain('already has an open or durable expenditure envelope')
  expect(test.prompts).toHaveLength(1)
  expect((await test.standingMandates.get(mandate.id))?.reservedTokens).toBe(20_000)
})

it('refuses an inactive standing mandate before any approval or target prompt', async () => {
  const test = await harness()
  const mandate = await test.standingMandates.create({
    activityId: String(test.activity.id),
    label: 'Revoked objective mandate',
    supervisorSessionId: String(test.coordinator.session.id),
    workspaceIds: [test.consumerWorkspace.id],
    targetSessionIds: [String(test.consumer.session.id)],
    allowedChangeKinds: ['read-only'],
    allocationTokens: 50_000,
    expiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
  })
  await test.standingMandates.revoke(mandate.id)
  await expect(invoke(test, PURSUE, {
    ...pursueArgs(test, 'Survey the consumer module', [
      target(test.consumerWorkspace, 'Survey the consumer module', {
        sessionId: String(test.consumer.session.id),
        hardTokenEnvelope: 20_000,
      }),
    ]),
    mandateId: mandate.id,
  })).rejects.toThrow(/revoked, expired, or has unknown/)
  expect(test.approvalRequests).toEqual([])
  expect(test.prompts).toEqual([])
})

it('refuses the whole objective when the one-shot approval is not allowed-once', async () => {
  const test = await harness()
  const result = await invoke(test, PURSUE, pursueArgs(test, 'Survey the consumer module', [
    target(test.consumerWorkspace, 'Survey the consumer module'),
  ]))

  expect(result).toContain('Coordination was not authorized')
  expect(result).toContain('Supported alternatives:')
  expect(result).not.toContain(RECEIPT_PREFIX)
  expect(test.approvalRequests).toEqual([PURSUE])
  expect(test.ctx.homeActivityAssociations.get(test.activity.id).workspaceIds).toEqual([])
  expect(test.ctx.homeActivityAssociations.get(test.activity.id).sessionIds).toEqual([])
  expect(test.ctx.homeActivityResponsibilities.list(test.activity.id)).toEqual([])
  expect(test.prompts).toEqual([])
})

it('asks the owner when the approval policy cannot prompt and refuses on decline', async () => {
  const test = await harness({ policy: 'never' })
  const result = await invoke(test, PURSUE, pursueArgs(test, 'Survey the consumer module', [
    target(test.consumerWorkspace, 'Survey the consumer module'),
  ]))

  expect(result).toContain('Coordination was not authorized')
  expect(result).toContain('The owner declined this objective in the confirmation question')
  expect(test.userQuestionAsks).toBe(1)
  expect(test.prompts).toEqual([])
  expect(test.ctx.homeActivityResponsibilities.list(test.activity.id)).toEqual([])
})

it('refuses with the policy cause when neither approval nor a question provider exists', async () => {
  const test = await harness({ policy: 'never', userQuestions: false })
  const result = await invoke(test, PURSUE, pursueArgs(test, 'Survey the consumer module', [
    target(test.consumerWorkspace, 'Survey the consumer module'),
  ]))

  expect(result).toContain('Coordination was not authorized')
  expect(result).toContain('approval policy rejects every approval prompt automatically')
  expect(result).toContain('not coordination authority')
  expect(test.userQuestionAsks).toBe(0)
  expect(test.prompts).toEqual([])
})

it('asks the owner directly when the approval policy cannot prompt', async () => {
  const test = await harness({ policy: 'never', userQuestionAnswer: 'Allow once' })
  const result = await invoke(test, PURSUE, pursueArgs(test, 'Survey the consumer module', [
    target(test.consumerWorkspace, 'Survey the consumer module'),
  ]))

  expect(result).toContain('Objective authorization (owner-question)')
  expect(test.userQuestionAsks).toBe(1)
  expect(test.prompts).toHaveLength(1)
  expect(test.ctx.homeActivityResponsibilities.list(test.activity.id)).toHaveLength(1)
})

it('records a configured delegated grant instead of calling it owner approval', async () => {
  const test = await harness({ approval: 'allowed-once', delegated: true })
  const result = await invoke(test, PURSUE, pursueArgs(test, 'Survey the consumer module', [
    target(test.consumerWorkspace, 'Survey the consumer module'),
  ]))
  expect(result).toContain('Objective authorization (delegated-autonomy)')
})

it('dispatches two exact responsibilities under trusted autonomy and links both targets', async () => {
  const test = await harness()
  const inputs = [
    target(test.consumerWorkspace, 'Audit the consumer loader', {
      expectedOutcome: 'A bounded consumer loader audit',
      inScope: ['Read consumer/src', 'Read consumer/tests'],
      outOfScope: ['Do not edit consumer/src'],
      prerequisites: ['The consumer test run is green'],
      conflictingWork: ['An in-flight API rename'],
    }),
    target(test.apiWorkspace, 'Document the API surface', {
      expectedOutcome: 'A bounded API surface document',
      inScope: ['Read api/src'],
      outOfScope: ['Do not publish the document'],
    }),
  ]
  const result = await withTrustedAutonomy(() => invoke(test, PURSUE, pursueArgs(test, 'Review both projects', inputs)))

  expect(test.approvalRequests).toEqual([])
  expect(result).toContain('Objective authorization (trusted-autonomy)')
  expect(test.prompts).toHaveLength(2)
  expect(new Set(test.prompts.map(prompt => prompt.requestId)).size).toBe(2)

  const links = test.ctx.homeActivityAssociations.get(test.activity.id)
  expect(links.workspaceIds).toHaveLength(3)
  expect(links.workspaceIds.map(String)).toEqual(expect.arrayContaining([
    test.coordinatorWorkspace.id,
    test.consumerWorkspace.id,
    test.apiWorkspace.id,
  ]))
  expect(links.sessionIds).toHaveLength(3)
  expect(links.sessionIds.map(String)).toEqual(expect.arrayContaining([
    String(test.coordinator.session.id),
    String(test.consumer.session.id),
    String(test.api.session.id),
  ]))

  const histories = test.ctx.homeActivityResponsibilities.list(test.activity.id)
  expect(histories).toHaveLength(2)
  for (const input of inputs) {
    const history = histories.find(item => item.proposal.proposal.task === input.task)
    expect(history).toBeDefined()
    if (history === undefined) throw new Error(`No responsibility was recorded for ${input.task}`)
    expect(history.facts.map(fact => fact.kind)).toEqual([
      'proposed',
      'confirmed',
      'dispatch-attempted',
      'dispatch-settled',
    ])
    expect(history.proposal.proposal).toMatchObject({
      task: input.task,
      expectedOutcome: input.expectedOutcome,
      inScope: input.inScope,
      outOfScope: input.outOfScope,
      prerequisites: input.prerequisites,
      conflictingWork: input.conflictingWork,
    })
    expect(history.facts.find(fact => fact.kind === 'dispatch-settled')).toMatchObject({ outcome: 'accepted' })
    const dispatched = String(history.proposal.proposal.target.sessionId)
    expect(test.prompts.find(prompt => prompt.sessionId === dispatched)?.text).toContain(input.task)
  }

  const receipt = receiptOf(result)
  expect(receipt.targets).toHaveLength(2)
  expect(receipt.targets.map(entry => entry.baselinePathCount)).toEqual([0, 0])
  expect(receipt.targets.map(entry => entry.responsibilityId).sort())
    .toEqual(histories.map(history => String(history.id)).sort())
  expect(new Set(receipt.targets.map(entry => entry.requestId)))
    .toEqual(new Set(test.prompts.map(prompt => prompt.requestId)))
})

it('refuses new coordination from an actively delegated target until its report is recorded', async () => {
  const test = await harness()
  const firstArgs = pursueArgs(test, 'Survey the consumer module', [
    target(test.consumerWorkspace, 'Survey the consumer module'),
  ])
  const firstResult = await withTrustedAutonomy(() => invoke(test, PURSUE, firstArgs))
  const first = receiptOf(firstResult)
  const sent = first.targets[0]
  if (sent === undefined) throw new Error('The dispatch did not confirm a target')
  // The target's own Session history contains the exact assignment prompt.
  test.consumer.session.append('user/message', createUserMessage({
    content: [{ type: 'text', text: 'The assignment was delivered.' }],
    source: { kind: 'user', rpcId: sent.requestId },
  }), { surfaceOp: 'append' })
  const call = test.coordinator.session.append('tool/call', {
    turn: 1, step: 1, callId: ToolCallId(`pursue-${randomUUID()}`), name: PURSUE, arguments: JSON.stringify(firstArgs),
  })
  test.coordinator.session.append('tool/result', {
    turn: 1, step: 1, message: createToolResultMessage({ callId: call.data.callId, content: [{ type: 'text', text: firstResult }], isError: false }),
  }, { surfaceOp: 'append', sourceEventSeqs: [call.seq] })

  // The consumer Session is now an admitted target with no recorded report.
  const escalation = {
    activityName: 'Target escalation',
    objective: 'Start another objective from the delegated target.',
    targets: [target(test.apiWorkspace, 'Survey the api module')],
  }
  const refusal = await withTrustedAutonomy(() => invoke(test, PURSUE, escalation, test.consumer))
    .catch((caught: unknown) => caught)
  expect(refusal).toBeInstanceOf(Error)
  expect((refusal as Error).message).toContain('actively delegated target')
  expect((refusal as Error).message).toContain(String(test.activity.id))
  expect((refusal as Error).message).toContain(sent.responsibilityId)
  expect(test.prompts).toHaveLength(1)
  expect(test.ctx.homeActivities.list().map(activity => activity.name)).not.toContain('Target escalation')

  // A recorded attributed report ends the active delegation; later coordination is eligible again.
  test.stateOf(test.consumer.session.id).cursor = 3
  test.storedEvents.set(sent.sessionId, [
    event('turn/start', 0, { turn: 1 }),
    event('user/message', 1, { source: { kind: 'user', rpcId: sent.requestId } }),
    event('assistant/message', 2, {
      turn: 1,
      message: { source: { kind: 'model' }, content: [{ type: 'text', text: 'Consumer survey complete.' }] },
    }),
    event('turn/end', 3, { turn: 1, reason: { kind: 'completed' } }),
  ])
  await invoke(test, COLLECT, { sessionIds: [sent.sessionId] })

  const later = await withTrustedAutonomy(() => invoke(test, PURSUE, {
    activityName: 'Later owner objective',
    objective: 'Coordinate later work after the recorded report.',
    targets: [target(test.apiWorkspace, 'Survey the api module later')],
  }, test.consumer))
  expect(later).toContain('Objective authorization')
  expect(test.prompts).toHaveLength(2)
})

it('does not lock a target Session out of coordination after an unresolved dispatch', async () => {
  const test = await harness()
  test.unreachable.add(test.consumer.session.id)
  const unresolved = await withTrustedAutonomy(() => invoke(test, PURSUE, pursueArgs(test, 'Survey the consumer module', [
    target(test.consumerWorkspace, 'Survey the consumer module'),
  ])))
  expect(unresolved).toContain('uncertain')
  expect(test.prompts).toEqual([])
  const history = test.ctx.homeActivityResponsibilities.list(test.activity.id)[0]
  expect(history?.facts.find(fact => fact.kind === 'dispatch-settled')).toMatchObject({ outcome: 'uncertain' })

  // No prompt was admitted, so no delegation was established. The unresolved attempt remains visible
  // and non-repeatable, but it is not authority over this Session.
  test.unreachable.clear()
  const later = await withTrustedAutonomy(() => invoke(test, PURSUE, {
    activityName: 'Unresolved target may coordinate',
    objective: 'Coordinate after an unresolved dispatch.',
    targets: [target(test.apiWorkspace, 'Survey the api module')],
  }, test.consumer))
  expect(later).toContain('Objective authorization')
  expect(test.prompts).toHaveLength(1)
})

it('refuses coordination when the exact prompt arrived even without a durable settlement', async () => {
  const test = await harness()
  const seeded = await seedTargetResponsibility(test, { prompt: true })
  const refusal = await withTrustedAutonomy(() => invoke(test, PURSUE, {
    activityName: 'Delivered target escalation',
    objective: 'Attempt coordination while the exact prompt is present.',
    targets: [target(test.apiWorkspace, 'Survey the api module')],
  }, test.consumer)).catch((caught: unknown) => caught)
  expect(refusal).toBeInstanceOf(Error)
  expect((refusal as Error).message).toContain('exact assignment prompt is present')
  expect((refusal as Error).message).toContain(seeded.responsibilityId)
  expect(test.prompts).toHaveLength(0)
  expect(test.ctx.homeActivities.list()).toHaveLength(1)
})

it('allows coordination when an accepted settlement has no delivered prompt', async () => {
  const test = await harness()
  const seeded = await seedTargetResponsibility(test, { settlement: 'accepted' })
  const result = await withTrustedAutonomy(() => invoke(test, PURSUE, {
    activityName: 'Acknowledged-only recovery',
    objective: 'Coordinate after an acknowledged but unexecuted admission.',
    targets: [target(test.apiWorkspace, 'Survey the api module')],
  }, test.consumer))
  expect(result).toContain('Objective authorization')
  expect(test.prompts).toHaveLength(1)
  expect(test.ctx.homeActivities.list().map(activity => activity.name)).toContain('Acknowledged-only recovery')
  expect(test.ctx.homeActivityResponsibilities.list(test.activity.id)
    .find(history => history.id === seeded.responsibilityId)?.facts.find(fact => fact.kind === 'dispatch-settled'))
    .toMatchObject({ outcome: 'accepted' })
})

it('refuses coordination when the exact assignment is queued but not yet in the event history', async () => {
  const test = await harness()
  const seeded = await seedTargetResponsibility(test)
  test.stateOf(test.consumer.session.id).queue.push({
    id: 'queued-assignment',
    placement: 'queued',
    rpcId: seeded.promptRequestId,
    content: [],
  })
  const refusal = await withTrustedAutonomy(() => invoke(test, PURSUE, {
    activityName: 'Queued target escalation',
    objective: 'Attempt coordination before the queued assignment enters the event history.',
    targets: [target(test.apiWorkspace, 'Survey the api module')],
  }, test.consumer)).catch((caught: unknown) => caught)
  expect(refusal).toBeInstanceOf(Error)
  expect((refusal as Error).message).toContain('pending assignment')
  expect((refusal as Error).message).toContain(seeded.responsibilityId)
  expect(test.prompts).toHaveLength(0)
  expect(test.ctx.homeActivities.list()).toHaveLength(1)
})

it('refuses coordination when the Session history cannot establish the delegation state', async () => {
  const test = await harness()
  await seedTargetResponsibility(test, { settlement: 'accepted' })
  const spy = vi.spyOn(test.consumer.session, 'snapshotEvents').mockImplementation(() => {
    throw new Error('Session history unavailable')
  })
  try {
    const refusal = await withTrustedAutonomy(() => invoke(test, PURSUE, {
      activityName: 'Unresolved delegation state',
      objective: 'Attempt coordination without a readable Session history.',
      targets: [target(test.apiWorkspace, 'Survey the api module')],
    }, test.consumer)).catch((caught: unknown) => caught)
    expect(refusal).toBeInstanceOf(Error)
    expect((refusal as Error).message).toContain('could not be established')
    expect(test.prompts).toHaveLength(0)
  } finally {
    spy.mockRestore()
  }
})

it('creates the missing Activity and one root Session per empty target Workspace under one approval', async () => {
  const test = await harness({ approval: 'allowed-once' })
  test.consumerWorkspace.sessionIds.length = 0
  test.apiWorkspace.sessionIds.length = 0
  const activityName = 'Cold-start development survey'
  const inputs = [
    target(test.consumerWorkspace, 'Survey the consumer project'),
    target(test.apiWorkspace, 'Survey the API project'),
  ]

  const result = await invoke(test, PURSUE, {
    activityName,
    objective: 'Investigate both projects and recommend what to develop next.',
    targets: inputs,
  })

  expect(result).toContain(`Objective authorization (owner-approval): ${activityName}`)
  expect(test.approvalRequests).toEqual([PURSUE])
  expect(test.approvalReasons[0]).toContain(`will create "${activityName}"`)
  expect(test.approvalReasons[0]).toContain('create one new root Session in Workspace Consumer project')
  expect(test.approvalReasons[0]).toContain('create one new root Session in Workspace API project')
  expect(test.creations).toHaveLength(2)
  expect(test.prompts).toHaveLength(2)

  const activity = test.ctx.homeActivities.list().find(item => item.name === activityName)
  if (activity === undefined) throw new Error('The approved objective did not create its Activity.')
  const links = test.ctx.homeActivityAssociations.get(activity.id)
  expect(links.workspaceIds).toHaveLength(3)
  expect(links.sessionIds).toHaveLength(3)
  expect(test.ctx.homeActivityResponsibilities.list(activity.id)).toHaveLength(2)

  const receipt = receiptOf(result)
  expect(receipt.activityId).toBe(String(activity.id))
  expect(receipt.targets).toHaveLength(2)
  for (const dispatched of receipt.targets) {
    expect(test.prompts.some(prompt => String(prompt.sessionId) === dispatched.sessionId)).toBe(true)
    expect(links.sessionIds.map(String)).toContain(dispatched.sessionId)
  }
})

it('records and dispatches only the first target when the second target Session is busy', async () => {
  const test = await harness({ approval: 'allowed-once' })
  const first = target(test.consumerWorkspace, 'Survey the consumer module')
  const second = target(test.apiWorkspace, 'Survey the API module')
  test.stateOf(test.api.session.id).running = true

  const result = await invoke(test, PURSUE, pursueArgs(test, 'Survey both projects', [first, second]))

  expect(result).toContain('API project is busy')
  expect(result).toContain('no responsibility was recorded for it')
  expect(test.prompts).toHaveLength(1)
  expect(String(test.prompts[0]?.sessionId)).toBe(String(test.consumer.session.id))
  const histories = test.ctx.homeActivityResponsibilities.list(test.activity.id)
  expect(histories).toHaveLength(1)
  expect(histories[0]?.proposal.proposal.task).toBe(first.task)
  expect(histories.some(history => history.proposal.proposal.task === second.task)).toBe(false)
  const confirmed = result.split('Prompt admission confirmed for:\n')[1]?.split('\n') ?? []
  const confirmedTargets = confirmed.filter(line => line.startsWith('- '))
  expect(confirmedTargets).toHaveLength(1)
  expect(confirmedTargets[0]).toContain('Consumer project')
  // The interruption precedes the receipt so a partial dispatch stays collectable.
  expect(result.split('\n').at(-1)).toMatch(/^Accepted objective prompt receipt: /u)
  expect(result.indexOf('API project is busy')).toBeLessThan(result.indexOf('Accepted objective prompt receipt: '))
})

it('settles an uncertain delivery and tells the coordinator not to repeat it', async () => {
  const test = await harness({ approval: 'allowed-once' })
  test.unreachable.add(test.consumer.session.id)

  const result = await invoke(test, PURSUE, pursueArgs(test, 'Survey the consumer module', [
    target(test.consumerWorkspace, 'Survey the consumer module'),
  ]))

  expect(result).toContain('uncertain')
  expect(result).toContain('do not repeat')
  expect(test.prompts).toEqual([])
  const history = test.ctx.homeActivityResponsibilities.list(test.activity.id)[0]
  expect(history?.facts.map(fact => fact.kind)).toEqual([
    'proposed',
    'confirmed',
    'dispatch-attempted',
    'dispatch-settled',
  ])
  expect(history?.facts.find(fact => fact.kind === 'dispatch-settled')).toMatchObject({ outcome: 'uncertain' })
})

it('refuses duplicate paths and reuses the newest idle root Session when several exist', async () => {
  const test = await harness({ approval: 'allowed-once' })
  const duplicate = target(test.consumerWorkspace, 'Survey the consumer module')

  await expect(invoke(test, PURSUE, pursueArgs(test, 'Survey both projects', [duplicate, { ...duplicate }])))
    .rejects.toThrow('was named twice')
  expect(test.approvalRequests).toEqual([])
  expect(test.prompts).toEqual([])
  expect(test.ctx.homeActivities.list()).toHaveLength(1)

  const extra = await createTestSession(test.ctx, SessionId(randomUUID()), { meta: { cwd: test.apiWorkspace.path } })
  test.apiWorkspace.sessionIds.push(extra.id)

  const result = await invoke(test, PURSUE, pursueArgs(test, 'Survey the API module', [
    target(test.apiWorkspace, 'Survey the API module'),
  ]))
  expect(test.approvalReasons[0]).toContain('blank Session selected from 2')
  expect(test.prompts).toHaveLength(1)
  expect(test.prompts[0]?.sessionId).toBe(extra.id)
  expect(receiptOf(result).targets[0]?.sessionId).toBe(String(extra.id))
  expect(test.ctx.homeActivityResponsibilities.list(test.activity.id)).toHaveLength(1)
})

async function initRepository(path: string): Promise<void> {
  await mkdir(path, { recursive: true })
  execFileSync('git', ['init', '-q', path])
  execFileSync('git', ['-C', path, '-c', 'user.name=DSH Test', '-c', 'user.email=dsh-test@example.invalid', 'commit', '--allow-empty', '-qm', 'baseline'])
}

it('dispatches an explicitly authorized implementation with paths and verification', async () => {
  const test = await harness({ approval: 'allowed-once' })
  await initRepository(test.consumerWorkspace.path)
  await initRepository(test.apiWorkspace.path)
  // Pre-existing owner work is counted in the baseline rather than treated as the target's change.
  await writeFile(join(test.consumerWorkspace.path, 'owner-wip.md'), 'owner work')
  const inputs = [
    target(test.consumerWorkspace, 'Repair the consumer contributor guide', {
      allowedPaths: ['CONTRIBUTING.md', 'tests/test_repo_contract.py'],
      protectedPaths: ['docs/adr/**'],
      verification: ['python -m pytest tests/test_repo_contract.py -q'],
    }),
    target(test.apiWorkspace, 'Correct the API agent guide', {
      allowedPaths: ['docs/AGENTS.md'],
      verification: ['python -m pytest tests/test_docs_identity.py -q'],
    }),
  ]

  const result = await invoke(test, PURSUE, {
    activityName: test.activity.name,
    objective: 'Repair the repository identity documentation and add focused regression checks.',
    changeKind: 'implementation',
    targets: inputs,
  })

  expect(test.approvalReasons[0]).toContain('Change authority: implementation')
  expect(test.approvalReasons[0]).toContain('Authorized paths: CONTRIBUTING.md | tests/test_repo_contract.py')
  expect(test.approvalReasons[0]).toContain('Verification: python -m pytest tests/test_repo_contract.py -q')
  const receipt = receiptOf(result)
  expect(test.prompts).toHaveLength(2)
  for (const [index, prompt] of test.prompts.entries()) {
    const dispatched = receipt.targets[index]
    expect(prompt.text).toContain('Change authority: implementation')
    expect(prompt.text).toContain('You may modify repository files only within those paths')
    expect(prompt.text).not.toContain('strictly read-only')
    expect(prompt.text).toContain(`Activity ID: ${String(test.activity.id)}`)
    expect(prompt.text).toContain(`Responsibility ID: ${String(dispatched?.responsibilityId)}`)
    expect(prompt.text).toContain('report_activity_responsibility_status')
  }
  expect(receipt.targets).toHaveLength(2)
  expect(receipt.targets.every(target => target.changeKind === 'implementation')).toBe(true)
  expect(receipt.targets[0]?.allowedPaths).toEqual(['CONTRIBUTING.md', 'tests/test_repo_contract.py'])
  expect(receipt.targets.map(entry => entry.baselinePathCount)).toEqual([1, 0])
  expect(receipt.targets[0]).not.toHaveProperty('baselineDirtyPaths')
  expect(receipt.targets[0]).not.toHaveProperty('baselineHashes')
  const history = test.ctx.homeActivityResponsibilities.list(test.activity.id)
    .find(item => item.proposal.proposal.task === 'Repair the consumer contributor guide')
  expect(history?.proposal.proposal.inScope).toContain('Authority: implementation; only the listed paths may change')
  expect(history?.proposal.proposal.inScope).toContain('Authorized implementation path: CONTRIBUTING.md')
  expect(history?.proposal.proposal.inScope).toContain('Protected path (must not change): docs/adr/**')
  expect(history?.proposal.proposal.inScope).toContain('Enforcement boundary: instruction within the target Session; path-level filesystem enforcement is not added')
  expect(history?.proposal.proposal.outOfScope).toContain('No commit, push, merge, deploy, publish, or permission change')
}, 30_000)

it('refuses implementation without an explicit allowed path before approval', async () => {
  const test = await harness()
  await expect(invoke(test, PURSUE, {
    activityName: test.activity.name,
    objective: 'Change the repository without naming a path.',
    changeKind: 'implementation',
    targets: [target(test.consumerWorkspace, 'Unscoped implementation')],
  })).rejects.toThrow('must name at least one repository-relative path')
  expect(test.approvalRequests).toEqual([])
  expect(test.prompts).toEqual([])
})

it('collects one attributed report, records it once, and rejects ids outside the receipt', async () => {
  const test = await harness({ approval: 'allowed-once' })
  const input = target(test.consumerWorkspace, 'Survey the consumer module', {
    expectedOutcome: 'A bounded consumer survey',
    inScope: ['Read consumer/src'],
    outOfScope: ['Do not edit consumer/src'],
    prerequisites: ['No pending consumer change'],
  })
  const args = pursueArgs(test, 'Survey the consumer module', [input])
  const result = await invoke(test, PURSUE, args)
  const receipt = receiptOf(result)
  const sent = receipt.targets[0]
  if (sent === undefined) throw new Error('The dispatch did not confirm a target')

  const call = test.coordinator.session.append('tool/call', {
    turn: 1,
    step: 1,
    callId: ToolCallId(`pursue-${randomUUID()}`),
    name: PURSUE,
    arguments: JSON.stringify(args),
  })
  test.coordinator.session.append('tool/result', {
    turn: 1,
    step: 1,
    message: createToolResultMessage({
      callId: call.data.callId,
      content: [{ type: 'text', text: result }],
      isError: false,
    }),
  }, { surfaceOp: 'append', sourceEventSeqs: [call.seq] })

  const assistantText = 'Consumer survey complete: the module exports one loader and no side effects.'
  test.stateOf(test.consumer.session.id).cursor = 3
  test.storedEvents.set(sent.sessionId, [
    event('turn/start', 0, { turn: 1 }),
    event('user/message', 1, { source: { kind: 'user', rpcId: sent.requestId } }),
    event('assistant/message', 2, {
      turn: 1,
      message: { source: { kind: 'model' }, content: [{ type: 'text', text: assistantText }] },
    }),
    event('turn/end', 3, { turn: 1, reason: { kind: 'completed' } }),
  ])

  const collected = await invoke(test, COLLECT, { sessionIds: [sent.sessionId] })
  expect(collected).toContain(assistantText)
  expect(collected).toContain('not independent verification')
  expect(historyKinds(test)).toContain('observed')
  expect(reportedFacts(test)).toBe(1)

  const collectedAgain = await invoke(test, COLLECT, { sessionIds: [sent.sessionId] })
  expect(collectedAgain).toContain(assistantText)
  expect(reportedFacts(test)).toBe(1)

  const verified = await invoke(test, VERIFY, {
    sessionId: sent.sessionId,
    result: 'passed',
    source: 'git diff + focused test',
    summary: 'Only the declared files changed; focused test passed.',
    reference: 'tests/test_repo_contract.py',
  })
  expect(verified).toContain('Verification recorded')
  expect(verified).toContain('does not record owner acceptance')
  expect(historyKinds(test)).toContain('verification-recorded')

  const violation = await invoke(test, VERIFY, {
    sessionId: sent.sessionId,
    responsibilityId: sent.responsibilityId,
    result: 'passed',
    source: 'git diff',
    summary: 'A path outside the authorized read-only scope.',
    changedPaths: ['src/outside.ts'],
  })
  expect(violation).toContain('failed')
  expect(violation).toContain('Scope violation')

  await expect(invoke(test, COLLECT, { sessionIds: [String(test.secondaryCoordinator.session.id)] }))
    .rejects.toThrow('No receipt among the most recent 8')
  await expect(invoke(test, COLLECT, { sessionIds: [sent.sessionId] }, test.secondaryCoordinator))
    .rejects.toThrow('no objective receipt')
})

it('reports an unfinished or non-completed target turn when no report is attributable', async () => {
  const test = await harness({ approval: 'allowed-once' })
  const args = pursueArgs(test, 'Survey interrupted', [target(test.consumerWorkspace, 'Survey the consumer module')])
  const result = await invoke(test, PURSUE, args)
  const sent = receiptOf(result).targets[0]
  if (sent === undefined) throw new Error('No target admitted')
  const call = test.coordinator.session.append('tool/call', {
    turn: 1, step: 1, callId: ToolCallId(`pursue-${randomUUID()}`), name: PURSUE, arguments: JSON.stringify(args),
  })
  test.coordinator.session.append('tool/result', {
    turn: 1, step: 1, message: createToolResultMessage({ callId: call.data.callId, content: [{ type: 'text', text: result }], isError: false }),
  }, { surfaceOp: 'append', sourceEventSeqs: [call.seq] })

  test.storedEvents.set(sent.sessionId, [
    event('turn/start', 0, { turn: 1 }),
    event('user/message', 1, { source: { kind: 'user', rpcId: sent.requestId } }),
    event('tool/call', 2, { turn: 1, step: 1, callId: ToolCallId(`read-${randomUUID()}`), name: 'read', arguments: '{}' }),
  ])
  const collected = await invoke(test, COLLECT, { sessionIds: [sent.sessionId] })
  expect(collected).toContain('No attributable completed result')
  expect(collected).toContain('has no turn/end event')

  test.storedEvents.set(sent.sessionId, [
    event('turn/start', 0, { turn: 1 }),
    event('user/message', 1, { source: { kind: 'user', rpcId: sent.requestId } }),
    event('turn/end', 2, { turn: 1, reason: { kind: 'interrupted' } }),
  ])
  const closed = await invoke(test, COLLECT, { sessionIds: [sent.sessionId] })
  expect(closed).toContain('ended with reason "interrupted"')
})

it('delivers an owner-reconciled continuation report at collection', async () => {
  const test = await harness({ approval: 'allowed-once' })
  const args = pursueArgs(test, 'Survey recovered', [target(test.consumerWorkspace, 'Survey the consumer module')])
  const result = await invoke(test, PURSUE, args)
  const sent = receiptOf(result).targets[0]
  if (sent === undefined) throw new Error('No target admitted')
  const call = test.coordinator.session.append('tool/call', {
    turn: 1, step: 1, callId: ToolCallId(`pursue-${randomUUID()}`), name: PURSUE, arguments: JSON.stringify(args),
  })
  test.coordinator.session.append('tool/result', {
    turn: 1, step: 1, message: createToolResultMessage({ callId: call.data.callId, content: [{ type: 'text', text: result }], isError: false }),
  }, { surfaceOp: 'append', sourceEventSeqs: [call.seq] })

  const history = test.ctx.homeActivityResponsibilities.list(test.activity.id)[0]
  if (history === undefined) throw new Error('The responsibility was not recorded')
  await test.ctx.homeActivityResponsibilities.recordReport({
    activityId: test.activity.id,
    responsibilityId: history.id,
    requestId: activityResponsibilityRequestId(randomUUID()),
    promptRequestId: activityResponsibilityRequestId(sent.requestId),
    sourceEventSeqs: [1],
    summary: 'The owner reconciled a completed continuation turn.',
    reportedAt: new Date().toISOString(),
  })
  test.storedEvents.set(sent.sessionId, [])
  const collected = await invoke(test, COLLECT, { sessionIds: [sent.sessionId] })
  expect(collected).toContain('Progress: 1 of 1')
  expect(collected).toContain('Owner-reconciled continuation report: The owner reconciled a completed continuation turn.')
  expect(collected).toContain('target self-report, not independent verification')

  const verified = await invoke(test, VERIFY, {
    sessionId: sent.sessionId,
    responsibilityId: sent.responsibilityId,
    result: 'passed',
    source: 'read-only analysis; unchanged tree',
    summary: 'No changed paths; the recovered analysis is the deliverable.',
  })
  expect(verified).toContain('Verification recorded')
})

it('uses an approved previously unlinked fallback when the selected Session becomes busy', async () => {
  const test = await harness({ approval: 'allowed-once' })
  const alternative = await createTestSession(test.ctx, SessionId(randomUUID()), { meta: { cwd: test.consumerWorkspace.path } })
  test.consumerWorkspace.sessionIds.push(alternative.id)
  // The live primary is blank; this stored alternative is nonblank and ranked after it.
  test.storedEvents.set(alternative.id, [event('user/message', 0, { source: { kind: 'user' } })])
  test.stateOf(test.consumer.session.id).running = true
  const args = pursueArgs(test, 'Survey with a fallback', [target(test.consumerWorkspace, 'Survey the module')])
  const receipt = receiptOf(await invoke(test, PURSUE, args))
  expect(receipt.targets[0]?.sessionId).toBe(String(alternative.id))
  expect(test.prompts).toHaveLength(1)
  expect(test.prompts[0]?.sessionId).toBe(alternative.id)
  expect(test.ctx.homeActivityAssociations.get(test.activity.id).sessionIds).toContain(alternative.id)
})

it('rejects a responsibility that cannot fit the durable scope before approval', async () => {
  const test = await harness({ approval: 'allowed-once' })
  const input = target(test.consumerWorkspace, 'Too many scope statements', {
    inScope: Array.from({ length: 8 }, (_, i) => `Scope ${i}`),
    allowedPaths: Array.from({ length: 16 }, (_, i) => `allowed/${i}.ts`),
    protectedPaths: Array.from({ length: 16 }, (_, i) => `protected/${i}.ts`),
  })
  await expect(invoke(test, PURSUE, { ...pursueArgs(test, 'Oversized scope', [input]), changeKind: 'implementation' }))
    .rejects.toThrow('durable authorization scope limit')
  expect(test.approvalRequests).toHaveLength(0)
  expect(test.prompts).toHaveLength(0)
})

it('records no-op implementation as inconclusive and preserves protected-path failure', async () => {
  const test = await harness({ approval: 'allowed-once' })
  await initRepository(test.consumerWorkspace.path)
  await writeFile(join(test.consumerWorkspace.path, 'protected.txt'), 'owner work')
  const input = target(test.consumerWorkspace, 'Implement the bounded change', {
    allowedPaths: ['allowed.txt'], protectedPaths: ['protected.txt'],
  })
  const args = { ...pursueArgs(test, 'Implement without touching owner work', [input]), changeKind: 'implementation' }
  const result = await invoke(test, PURSUE, args)
  const sent = receiptOf(result).targets[0]
  if (sent === undefined) throw new Error('No target was admitted')
  const call = test.coordinator.session.append('tool/call', {
    turn: 1, step: 1, callId: ToolCallId(`pursue-${randomUUID()}`), name: PURSUE, arguments: JSON.stringify(args),
  })
  test.coordinator.session.append('tool/result', {
    turn: 1, step: 1, message: createToolResultMessage({ callId: call.data.callId, content: [{ type: 'text', text: result }], isError: false }),
  }, { surfaceOp: 'append', sourceEventSeqs: [call.seq] })
  test.stateOf(test.consumer.session.id).cursor = 3
  test.storedEvents.set(sent.sessionId, [
    event('turn/start', 0, { turn: 1 }),
    event('user/message', 1, { source: { kind: 'user', rpcId: sent.requestId } }),
    event('assistant/message', 2, { turn: 1, message: { source: { kind: 'model' }, content: [{ type: 'text', text: 'Implementation claimed complete.' }] } }),
    event('turn/end', 3, { turn: 1, reason: { kind: 'completed' } }),
  ])
  await invoke(test, COLLECT, { sessionIds: [sent.sessionId] })
  const verification = { sessionId: sent.sessionId, responsibilityId: sent.responsibilityId, result: 'passed', source: 'coordinator check', summary: 'Claimed implementation complete.' }
  expect(await invoke(test, VERIFY, verification)).toContain('inconclusive')
  await rm(join(test.consumerWorkspace.path, 'protected.txt'))
  const failed = await invoke(test, VERIFY, verification)
  expect(failed).toContain('failed')
  expect(failed).toContain('protected.txt')
  expect(historyKinds(test).filter(kind => kind === 'verification-recorded')).toHaveLength(2)
}, 30_000)

it('classifies dirty-path deltas and authorized scope', () => {
  expect(classifyPathDelta(['a.txt', 'b.txt'], ['b.txt', 'c.txt'])).toEqual({
    added: ['c.txt'], restored: ['a.txt'], both: ['b.txt'],
  })
  expect(classifyDetectedPaths(
    { allowedPaths: ['src/**'], protectedPaths: ['src/key.ts'] },
    ['src/feature.ts', 'src/key.ts', 'vendor/asset.txt'],
  )).toEqual({
    changed: ['src/feature.ts', 'src/key.ts', 'vendor/asset.txt'],
    outside: ['vendor/asset.txt'],
    protectedChanged: ['src/key.ts'],
  })
})

it('treats a trailing-slash allowed path as that directory', () => {
  const allowed = 'apps/cli/config/examples/ecc-engineering/skills/ecc-change-impact/'
  expect(classifyDetectedPaths(
    { allowedPaths: [allowed], protectedPaths: [] },
    [
      'apps/cli/config/examples/ecc-engineering/skills/ecc-change-impact/SKILL.md',
      'apps/cli/config/examples/ecc-engineering/skills/ecc-change-impact/references/notes.md',
      'apps/cli/config/examples/ecc-engineering/skills/ecc-change-impact-extra/SKILL.md',
    ],
  )).toEqual({
    changed: [
      'apps/cli/config/examples/ecc-engineering/skills/ecc-change-impact/SKILL.md',
      'apps/cli/config/examples/ecc-engineering/skills/ecc-change-impact/references/notes.md',
      'apps/cli/config/examples/ecc-engineering/skills/ecc-change-impact-extra/SKILL.md',
    ],
    outside: ['apps/cli/config/examples/ecc-engineering/skills/ecc-change-impact-extra/SKILL.md'],
    protectedChanged: [],
  })
  expect(classifyDetectedPaths(
    { allowedPaths: ['src/one.md'], protectedPaths: [] },
    ['src/one.md', 'src/one.md/nested.md'],
  ).outside).toEqual(['src/one.md/nested.md'])
})

it('renders bounded baseline comparisons without stored hashes', () => {
  const empty = {
    kind: 'available' as const, preExistingCount: 0, preExisting: [], added: [], restored: [], both: [],
    outside: [], protectedChanged: [], headMoved: false,
  }
  expect(describeTargetBaseline(empty)).toContain('0 path(s) were already dirty at dispatch')
  expect(describeTargetBaseline(empty)).toContain('newly dirty outside authorized paths: none')
  const many = Array.from({ length: 10 }, (_, index) => `path-${index}.txt`)
  const overflow = describeTargetBaseline({ ...empty, added: many, preExistingCount: 10, preExisting: many.slice(0, 5) })
  expect(overflow).toContain('(+2)')
  expect(overflow).toContain('...')
  const long = describeTargetBaseline({ ...empty, added: Array.from({ length: 8 }, () => 'x'.repeat(200)) })
  expect(long.length).toBeLessThanOrEqual(1_200)
  expect(long.endsWith('...')).toBe(true)
  expect(describeTargetBaseline({ ...empty, kind: 'unavailable', reason: `${'r'.repeat(400)}\u0007` }))
    .toContain('Do not treat missing evidence as no change')
  expect(describeTargetBaseline({ ...empty, headMoved: true })).toContain('HEAD moved since dispatch')
  expect(describeTargetBaseline({ ...empty, kind: 'read-only' })).toContain('not captured for read-only work')
})
it('compares the current tree with the dispatch baseline for collected write work', async () => {
  const test = await harness({ approval: 'allowed-once' })
  await initRepository(test.consumerWorkspace.path)
  await writeFile(join(test.consumerWorkspace.path, 'owner-wip.md'), 'owner work')
  const input = target(test.consumerWorkspace, 'Implement the bounded change', { allowedPaths: ['allowed.txt'] })
  const args = { ...pursueArgs(test, 'Implement with owner work present', [input]), changeKind: 'implementation' }
  const result = await invoke(test, PURSUE, args)
  const sent = receiptOf(result).targets[0]
  if (sent === undefined) throw new Error('No target was admitted')
  const call = test.coordinator.session.append('tool/call', {
    turn: 1, step: 1, callId: ToolCallId(`pursue-${randomUUID()}`), name: PURSUE, arguments: JSON.stringify(args),
  })
  test.coordinator.session.append('tool/result', {
    turn: 1, step: 1, message: createToolResultMessage({ callId: call.data.callId, content: [{ type: 'text', text: result }], isError: false }),
  }, { surfaceOp: 'append', sourceEventSeqs: [call.seq] })

  await writeFile(join(test.consumerWorkspace.path, 'allowed.txt'), 'work')
  test.stateOf(test.consumer.session.id).cursor = 3
  test.storedEvents.set(sent.sessionId, [
    event('turn/start', 0, { turn: 1 }),
    event('user/message', 1, { source: { kind: 'user', rpcId: sent.requestId } }),
    event('assistant/message', 2, { turn: 1, message: { source: { kind: 'model' }, content: [{ type: 'text', text: 'Implemented the bounded change.' }] } }),
    event('turn/end', 3, { turn: 1, reason: { kind: 'completed' } }),
  ])

  const collected = await invoke(test, COLLECT, { sessionIds: [sent.sessionId] })
  expect(collected).toContain('1 path(s) were already dirty at dispatch')
  expect(collected).toContain('owner-wip.md')
  expect(collected).toContain('1 path(s) are newly dirty since dispatch')
  expect(collected).toContain('allowed.txt')
  expect(collected).toContain('newly dirty outside authorized paths: none')
  expect(collected).toContain('may also have been modified by this responsibility')

  execFileSync('git', ['-C', test.consumerWorkspace.path, '-c', 'user.name=DSH Test',
    '-c', 'user.email=dsh-test@example.invalid', 'commit', '--allow-empty', '-qm', 'moved'])
  const moved = await invoke(test, COLLECT, { sessionIds: [sent.sessionId] })
  expect(moved).toContain('HEAD moved since dispatch')

  await writeFile(join(test.consumerWorkspace.path, '.git', 'config'), '[broken\n')
  const unavailable = await invoke(test, COLLECT, { sessionIds: [sent.sessionId] })
  expect(unavailable).toContain('Host baseline comparison unavailable')
  expect(unavailable).toContain('Do not treat missing evidence as no change')
}, 60_000)

it('carries a responsibility token budget into the review, prompt and receipt', async () => {
  const test = await harness({ approval: 'allowed-once' })
  const result = await invoke(test, PURSUE, pursueArgs(test, 'Audit with a resource bound', [
    target(test.consumerWorkspace, 'Audit the consumer loader', { tokenBudget: 1_234 }),
  ]))

  expect(test.approvalReasons[0]).toContain('Token budget: 1,234 provider tokens')
  expect(test.prompts[0]?.text).toContain('cumulative provider-token budget of 1,234 tokens')
  expect(receiptOf(result).targets[0]?.tokenBudget).toBe(1_234)
})
it('cancels one running receipt target and refuses a repeated intervention', async () => {
  const test = await harness()
  const result = await withTrustedAutonomy(() => invoke(test, PURSUE, pursueArgs(test, 'Stop an unproductive target', [
    target(test.consumerWorkspace, 'Audit the consumer loader'),
  ])))
  const sent = receiptOf(result).targets[0]
  expect(sent).toBeDefined()
  if (sent === undefined) throw new Error('dispatch did not produce a target receipt')
  const call = test.coordinator.session.append('tool/call', {
    turn: 1, step: 1, callId: ToolCallId(`pursue-${randomUUID()}`), name: PURSUE, arguments: JSON.stringify({}),
  })
  test.coordinator.session.append('tool/result', {
    turn: 1,
    step: 1,
    message: createToolResultMessage({
      callId: call.data.callId,
      content: [{ type: 'text', text: result }],
      isError: false,
    }),
  }, { surfaceOp: 'append', sourceEventSeqs: [call.seq] })
  test.storedEvents.set(sent.sessionId, [
    event('turn/start', 0, { turn: 1 }),
    event('user/message', 1, { source: { kind: 'user', rpcId: sent.requestId } }),
  ])
  test.stateOf(SessionId(sent.sessionId)).running = true

  const interrupted = await invoke(test, INTERRUPT, { sessionId: sent.sessionId, reason: 'Budget exceeded' })
  expect(interrupted).toContain('Intervention requested')
  expect(interrupted).toContain('Budget exceeded')
  expect(test.cancellations).toEqual([sent.sessionId])

  const repeated = await invoke(test, INTERRUPT, { sessionId: sent.sessionId, reason: 'Again' })
  expect(repeated).toContain('not running')
  expect(test.cancellations).toEqual([sent.sessionId])
})

it('blocks write tools for a strictly read-only target beyond its turn end', async () => {
  const test = await harness()
  await withTrustedAutonomy(() => invoke(test, PURSUE, pursueArgs(test, 'Read-only enforcement', [
    target(test.consumerWorkspace, 'Read the consumer loader'),
  ])))
  const guard = test.guards[0]
  if (guard === undefined) throw new Error('The read-only guard was not registered')

  expect(guard({ name: 'write', agent: test.consumer })).toContain('strictly read-only')
  expect(guard({ name: 'edit', agent: test.consumer })).toContain('strictly read-only')
  expect(guard({ name: 'subagent', agent: test.consumer })).toContain('Delegation is blocked')
  expect(guard({ name: 'read', agent: test.consumer })).toBeUndefined()
  expect(guard({ name: 'write', agent: test.api })).toBeUndefined()

  test.consumer.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  expect(guard({ name: 'write', agent: test.consumer })).toContain('strictly read-only')
})

it('reports observed token consumption when collecting a budgeted target', async () => {
  const test = await harness({ approval: 'allowed-once' })
  const result = await invoke(test, PURSUE, pursueArgs(test, 'Budgeted collection', [
    target(test.consumerWorkspace, 'Audit the consumer loader', { tokenBudget: 1_000 }),
  ]))
  const sent = receiptOf(result).targets[0]
  if (sent === undefined) throw new Error('dispatch did not produce a target receipt')
  const call = test.coordinator.session.append('tool/call', {
    turn: 1, step: 1, callId: ToolCallId(`pursue-${randomUUID()}`), name: PURSUE, arguments: JSON.stringify({}),
  })
  test.coordinator.session.append('tool/result', {
    turn: 1,
    step: 1,
    message: createToolResultMessage({
      callId: call.data.callId,
      content: [{ type: 'text', text: result }],
      isError: false,
    }),
  }, { surfaceOp: 'append', sourceEventSeqs: [call.seq] })

  test.stateOf(test.consumer.session.id).cursor = 8
  test.storedEvents.set(sent.sessionId, [
    event('turn/start', 0, { turn: 1 }),
    event('user/message', 1, { source: { kind: 'user', rpcId: sent.requestId } }),
    event('assistant/message', 2, {
      turn: 1,
      usage: { inputTokens: 100, outputTokens: 200, cacheReadTokens: 0, cacheWriteTokens: 0 },
      message: { source: { kind: 'model' }, content: [{ type: 'text', text: 'Audit complete.' }] },
    }),
    event('assistant/attempt', 3, {
      turn: 2,
      step: 1,
      stream: [{ type: 'chunk', time: 0, chunk: { type: 'usage', usage: { inputTokens: 20, outputTokens: 30 } } }],
    }),
    event('llm/retry-started', 4, { turn: 2, step: 1 }),
    event('assistant/attempt', 5, {
      turn: 2,
      step: 1,
      stream: [{ type: 'chunk', time: 0, chunk: { type: 'usage', usage: { inputTokens: 30, outputTokens: 40 } } }],
    }),
    event('compaction/summary', 6, {
      usage: { inputTokens: 10, outputTokens: 15, cacheReadTokens: 0, cacheWriteTokens: 0 },
    }),
    event('turn/end', 7, { turn: 1, reason: { kind: 'completed' } }),
  ])

  const collected = await invoke(test, COLLECT, { sessionIds: [sent.sessionId] })
  expect(collected).toContain('Observed provider tokens: 445 total, 445 since admission against a 1,000 budget.')
})

it('keeps the read-only guard when admission is uncertain', async () => {
  const test = await harness()
  test.unreachable.add(test.consumer.session.id)
  const result = await withTrustedAutonomy(() => invoke(test, PURSUE, pursueArgs(test, 'Uncertain read-only admission', [
    target(test.consumerWorkspace, 'Read the consumer loader'),
  ])))
  expect(result).toContain('Delivery to Consumer project is uncertain')
  const guard = test.guards[0]
  if (guard === undefined) throw new Error('The read-only guard was not registered')
  expect(guard({ name: 'write', agent: test.consumer })).toContain('strictly read-only')
})

it('refuses to interrupt a running receipt target whose admitted prompt is absent', async () => {
  const test = await harness()
  const result = await withTrustedAutonomy(() => invoke(test, PURSUE, pursueArgs(test, 'Foreign running turn', [
    target(test.consumerWorkspace, 'Read the consumer loader'),
  ])))
  const sent = receiptOf(result).targets[0]
  if (sent === undefined) throw new Error('dispatch did not produce a target receipt')
  const call = test.coordinator.session.append('tool/call', {
    turn: 1, step: 1, callId: ToolCallId(`pursue-${randomUUID()}`), name: PURSUE, arguments: JSON.stringify({}),
  })
  test.coordinator.session.append('tool/result', {
    turn: 1,
    step: 1,
    message: createToolResultMessage({
      callId: call.data.callId,
      content: [{ type: 'text', text: result }],
      isError: false,
    }),
  }, { surfaceOp: 'append', sourceEventSeqs: [call.seq] })
  test.storedEvents.set(sent.sessionId, [
    event('turn/start', 0, { turn: 1 }),
    event('user/message', 1, { source: { kind: 'user', rpcId: 'foreign-request' } }),
  ])
  test.stateOf(SessionId(sent.sessionId)).running = true

  const interrupted = await invoke(test, INTERRUPT, { sessionId: sent.sessionId, reason: 'Budget exceeded' })
  expect(interrupted).toContain('does not contain this responsibility')
  expect(test.cancellations).toEqual([])
})

it('never selects an archived root Session for a new objective', async () => {
  const test = await harness()
  const archived = await createTestSession(test.ctx, SessionId(randomUUID()), { meta: { cwd: test.consumerWorkspace.path } })
  test.consumerWorkspace.sessionIds.push(archived.id)
  test.archivedSessionIds.push(archived.id)

  const result = await withTrustedAutonomy(() => invoke(test, PURSUE, pursueArgs(test, 'Skip archived work', [
    target(test.consumerWorkspace, 'Read the consumer loader'),
  ])))
  const sent = receiptOf(result).targets[0]
  expect(sent).toBeDefined()
  expect(sent?.sessionId).not.toBe(String(archived.id))
})

it('targets an explicitly selected root Session instead of the automatic newest choice', async () => {
  const test = await harness({ approval: 'allowed-once' })
  const chosen = await createTestSession(test.ctx, SessionId(randomUUID()), { meta: { cwd: test.consumerWorkspace.path } })
  test.consumerWorkspace.sessionIds.push(chosen.id)

  const result = await invoke(test, PURSUE, pursueArgs(test, 'Explicit target', [
    target(test.consumerWorkspace, 'Read the consumer loader', { sessionId: String(chosen.id) }),
  ]))
  const sent = receiptOf(result).targets[0]
  expect(sent?.sessionId).toBe(String(chosen.id))
  expect(test.approvalReasons[0]).toContain('(explicitly selected)')
  expect(test.prompts[0]?.sessionId).toBe(chosen.id)
})

it('refuses an explicitly selected archived root Session', async () => {
  const test = await harness()
  const archived = await createTestSession(test.ctx, SessionId(randomUUID()), { meta: { cwd: test.consumerWorkspace.path } })
  test.consumerWorkspace.sessionIds.push(archived.id)
  test.archivedSessionIds.push(archived.id)

  const refusal = await withTrustedAutonomy(() => invoke(test, PURSUE, pursueArgs(test, 'Archived explicit target', [
    target(test.consumerWorkspace, 'Read the consumer loader', { sessionId: String(archived.id) }),
  ]))).catch((cause: unknown) => cause)
  expect(refusal).toBeInstanceOf(Error)
  expect((refusal as Error).message).toContain('archived')
  expect(test.prompts).toEqual([])
})

it('shows the selected target Session runtime state in the approval review', async () => {
  const test = await harness({ approval: 'allowed-once' })
  await invoke(test, PURSUE, pursueArgs(test, 'Show handoff state', [
    target(test.consumerWorkspace, 'Read the consumer loader'),
  ]))
  expect(test.approvalReasons[0]).toContain('Session state: blank')
})

it('shows the selected target Session title, active goal and last activity in the approval review', async () => {
  const test = await harness({ approval: 'allowed-once' })
  test.ctx.provide('goals', { get: () => ({ objective: 'Ship handoff' }) } as never)
  test.sessionSummaries.push({
    sessionId: String(test.consumer.id), updatedAt: Date.UTC(2026, 11, 13, 12, 0), running: false, blank: true,
    projections: { values: { title: 'Consumer loader' } },
  })
  await invoke(test, PURSUE, pursueArgs(test, 'Show handoff identity', [
    target(test.consumerWorkspace, 'Read the consumer loader'),
  ]))
  expect(test.approvalReasons[0]).toContain('title "Consumer loader"')
  expect(test.approvalReasons[0]).toContain('goal "Ship handoff"')
  expect(test.approvalReasons[0]).toContain('last active 2026-12-13 12:00Z')
})

it('reports a target with queued input as busy in the approval review', async () => {
  const test = await harness({ approval: 'allowed-once' })
  test.stateOf(test.consumer.session.id).queue.push({
    id: 'queued-review', placement: 'queued', rpcId: 'rpc-review', content: [],
  })
  await invoke(test, PURSUE, pursueArgs(test, 'Show queued state', [
    target(test.consumerWorkspace, 'Read the consumer loader'),
  ]))
  expect(test.approvalReasons[0]).toContain('Session state: busy')
})

it('refuses read-only dispatch when the target sandbox is not read-only', async () => {
  const test = await harness()
  test.sandboxMode.value = 'danger-full-access'
  const refusal = await withTrustedAutonomy(() => invoke(test, PURSUE, pursueArgs(test, 'Unsafe read-only', [
    target(test.consumerWorkspace, 'Read the consumer loader'),
  ]))).catch((cause: unknown) => cause)
  expect(refusal).toBeInstanceOf(Error)
  expect((refusal as Error).message).toContain('cannot be dispatched')
  expect(test.prompts).toEqual([])
})
it('refuses a cold target whose stored sandbox override is not read-only', async () => {
  const test = await harness()
  const cold = await createTestSession(test.ctx, SessionId(randomUUID()), { meta: { cwd: test.consumerWorkspace.path } })
  test.consumerWorkspace.sessionIds.push(cold.id)
  cold.append('sandbox/mode', { mode: 'workspace-write' })
  test.storedEvents.set(cold.id, [event('sandbox/mode', 0, { mode: 'workspace-write' })])
  const refusal = await withTrustedAutonomy(() => invoke(test, PURSUE, pursueArgs(test, 'Cold override', [
    target(test.consumerWorkspace, 'Read the consumer loader', { sessionId: String(cold.id) }),
  ]))).catch((cause: unknown) => cause)
  expect(refusal).toBeInstanceOf(Error)
  expect((refusal as Error).message).toContain('workspace-write')
  expect(test.prompts).toEqual([])
})

it('finds a sandbox override beyond the first 10,000 stored events', async () => {
  const test = await harness()
  const cold = await createTestSession(test.ctx, SessionId(randomUUID()), { meta: { cwd: test.consumerWorkspace.path } })
  test.consumerWorkspace.sessionIds.push(cold.id)
  test.storedEvents.set(cold.id, Array.from({ length: 10_050 }, (_, seq) => seq === 10_049
    ? event('sandbox/mode', seq, { mode: 'workspace-write' })
    : event('user/message', seq, { content: [] })))
  const refusal = await withTrustedAutonomy(() => invoke(test, PURSUE, pursueArgs(test, 'Late override', [
    target(test.consumerWorkspace, 'Read the consumer loader', { sessionId: String(cold.id) }),
  ]))).catch((cause: unknown) => cause)
  expect(refusal).toBeInstanceOf(Error)
  expect((refusal as Error).message).toContain('workspace-write')
  expect(test.prompts).toEqual([])
})

it('refuses when stored Session state cannot establish the sandbox mode', async () => {
  const test = await harness()
  const cold = await createTestSession(test.ctx, SessionId(randomUUID()), { meta: { cwd: test.consumerWorkspace.path } })
  test.consumerWorkspace.sessionIds.push(cold.id)
  test.setPersistenceUnreadable(true)
  const refusal = await withTrustedAutonomy(() => invoke(test, PURSUE, pursueArgs(test, 'Unreadable authority', [
    target(test.consumerWorkspace, 'Read the consumer loader', { sessionId: String(cold.id) }),
  ]))).catch((cause: unknown) => cause)
  expect(refusal).toBeInstanceOf(Error)
  expect((refusal as Error).message).toContain('state is unreadable')
  expect(test.prompts).toEqual([])
})

it('refuses an approved fallback whose effective sandbox is not read-only', async () => {
  const test = await harness({ approval: 'allowed-once' })
  const alternative = await createTestSession(test.ctx, SessionId(randomUUID()), { meta: { cwd: test.consumerWorkspace.path } })
  test.consumerWorkspace.sessionIds.push(alternative.id)
  test.storedEvents.set(alternative.id, [
    event('sandbox/mode', 0, { mode: 'workspace-write' }),
    event('user/message', 1, { source: { kind: 'user' } }),
  ])
  test.stateOf(test.consumer.session.id).running = true
  await expect(invoke(test, PURSUE, pursueArgs(test, 'Survey with an unsafe fallback', [
    target(test.consumerWorkspace, 'Survey the module'),
  ]))).rejects.toThrow('workspace-write')
  expect(test.prompts).toHaveLength(0)
})

it('refuses provider invocation before the hard envelope can admit the request', async () => {
  const test = await harness()
  const result = await withTrustedAutonomy(() => invoke(test, PURSUE, pursueArgs(test, 'Bounded hard envelope', [
    target(test.consumerWorkspace, 'Read the consumer loader', { hardTokenEnvelope: 10 }),
  ])))
  const sent = receiptOf(result).targets[0]
  if (sent === undefined) throw new Error('No target was admitted')
  expect(sent.hardTokenEnvelope).toBe(10)
  let invocations = 0
  const next = (): AsyncIterable<never> => {
    invocations += 1
    return (async function* () {
      yield { type: 'finish', reason: { kind: 'completed' } }
    })() as AsyncIterable<never>
  }
  const options = {
    sessionId: sent.sessionId,
    provider: 'test',
    model: 'test',
    messages: [{ role: 'user', content: [{ type: 'text', text: 'x'.repeat(1_000) }] }],
  }
  await expect((async () => {
    for await (const _chunk of test.ctx.waterfall('llm/stream', options as never, next)) { /* consume */ }
  })()).rejects.toThrow(/envelope/)
  expect(invocations).toBe(0)
})
it('admits a below-limit request then refuses the next request from settled usage', async () => {
  const test = await harness()
  const result = await withTrustedAutonomy(() => invoke(test, PURSUE, pursueArgs(test, 'Bounded hard envelope settlement', [
    target(test.consumerWorkspace, 'Read the consumer loader', { hardTokenEnvelope: 5_000 }),
  ])))
  const sent = receiptOf(result).targets[0]
  if (sent === undefined) throw new Error('No target was admitted')
  let invocations = 0
  const next = (): AsyncIterable<never> => {
    invocations += 1
    return (async function* () {
      yield { type: 'usage', usage: { inputTokens: 1_000, outputTokens: 0 } }
      yield { type: 'finish', reason: { kind: 'completed' } }
    })() as AsyncIterable<never>
  }
  const small = {
    sessionId: sent.sessionId, provider: 'test', model: 'test',
    messages: [{ role: 'user', content: [{ type: 'text', text: 'small' }] }],
  }
  for await (const _chunk of test.ctx.waterfall('llm/stream', small as never, next)) { /* consume */ }
  expect(invocations).toBe(1)
  const large = {
    sessionId: sent.sessionId, provider: 'test', model: 'test',
    messages: [{ role: 'user', content: [{ type: 'text', text: 'x'.repeat(20_000) }] }],
  }
  await expect((async () => {
    for await (const _chunk of test.ctx.waterfall('llm/stream', large as never, next)) { /* consume */ }
  })()).rejects.toThrow(/envelope/)
  expect(invocations).toBe(1)
})

it('blocks delegation from a target with a hard expenditure envelope', async () => {
  const test = await harness()
  await withTrustedAutonomy(() => invoke(test, PURSUE, pursueArgs(test, 'Hard envelope delegation guard', [
    target(test.consumerWorkspace, 'Read the consumer loader', { hardTokenEnvelope: 10_000 }),
  ])))
  const guard = test.guards[0]
  if (guard === undefined) throw new Error('The objective guard was not registered')
  expect(guard({ name: 'subagent', agent: test.consumer })).toContain('child Session would not inherit')
  for (const name of ['subagent_fork', 'workflow', 'coordinate_repositories', 'send_message', 'schedule_create', 'team_task_create']) {
    expect(guard({ name, agent: test.consumer })).toContain('child Session would not inherit')
  }
})
it('blocks further provider calls when the hard envelope sees no usage', async () => {
  const test = await harness()
  const result = await withTrustedAutonomy(() => invoke(test, PURSUE, pursueArgs(test, 'Hard envelope unknown usage', [
    target(test.consumerWorkspace, 'Read the consumer loader', { hardTokenEnvelope: 5_000 }),
  ])))
  const sent = receiptOf(result).targets[0]
  if (sent === undefined) throw new Error('No target was admitted')
  let invocations = 0
  const next = (): AsyncIterable<never> => {
    invocations += 1
    return (async function* () {
      yield { type: 'text-delta', index: 0, text: 'x' }
      yield { type: 'finish', reason: { kind: 'completed' } }
    })() as AsyncIterable<never>
  }
  const options = {
    sessionId: sent.sessionId, provider: 'test', model: 'test',
    messages: [{ role: 'user', content: [{ type: 'text', text: 'small' }] }],
  }
  for await (const _chunk of test.ctx.waterfall('llm/stream', options as never, next)) { /* consume */ }
  expect(invocations).toBe(1)
  await expect((async () => {
    for await (const _chunk of test.ctx.waterfall('llm/stream', options as never, next)) { /* consume */ }
  })()).rejects.toThrow(/already blocked/)
  expect(invocations).toBe(1)
})

it('persists a dispatch envelope and recovers it in a fresh map', async () => {
  const test = await harness()
  const result = await withTrustedAutonomy(() => invoke(test, PURSUE, pursueArgs(test, 'Durable dispatch envelope', [
    target(test.consumerWorkspace, 'Read the consumer loader', { hardTokenEnvelope: 10 }),
  ])))
  const sent = receiptOf(result).targets[0]
  if (sent === undefined) throw new Error('No target was admitted')
  const stored = JSON.parse(await readFile(join(
    test.root, 'storage', 'command_home_activity_expenditure_v2', 'envelopes', `${sent.sessionId}.json`,
  ), 'utf8')) as { record: { sessionId: string; limitTokens: number; consumedTokens: number } }
  const record = stored.record
  expect(record).toMatchObject({ sessionId: sent.sessionId, limitTokens: 10, consumedTokens: 0 })
  const store = {
    get: async () => record,
    put: async () => undefined,
    delete: async () => undefined,
  }
  let invocations = 0
  const next = () => {
    invocations += 1
    return (async function* () {
      yield { type: 'usage', usage: { inputTokens: 1, outputTokens: 0 } }
      yield { type: 'finish', reason: { kind: 'completed' } }
    })() as AsyncIterable<never>
  }
  const options = {
    sessionId: sent.sessionId,
    provider: 'test',
    model: 'test',
    messages: [{ role: 'user', content: [{ type: 'text', text: 'x'.repeat(1_000) }] }],
  }
  await expect((async () => {
    for await (const _chunk of governedExpenditureStream(test.ctx, options as never, next, new Map(), store as never)) { /* consume */ }
  })()).rejects.toThrow(/envelope/)
  expect(invocations).toBe(0)
})

it('refuses to replace an explicitly selected busy target with a fallback', async () => {
  const test = await harness({ approval: 'allowed-once' })
  const explicit = target(test.consumerWorkspace, 'Survey the consumer module', {
    sessionId: String(test.consumer.session.id),
  })
  test.stateOf(test.consumer.session.id).running = true
  const result = await invoke(test, PURSUE, pursueArgs(test, 'Explicit target identity', [explicit]))
  expect(result).toContain('explicitly selected Session')
  expect(result).toContain('was not replaced with a fallback')
  expect(test.prompts).toHaveLength(0)
  expect(test.ctx.homeActivityResponsibilities.list(test.activity.id)).toHaveLength(0)
})

it('rejects a non-positive hard token envelope before approval', async () => {
  const test = await harness()
  await expect(invoke(test, PURSUE, pursueArgs(test, 'Invalid hard envelope', [
    target(test.consumerWorkspace, 'Read the consumer loader', { hardTokenEnvelope: 0 }),
  ]))).rejects.toThrow(/hardTokenEnvelope/)
  expect(test.prompts).toHaveLength(0)
})

it('releases a durable envelope after an idle collection with no report', async () => {
  const test = await harness()
  const result = await withTrustedAutonomy(() => invoke(test, PURSUE, pursueArgs(test, 'Release durable envelope', [
    target(test.consumerWorkspace, 'Read the consumer loader', { hardTokenEnvelope: 10 }),
  ])))
  const sent = receiptOf(result).targets[0]
  if (sent === undefined) throw new Error('No target was admitted')
  const call = test.coordinator.session.append('tool/call', {
    turn: 1, step: 1, callId: ToolCallId(`pursue-${randomUUID()}`), name: PURSUE, arguments: '{}',
  })
  test.coordinator.session.append('tool/result', {
    turn: 1, step: 1, message: createToolResultMessage({ callId: call.data.callId, content: [{ type: 'text', text: result }], isError: false }),
  }, { surfaceOp: 'append', sourceEventSeqs: [call.seq] })
  await invoke(test, COLLECT, { sessionIds: [sent.sessionId] })
  const storedPath = join(test.root, 'storage', 'command_home_activity_expenditure_v2', 'envelopes', `${sent.sessionId}.json`)
  await expect(readFile(storedPath, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
})

it('reports a full report window as possibly incomplete', async () => {
  const test = await harness({ approval: 'allowed-once' })
  const args = pursueArgs(test, 'Survey a long turn', [target(test.consumerWorkspace, 'Survey the consumer module')])
  const result = await invoke(test, PURSUE, args)
  const sent = receiptOf(result).targets[0]
  if (sent === undefined) throw new Error('No target admitted')
  const call = test.coordinator.session.append('tool/call', {
    turn: 1, step: 1, callId: ToolCallId(`pursue-${randomUUID()}`), name: PURSUE, arguments: JSON.stringify(args),
  })
  test.coordinator.session.append('tool/result', {
    turn: 1, step: 1, message: createToolResultMessage({ callId: call.data.callId, content: [{ type: 'text', text: result }], isError: false }),
  }, { surfaceOp: 'append', sourceEventSeqs: [call.seq] })
  const events = [
    event('turn/start', 0, { turn: 1 }),
    event('user/message', 1, { source: { kind: 'user', rpcId: sent.requestId } }),
  ]
  for (let index = 2; index < 4_096; index += 1) events.push(event('step/start', index, { turn: 1, step: index }))
  test.storedEvents.set(sent.sessionId, events)
  const collected = await invoke(test, COLLECT, { sessionIds: [sent.sessionId] })
  expect(collected).toContain('may be incomplete')
  expect(collected).toContain('not proof that no report exists')
})

it('notifies the coordinator once at 80 percent of a hard envelope', async () => {
  const handlers: Array<() => void> = []
  const real = globalThis.setInterval
  const interval = vi.spyOn(globalThis, 'setInterval').mockImplementation(((handler: TimerHandler, timeout?: number, ...args: never[]) => {
    if (timeout === 30_000) handlers.push(handler as () => void)
    return real(handler, timeout === 30_000 ? 1_000_000 : timeout, ...args)
  }) as typeof setInterval)
  try {
    const test = await harness()
    const inject = vi.spyOn(test.coordinator, 'inject')
    const result = await withTrustedAutonomy(() => invoke(test, PURSUE, pursueArgs(test, 'Envelope review notice', [
      target(test.consumerWorkspace, 'Read the consumer loader', { hardTokenEnvelope: 10_000 }),
    ])))
    const sent = receiptOf(result).targets[0]
    if (sent === undefined) throw new Error('No target was admitted')
    test.stateOf(SessionId(sent.sessionId)).running = true
    const options = {
      sessionId: sent.sessionId, provider: 'test', model: 'test',
      messages: [{ role: 'user', content: [{ type: 'text', text: 'small' }] }],
    }
    const next = () => (async function* () {
      yield { type: 'usage', usage: { inputTokens: 8_500, outputTokens: 0 } }
      yield { type: 'finish', reason: { kind: 'completed' } }
    })() as AsyncIterable<never>
    for await (const _chunk of test.ctx.waterfall('llm/stream', options as never, next)) { /* consume */ }
    for (const handler of handlers) handler()
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(inject.mock.calls.some(([message]) =>
      message.content.some(block => block.type === 'text' && block.text.includes('hard-envelope review')))).toBe(true)
  } finally {
    interval.mockRestore()
  }
})

it('creates a fresh Session with a bounded knowledge handoff', async () => {
  const test = await harness({ approval: 'allowed-once' })
  const result = await invoke(test, PURSUE, pursueArgs(test, 'Fresh economic continuation', [
    target(test.consumerWorkspace, 'Continue from established evidence', {
      freshSession: true,
      handoff: 'Established: src/daemon/scenario-baselines.ts records the note; tests cover newest-first.',
      hardTokenEnvelope: 20_000,
    }),
  ]))
  const sent = receiptOf(result).targets[0]
  if (sent === undefined) throw new Error('No target was admitted')
  expect(sent.selection).toBe('created')
  expect(sent.sessionId).not.toBe(String(test.consumer.session.id))
  expect(test.prompts[0]?.text).toContain('Knowledge handoff from the earlier Session')
  expect(test.prompts[0]?.text).toContain('src/daemon/scenario-baselines.ts records the note')
})

it('refuses a handoff without a fresh Session request', async () => {
  const test = await harness()
  await expect(invoke(test, PURSUE, pursueArgs(test, 'Invalid handoff', [
    target(test.consumerWorkspace, 'Read the consumer loader', { handoff: 'No fresh Session requested.' }),
  ]))).rejects.toThrow(/handoff requires freshSession/)
  expect(test.prompts).toHaveLength(0)
})

it('requires an explicit target envelope when the coordinator is governed', async () => {
  const test = await harness()
  const path = join(test.root, 'storage', 'command_home_activity_expenditure.json')
  await mkdir(join(test.root, 'storage'), { recursive: true })
  const record = {
    sessionId: String(test.coordinator.session.id),
    responsibilityId: 'coordinator-self-governance-test',
    limitTokens: 100_000,
    consumedTokens: 1_000,
    unknownUsage: false,
    exhausted: false,
    updatedAt: new Date().toISOString(),
  }
  await writeFile(path, JSON.stringify({
    unit: { name: 'command_home_activity_expenditure', version: 1 },
    global: null,
    tables: { envelopes: { [String(test.coordinator.session.id)]: record } },
  }))
  await expect(invoke(test, PURSUE, pursueArgs(test, 'Unbounded target refusal', [
    target(test.consumerWorkspace, 'Read the consumer loader'),
  ]))).rejects.toThrow(/requires an explicit hardTokenEnvelope/)
  expect(test.prompts).toHaveLength(0)
})

it('reserves coordinator capacity for collection and closure before target delegation', async () => {
  const test = await harness({ coordinatorReserveRatio: 0.2 })
  const path = join(test.root, 'storage', 'command_home_activity_expenditure.json')
  await mkdir(join(test.root, 'storage'), { recursive: true })
  const record = {
    sessionId: String(test.coordinator.session.id),
    responsibilityId: 'coordinator-self-governance-test',
    limitTokens: 100_000,
    consumedTokens: 1_000,
    unknownUsage: false,
    exhausted: false,
    updatedAt: new Date().toISOString(),
  }
  await writeFile(path, JSON.stringify({
    unit: { name: 'command_home_activity_expenditure', version: 1 },
    global: null,
    tables: { envelopes: { [String(test.coordinator.session.id)]: record } },
  }))
  await expect(invoke(test, PURSUE, pursueArgs(test, 'Reserved coordinator capacity', [
    target(test.consumerWorkspace, 'Read the consumer loader', { hardTokenEnvelope: 80_000 }),
  ]))).rejects.toThrow(/reserved for coordinator collection and closure/)
  expect(test.prompts).toHaveLength(0)
})

it('allows a target envelope inside the coordinator delegation capacity and shows the reserve in review', async () => {
  const test = await harness({ coordinatorReserveRatio: 0.2, approval: 'allowed-once' })
  const path = join(test.root, 'storage', 'command_home_activity_expenditure.json')
  await mkdir(join(test.root, 'storage'), { recursive: true })
  const record = {
    sessionId: String(test.coordinator.session.id),
    responsibilityId: 'coordinator-self-governance-test',
    limitTokens: 100_000,
    consumedTokens: 1_000,
    unknownUsage: false,
    exhausted: false,
    updatedAt: new Date().toISOString(),
  }
  await writeFile(path, JSON.stringify({
    unit: { name: 'command_home_activity_expenditure', version: 1 },
    global: null,
    tables: { envelopes: { [String(test.coordinator.session.id)]: record } },
  }))
  const result = await invoke(test, PURSUE, pursueArgs(test, 'Coordinator reserve review', [
    target(test.consumerWorkspace, 'Read the consumer loader', { hardTokenEnvelope: 79_000 }),
  ]))
  expect(result).toContain('Objective authorization')
  expect(test.approvalReasons.some(reason =>
    reason.includes('20,000 reserved for coordinator collection and closure'))).toBe(true)
})

it('notifies the coordinator once at 80 percent of its own hard envelope', async () => {
  const test = await harness({ defaultHardTokenEnvelope: 1_000 })
  const inject = vi.spyOn(test.coordinator, 'inject')
  const options = {
    sessionId: test.coordinator.session.id, provider: 'test', model: 'test',
    messages: [{ role: 'user', content: [{ type: 'text', text: 'small' }] }],
  }
  const next = () => (async function* () {
    yield { type: 'usage', usage: { inputTokens: 850, outputTokens: 0 } }
    yield { type: 'finish', reason: { kind: 'completed' } }
  })() as AsyncIterable<never>
  for await (const _chunk of test.ctx.waterfall('llm/stream', options as never, next)) { /* consume */ }
  expect(inject.mock.calls.some(([message]) =>
    message.content.some(block => block.type === 'text' && block.text.includes('Session hard-envelope review')))).toBe(true)
})

it('rejects an invalid coordinator reserve ratio', async () => {
  await expect(harness({ coordinatorReserveRatio: 1 })).rejects.toThrow(/coordinatorReserveRatio/)
})

it('does not duplicate a coordinator own-envelope soft review and ignores a below-threshold settlement', async () => {
  const test = await harness({ defaultHardTokenEnvelope: 2_000 })
  const inject = vi.spyOn(test.coordinator, 'inject')
  const call = async (inputTokens: number) => {
    const options = {
      sessionId: test.coordinator.session.id, provider: 'test', model: 'test',
      messages: [{ role: 'user', content: [{ type: 'text', text: 'small' }] }],
    }
    const next = () => (async function* () {
      yield { type: 'usage', usage: { inputTokens, outputTokens: 0 } }
      yield { type: 'finish', reason: { kind: 'completed' } }
    })() as AsyncIterable<never>
    for await (const _chunk of test.ctx.waterfall('llm/stream', options as never, next)) { /* consume */ }
  }
  await call(500)
  expect(inject).not.toHaveBeenCalled()
  await call(1_100)
  await call(100)
  expect(inject.mock.calls.filter(([message]) =>
    message.content.some(block => block.type === 'text' && block.text.includes('Session hard-envelope review'))).length).toBe(1)
})

it('caps combined delegated target envelopes by the coordinator envelope', async () => {
  const test = await harness()
  const path = join(test.root, 'storage', 'command_home_activity_expenditure.json')
  await mkdir(join(test.root, 'storage'), { recursive: true })
  const record = {
    sessionId: String(test.coordinator.session.id),
    responsibilityId: 'coordinator-self-governance-test',
    limitTokens: 100_000,
    consumedTokens: 1_000,
    unknownUsage: false,
    exhausted: false,
    updatedAt: new Date().toISOString(),
  }
  await writeFile(path, JSON.stringify({
    unit: { name: 'command_home_activity_expenditure', version: 1 },
    global: null,
    tables: { envelopes: { [String(test.coordinator.session.id)]: record } },
  }))
  await expect(invoke(test, PURSUE, pursueArgs(test, 'Oversized target refusal', [
    target(test.consumerWorkspace, 'Read the consumer loader', { hardTokenEnvelope: 150_000 }),
  ]))).rejects.toThrow(/exceeds the coordinating Session's remaining authorized envelope/)
  expect(test.prompts).toHaveLength(0)
})

it('recovers a target-reported ready status without counting it as completed', async () => {
  const test = await harness()
  const result = await withTrustedAutonomy(() => invoke(test, PURSUE, pursueArgs(test, 'Status recovery', [
    target(test.consumerWorkspace, 'Read the consumer loader'),
  ])))
  const receipt = receiptOf(result)
  const sent = receipt.targets[0]
  if (sent === undefined) throw new Error('No target was admitted')
  const call = test.coordinator.session.append('tool/call', {
    turn: 1, step: 1, callId: ToolCallId(`status-${randomUUID()}`), name: PURSUE, arguments: JSON.stringify(pursueArgs(test, 'Status recovery', [target(test.consumerWorkspace, 'Read the consumer loader')])),
  })
  test.coordinator.session.append('tool/result', {
    turn: 1, step: 1,
    message: createToolResultMessage({ callId: call.data.callId, content: [{ type: 'text', text: result }], isError: false }),
  }, { surfaceOp: 'append', sourceEventSeqs: [call.seq] })
  await test.ctx.homeActivityResponsibilities.recordTargetStatusReport({
    activityId: ActivityId(receipt.activityId),
    responsibilityId: sent.responsibilityId as never,
    callerSessionId: SessionId(sent.sessionId),
    sourceEventSeq: 5,
    status: 'ready',
    summary: 'Found the loader contract; no completion claim.',
  })
  const collected = await invoke(test, 'collect_activity_objective_results', { sessionIds: [sent.sessionId] })
  expect(collected).toContain('Target-reported ready result')
  expect(collected).toContain('not independent verification')
  expect(collected).toContain('Progress: 0 of 1 targets have an attributable report')
})

it('notifies the coordinator when an admission is denied by the hard envelope', async () => {
  const test = await harness()
  const inject = vi.spyOn(test.coordinator, 'inject')
  const result = await withTrustedAutonomy(() => invoke(test, PURSUE, pursueArgs(test, 'Admission denial notice', [
    target(test.consumerWorkspace, 'Read the consumer loader', { hardTokenEnvelope: 1 }),
  ])))
  const receipt = receiptOf(result)
  const sent = receipt.targets[0]
  if (sent === undefined) throw new Error('No target was admitted')
  test.stateOf(SessionId(sent.sessionId)).running = true
  const options = {
    sessionId: sent.sessionId, provider: 'test', model: 'test',
    messages: [{ role: 'user', content: [{ type: 'text', text: 'small' }] }],
  }
  await expect((async () => {
    for await (const _chunk of test.ctx.waterfall('llm/stream', options as never, () => (async function* () {})())) { /* consume */ }
  })()).rejects.toThrow(/cannot admit|reservation|envelope/)
  expect(inject.mock.calls.some(([message]) =>
    message.content.some(block => block.type === 'text' && block.text.includes('admission denied') && block.text.includes("Do not carry out this target's remaining work")))).toBe(true)
  const statuses = test.ctx.homeActivityResponsibilities.listTargetStatusReports(
    ActivityId(receipt.activityId),
    sent.responsibilityId as never,
  )
  expect(statuses.some(item => item.status === 'blocked' && item.summary.includes('admission denied'))).toBe(true)
})

it('accounts for already consumed coordinator capacity when delegating', async () => {
  const test = await harness()
  const path = join(test.root, 'storage', 'command_home_activity_expenditure.json')
  await mkdir(join(test.root, 'storage'), { recursive: true })
  const record = {
    sessionId: String(test.coordinator.session.id),
    responsibilityId: 'coordinator-self-governance-test',
    limitTokens: 100_000,
    consumedTokens: 99_000,
    unknownUsage: false,
    exhausted: false,
    updatedAt: new Date().toISOString(),
  }
  await writeFile(path, JSON.stringify({
    unit: { name: 'command_home_activity_expenditure', version: 1 },
    global: null,
    tables: { envelopes: { [String(test.coordinator.session.id)]: record } },
  }))
  await expect(invoke(test, PURSUE, pursueArgs(test, 'Consumed coordinator refusal', [
    target(test.consumerWorkspace, 'Read the consumer loader', { hardTokenEnvelope: 100_000 }),
  ]))).rejects.toThrow(/remaining authorized envelope/)
  expect(test.prompts).toHaveLength(0)
})

it('counts durable outstanding target envelopes after a coordinator reload', async () => {
  const test = await harness()
  const path = join(test.root, 'storage', 'command_home_activity_expenditure.json')
  await mkdir(join(test.root, 'storage'), { recursive: true })
  const coordinatorId = String(test.coordinator.session.id)
  const coordinatorRecord = {
    sessionId: coordinatorId,
    responsibilityId: 'coordinator-self-governance-test',
    limitTokens: 100_000,
    consumedTokens: 0,
    unknownUsage: false,
    exhausted: false,
    updatedAt: new Date().toISOString(),
  }
  const outstandingRecord = {
    sessionId: 'session-outstanding-target',
    responsibilityId: 'prior-responsibility',
    limitTokens: 90_000,
    consumedTokens: 0,
    unknownUsage: false,
    exhausted: false,
    updatedAt: new Date().toISOString(),
    coordinatorId,
    title: 'Prior target',
    activityName: 'Prior activity',
  }
  await writeFile(path, JSON.stringify({
    unit: { name: 'command_home_activity_expenditure', version: 1 },
    global: null,
    tables: { envelopes: {
      [coordinatorId]: coordinatorRecord,
      [outstandingRecord.sessionId]: outstandingRecord,
    } },
  }))
  await expect(invoke(test, PURSUE, pursueArgs(test, 'Durable outstanding refusal', [
    target(test.consumerWorkspace, 'Read the consumer loader', { hardTokenEnvelope: 20_000 }),
  ]))).rejects.toThrow(/outstanding and requested/)
  expect(test.prompts).toHaveLength(0)
})

it('notifies the coordinator when provider usage is unavailable', async () => {
  const test = await harness()
  const inject = vi.spyOn(test.coordinator, 'inject')
  const result = await withTrustedAutonomy(() => invoke(test, PURSUE, pursueArgs(test, 'Missing usage notice', [
    target(test.consumerWorkspace, 'Read the consumer loader', { hardTokenEnvelope: 10_000 }),
  ])))
  const sent = receiptOf(result).targets[0]
  if (sent === undefined) throw new Error('No target was admitted')
  test.stateOf(SessionId(sent.sessionId)).running = true
  const options = {
    sessionId: sent.sessionId, provider: 'test', model: 'test',
    messages: [{ role: 'user', content: [{ type: 'text', text: 'small' }] }],
  }
  const next = () => (async function* () {
    yield { type: 'finish', reason: { kind: 'completed' } }
  })() as AsyncIterable<never>
  for await (const _chunk of test.ctx.waterfall('llm/stream', options as never, next)) { /* consume */ }
  expect(inject.mock.calls.some(([message]) =>
    message.content.some(block => block.type === 'text' && block.text.includes('usage unavailable')))).toBe(true)
})

it('authorizes and releases a child Session envelope through the expenditure service', async () => {
  const test = await harness()
  const service = test.ctx.get('sessionExpenditure') as {
    authorize: (request: {
      sessionId: string
      limitTokens: number
      coordinatorId?: string
      title?: string
      activityName?: string
      activityId?: string
    }) => Promise<void>
    release: (sessionId: string) => Promise<void>
  } | undefined
  if (service === undefined) throw new Error('Expected the Session expenditure service')
  const child = await createTestSession(test.ctx, SessionId(randomUUID()), { meta: { cwd: test.consumerWorkspace.path } })
  await service.authorize({
    sessionId: String(child.id), limitTokens: 1, coordinatorId: String(test.coordinator.session.id), title: 'Child',
    activityName: 'Child activity', activityId: 'child-activity',
  })
  await expect(service.authorize({
    sessionId: String(child.id), limitTokens: 2, coordinatorId: String(test.coordinator.session.id),
  })).rejects.toThrow(/already has an estimated-hard expenditure envelope/)
  const options = {
    sessionId: child.id, provider: 'test', model: 'test',
    messages: [{ role: 'user', content: [{ type: 'text', text: 'small' }] }],
  }
  await expect((async () => {
    for await (const _chunk of test.ctx.waterfall('llm/stream', options as never, () => (async function* () {})())) { /* consume */ }
  })()).rejects.toThrow(/cannot admit|reservation|envelope/)
  await service.release(String(child.id))
  await service.release(String(child.id))
  const bareChild = await createTestSession(test.ctx, SessionId(randomUUID()), { meta: { cwd: test.consumerWorkspace.path } })
  await service.authorize({ sessionId: String(bareChild.id), limitTokens: 1 })
  await service.release(String(bareChild.id))
  const optionsAfter = { ...options }
  for await (const _chunk of test.ctx.waterfall('llm/stream', optionsAfter as never, () => (async function* () {
    yield { type: 'finish', reason: { kind: 'completed' } }
  })())) { /* consume */ }
})

it('fails closed when a child envelope cannot be persisted', async () => {
  const test = await harness()
  const service = test.ctx.get('sessionExpenditure') as {
    authorize: (request: { sessionId: string; limitTokens: number; coordinatorId?: string }) => Promise<void>
    release: (sessionId: string) => Promise<void>
  } | undefined
  if (service === undefined) throw new Error('Expected the Session expenditure service')
  const child = await createTestSession(test.ctx, SessionId(randomUUID()), { meta: { cwd: test.consumerWorkspace.path } })
  const open = vi.spyOn(test.ctx.storageDomain, 'open').mockRejectedValueOnce(new Error('storage failed'))
  await expect(service.authorize({
    sessionId: String(child.id), limitTokens: 1, coordinatorId: String(test.coordinator.session.id),
  })).rejects.toThrow(/storage failed|ENOENT/)
  open.mockRestore()
  const options = {
    sessionId: child.id, provider: 'test', model: 'test',
    messages: [{ role: 'user', content: [{ type: 'text', text: 'small' }] }],
  }
  for await (const _chunk of test.ctx.waterfall('llm/stream', options as never, () => (async function* () {
    yield { type: 'finish', reason: { kind: 'completed' } }
  })())) { /* consume */ }
})

it('applies the configured composition default envelope to an unenveloped Session', async () => {
  const test = await harness({ defaultHardTokenEnvelope: 100 })
  const child = await createTestSession(test.ctx, SessionId(randomUUID()), { meta: { cwd: test.consumerWorkspace.path } })
  const options = {
    sessionId: child.id, provider: 'test', model: 'test',
    messages: [{ role: 'user', content: [{ type: 'text', text: 'x'.repeat(2000) }] }],
  }
  await expect((async () => {
    for await (const _chunk of test.ctx.waterfall('llm/stream', options as never, () => (async function* () {})())) { /* consume */ }
  })()).rejects.toThrow(/cannot admit|reservation|envelope/)
  const stored = await readFile(join(
    test.root, 'storage', 'command_home_activity_expenditure_v2', 'envelopes', `${child.id}.json`,
  ), 'utf8')
  expect(JSON.parse(stored)).toMatchObject({ record: { limitTokens: 100 } })
})

it('keeps an explicit envelope ahead of the composition default', async () => {
  const test = await harness({ defaultHardTokenEnvelope: 10 })
  const service = test.ctx.get('sessionExpenditure') as {
    authorize: (request: { sessionId: string; limitTokens: number }) => Promise<void>
  } | undefined
  if (service === undefined) throw new Error('Expected the Session expenditure service')
  const child = await createTestSession(test.ctx, SessionId(randomUUID()), { meta: { cwd: test.consumerWorkspace.path } })
  await service.authorize({ sessionId: String(child.id), limitTokens: 10_000 })
  const options = {
    sessionId: child.id, provider: 'test', model: 'test',
    messages: [{ role: 'user', content: [{ type: 'text', text: 'x'.repeat(2000) }] }],
  }
  for await (const _chunk of test.ctx.waterfall('llm/stream', options as never, () => (async function* () {
    yield { type: 'finish', reason: { kind: 'completed' } }
  })())) { /* consume */ }
  const stored = await readFile(join(
    test.root, 'storage', 'command_home_activity_expenditure_v2', 'envelopes', `${child.id}.json`,
  ), 'utf8')
  expect(JSON.parse(stored)).toMatchObject({ record: { limitTokens: 10000 } })
})

it('stores an unsafe Session identity under a path-safe envelope key', async () => {
  const test = await harness()
  const service = test.ctx.get('sessionExpenditure') as {
    authorize: (request: { sessionId: string; limitTokens: number }) => Promise<void>
  } | undefined
  if (service === undefined) throw new Error('Expected the Session expenditure service')
  await service.authorize({ sessionId: 'unsafe.session', limitTokens: 1 })
  const key = `z${Buffer.from('unsafe.session', 'utf8').toString('base64url')}`
  const stored = await readFile(join(
    test.root, 'storage', 'command_home_activity_expenditure_v2', 'envelopes', `${key}.json`,
  ), 'utf8')
  expect(JSON.parse(stored)).toMatchObject({ record: { sessionId: 'unsafe.session' } })
})

it('reads legacy unsafe and encoded-looking Session keys without collision', async () => {
  const test = await harness()
  const path = join(test.root, 'storage', 'command_home_activity_expenditure.json')
  await mkdir(join(test.root, 'storage'), { recursive: true })
  const record = (sessionId: string, consumedTokens: number) => ({
    sessionId,
    responsibilityId: 'legacy',
    limitTokens: 100,
    consumedTokens,
    unknownUsage: false,
    exhausted: false,
    updatedAt: new Date().toISOString(),
  })
  await writeFile(path, JSON.stringify({
    unit: { name: 'command_home_activity_expenditure', version: 1 },
    global: null,
    tables: { envelopes: { 'a.b': record('a.b', 1), 'zYS5i': record('zYS5i', 2) } },
  }))
  const store = new ExpenditureEnvelopeStore(test.ctx)
  try {
    await expect(store.get('a.b')).resolves.toMatchObject({ sessionId: 'a.b', consumedTokens: 1 })
    await expect(store.get('zYS5i')).resolves.toMatchObject({ sessionId: 'zYS5i', consumedTokens: 2 })
  } finally {
    await store.close()
  }
})

it('refuses provider admission when no envelope is authorized and the composition requires one', async () => {
  const test = await harness()
  let invoked = 0
  const store = { get: async () => undefined, put: async () => undefined, delete: async () => undefined }
  const options = {
    sessionId: randomUUID(), provider: 'test', model: 'test',
    messages: [{ role: 'user', content: [{ type: 'text', text: 'x' }] }],
  }
  await expect((async () => {
    for await (const _chunk of governedExpenditureStream(
      test.ctx, options as never,
      () => { invoked += 1; return (async function* () {})() },
      new Map(), store as never, undefined, undefined, true,
    )) { /* consume */ }
  })()).rejects.toThrow(/No estimated-hard expenditure envelope/)
  expect(invoked).toBe(0)
})
it('does not resurrect stored authorization when the composition requires an explicit envelope', async () => {
  const test = await harness()
  let reads = 0
  const store = {
    get: async () => {
      reads += 1
      return {
        sessionId: 'session-test', responsibilityId: 'legacy', limitTokens: 600_000, consumedTokens: 100,
        unknownUsage: false, exhausted: false, updatedAt: new Date().toISOString(),
      }
    },
    put: async () => undefined,
    delete: async () => undefined,
  }
  const options = {
    sessionId: randomUUID(), provider: 'test', model: 'test',
    messages: [{ role: 'user', content: [{ type: 'text', text: 'small' }] }],
  }
  await expect((async () => {
    for await (const _chunk of governedExpenditureStream(
      test.ctx, options as never, () => (async function* () {})(),
      new Map(), store as never, undefined, undefined, true,
    )) { /* consume */ }
  })()).rejects.toThrow(/No estimated-hard expenditure envelope/)
  expect(reads).toBe(0)
})

it('provides session-carried authorization for ACP sessions', async () => {
  const test = await harness()
  registerDefaultExpenditureGovernance(test.ctx)
  type ExpenditureStatus = { limitTokens: number; consumedTokens: number; unknownUsage: boolean; exhausted: boolean }
  const service = test.ctx.get('defaultSessionExpenditure') as {
    authorize(sessionId: string, limitTokens: number): Promise<ExpenditureStatus>
    status(sessionId: string): Promise<ExpenditureStatus | undefined>
  }
  const sessionId = randomUUID()
  expect(await service.status(sessionId)).toBeUndefined()
  expect(await service.authorize(sessionId, 100)).toEqual({ limitTokens: 100, consumedTokens: 0, unknownUsage: false, exhausted: false })
  expect(await service.status(sessionId)).toEqual({ limitTokens: 100, consumedTokens: 0, unknownUsage: false, exhausted: false })
  expect(await service.authorize(sessionId, 200)).toEqual({ limitTokens: 200, consumedTokens: 0, unknownUsage: false, exhausted: false })
})

it('keeps a session-carried envelope ahead of a composition default', async () => {
  const test = await harness()
  const sessionId = randomUUID()
  const envelope = new ExpenditureEnvelope(500)
  const entries = new Map([[sessionId, { envelope, responsibilityId: '', sessionCarried: true }]])
  const store = { get: async () => undefined, put: async () => undefined, delete: async () => undefined }
  const options = {
    sessionId, provider: 'test', model: 'test',
    messages: [{ role: 'user', content: [{ type: 'text', text: 'small' }] }],
  }
  for await (const _chunk of governedExpenditureStream(
    test.ctx, options as never, () => (async function* () {})(),
    entries, store as never, undefined, 1000, false, true,
  )) { /* consume */ }
  expect(entries.get(sessionId)?.envelope.limitTokens).toBe(500)
})

it('restores a pending reservation as blocked and admits no provider call', async () => {
  const test = await harness()
  const sessionId = randomUUID()
  const record = {
    sessionId, responsibilityId: 'pending', limitTokens: 100, consumedTokens: 10,
    unknownUsage: false, exhausted: false, pendingReservation: true, updatedAt: new Date().toISOString(),
  }
  const store = { get: async () => record, put: async () => undefined, delete: async () => undefined }
  let invocations = 0
  const options = {
    sessionId, provider: 'test', model: 'test',
    messages: [{ role: 'user', content: [{ type: 'text', text: 'small' }] }],
  }
  await expect((async () => {
    for await (const _chunk of governedExpenditureStream(
      test.ctx, options as never, () => { invocations += 1; return (async function* () {})() },
      new Map(), store as never,
    )) { /* consume */ }
  })()).rejects.toThrow(/envelope/)
  expect(invocations).toBe(0)
})

it('keeps durable session-carried authorization source ahead of a process default', async () => {
  const test = await harness()
  const sessionId = randomUUID()
  const record = {
    sessionId, responsibilityId: 'pending', limitTokens: 500, consumedTokens: 0,
    unknownUsage: false, exhausted: false, sessionCarried: true, updatedAt: new Date().toISOString(),
  }
  const entries = new Map()
  const store = { get: async () => record, put: async () => undefined, delete: async () => undefined }
  const options = {
    sessionId, provider: 'test', model: 'test',
    messages: [{ role: 'user', content: [{ type: 'text', text: 'small' }] }],
  }
  for await (const _chunk of governedExpenditureStream(
    test.ctx, options as never, () => (async function* () {})(),
    entries, store as never, undefined, 1000, false, true,
  )) { /* consume */ }
  expect(entries.get(sessionId)?.envelope.limitTokens).toBe(500)
})

it('preserves settled consumption when a session-carried authorization replaces the limit', async () => {
  const test = await harness()
  registerDefaultExpenditureGovernance(test.ctx)
  const sessionId = randomUUID()
  const store = new ExpenditureEnvelopeStore(test.ctx)
  await store.put({
    sessionId, responsibilityId: 'pending', limitTokens: 100, consumedTokens: 50,
    unknownUsage: false, exhausted: false, updatedAt: new Date().toISOString(),
  })
  type ExpenditureStatus = { limitTokens: number; consumedTokens: number; unknownUsage: boolean; exhausted: boolean }
  const service = test.ctx.get('defaultSessionExpenditure') as {
    authorize(sessionId: string, limitTokens: number): Promise<ExpenditureStatus>
  }
  expect(await service.authorize(sessionId, 200)).toEqual({
    limitTokens: 200, consumedTokens: 50, unknownUsage: false, exhausted: false,
  })
})
