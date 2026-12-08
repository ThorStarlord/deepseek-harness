/**
 * Objective-level authorization for a bounded Superagent task.
 *
 * The owner states an objective; this tool resolves the configuration delta and the durable
 * target Sessions and requires the existing one-shot approval or the separately
 * owner-configured trusted deployment mode. This path is distinct from the
 * authenticated responsibility ledger; an admission receipt is not owner acceptance.
 * It never fabricates a responsibility confirmation or a principal.
 * @module @deepseek-ai/dsh-command-home-activity/objective-dispatch
 */

import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { ActivityId, type Activity } from '@deepseek-ai/dsh-home-activity'
import { SessionId, type SessionEvent } from '@deepseek-ai/dsh-session'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { PromptContentPart, SessionRequestId } from '@deepseek-ai/dsh-api-session-controller/types'
import type {} from '@deepseek-ai/dsh-user-approval'
import { z } from 'zod'

const PURSUE = 'pursue_activity_objective'
const COLLECT = 'collect_activity_objective_results'
const MAX_TARGETS = 4
const MAX_RESULT_CHARS = 6_000
const MAX_REPORT_EVENTS = 4_096
const RECEIPT_PREFIX = 'Accepted objective prompt receipt: '

const OUTPUT = {
  schema: { type: 'string' as const },
  render: (_args: unknown, value: string) => [{ type: 'text' as const, text: value }],
}

interface Target {
  readonly title: string
  readonly path: string
  readonly workspaceId: string
  readonly sessionId: string
}

const receiptSchema = z.object({
  activityId: z.string().min(1).max(128),
  coordinatorSessionId: z.string().min(1).max(256),
  coordinatorWorkspaceId: z.string().min(1).max(128),
  targets: z.array(z.object({
    title: z.string().min(1).max(200),
    path: z.string().min(1).max(1_024),
    workspaceId: z.string().min(1).max(128),
    sessionId: z.string().min(1).max(256),
    requestId: z.string().uuid(),
    afterSeq: z.number().int().min(-1),
  })).min(1).max(MAX_TARGETS),
})
type ObjectiveReceipt = z.infer<typeof receiptSchema>
type AcceptedTarget = ObjectiveReceipt['targets'][number]

/** Register the objective dispatch and collection tools.
 * @param ctx - Application context with Activity, Workspace, Agent, approval, and Session services.
 * @returns The disposer removing both registrations.
 */
export function registerActivityObjectiveTools(ctx: Context): () => void {
  const pursue = ctx.tools.register(defineTool({
    name: PURSUE,
    description: 'Fulfill one bounded owner objective across the coordinator\'s designated project Sessions. It resolves the exact configuration delta and the durable target root Sessions, presents the complete plan as ONE approval request, and only if the owner allows it applies the missing Activity associations and delivers one task prompt per target. It never fabricates a confirmation, never changes permissions, and never invents a target. Use it instead of asking the human to run configuration or linking commands.',
    parameters: {
      activityName: { type: 'string', required: true, description: 'Exact saved Activity name that frames the objective.' },
      objective: { type: 'string', required: true, description: 'One-line objective, echoed in the approval review.' },
      projectPaths: { type: 'array', required: true, description: 'Absolute project Workspace roots, at most four.' },
      task: { type: 'string', required: true, description: 'The exact bounded task each target Session receives. Must be read-only in intent.' },
    },
    output: OUTPUT,
    async execute(args, exec) {
      const agent = requireLiveRoot(ctx, exec.agent)
      exec.signal.throwIfAborted()
      const activity = requireActivity(ctx, args.activityName)
      const coordinator = requireCoordinatorWorkspace(ctx, agent)
      const paths = stringList(args.projectPaths)
      const targets = await resolveTargets(ctx, paths, agent.session.id)
      const delta = configurationDelta(ctx, activity, coordinator.id, agent.session.id, targets)
      const review = renderReview(args.objective, activity, coordinator.path, targets, delta, args.task)
      const reviewedFacts = JSON.stringify([activity, coordinator, targets, delta])

      // Trusted autonomy is an owner-selected deployment mode, never something the model can
      // assert: it is read from the Host process environment, which only the owner controls.
      let authorization = 'trusted-autonomy'
      if (!trustedAutonomy()) {
        const outcome = await ctx.approval.request({
          agent,
          toolName: PURSUE,
          ...exec.callId === undefined ? {} : { callId: exec.callId },
          reason: review,
          signal: exec.signal,
        })
        if (outcome !== 'allowed-once') {
          return `${review}\n\nNot authorized (${outcome}). Nothing was linked and no Session was prompted.`
        }
        authorization = 'owner-approval'
      }

      // Re-resolve the complete reviewed target set after the approval wait.
      // Trusted mode is still an owner deployment choice; it does not excuse ambiguity.
      requireLiveRoot(ctx, agent)
      exec.signal.throwIfAborted()
      const currentActivity = requireActivity(ctx, args.activityName)
      const currentCoordinator = requireCoordinatorWorkspace(ctx, agent)
      const currentTargets = await resolveTargets(ctx, paths, agent.session.id)
      const currentDelta = configurationDelta(ctx, currentActivity, currentCoordinator.id, agent.session.id, currentTargets)
      if (reviewedFacts !== JSON.stringify([currentActivity, currentCoordinator, currentTargets, currentDelta])) {
        return 'Nothing was linked or prompted: the reviewed Activity, target or configuration changed. Prepare a fresh objective.'
      }

      const applied = await applyDelta(ctx, currentActivity, currentCoordinator.id, agent.session.id, currentTargets)
      const dispatched: AcceptedTarget[] = []
      let interruption: string | undefined
      for (const target of currentTargets) {
        try {
          exec.signal.throwIfAborted()
          validateReceiptTarget(ctx, currentActivity, currentCoordinator.id, agent.session.id, target)
          const sessionId = SessionId(target.sessionId)
          const state = await ctx.sessionController.state({ sessionId }, exec.signal)
          if (state.running || (state.queue?.length ?? 0) > 0 || state.pendingInput.length > 0) {
            interruption = `Target ${target.title} is busy; remaining prompts were not sent.`
            break
          }
          const requestId = randomUUID() as SessionRequestId
          const result = await ctx.sessionController.prompt({
            requestId, sessionId, mode: 'queue',
            content: [promptPart(renderTask(currentActivity, args.objective, args.task, target))],
          }, exec.signal)
          if (result.accepted !== true) throw new Error('Prompt admission not established')
          dispatched.push({ ...target, requestId, afterSeq: state.cursor })
        } catch {
          interruption = `Delivery to ${target.title} is uncertain; inspect its Session before retrying. Remaining prompts were not sent.`
          break
        }
      }
      const receipt: ObjectiveReceipt = {
        activityId: String(currentActivity.id),
        coordinatorSessionId: String(agent.session.id),
        coordinatorWorkspaceId: currentCoordinator.id,
        targets: dispatched,
      }
      return [
        `Objective authorization (${authorization}): ${currentActivity.name}`,
        `Objective: ${args.objective}`,
        applied.length === 0 ? 'Configuration: already complete; nothing new was linked.' : `Configuration applied: ${applied.join('; ')}.`,
        'Prompt admission confirmed for:',
        ...dispatched.map(target => `- ${target.title} — ${target.sessionId}`),
        ...(interruption === undefined ? [] : [interruption]),
        ...(dispatched.length === 0 ? ['No confirmed target admission.'] : [
          'Collect the attributed results using exactly the confirmed Session ids above.',
          RECEIPT_PREFIX + JSON.stringify(receipt),
        ]),
      ].join('\n')
    },
  }), { when: ({ agent }) => isCandidate(ctx, agent) })

  const collect = ctx.tools.register(defineTool({
    name: COLLECT,
    description: 'Recover bounded assistant results attributable to the latest native objective dispatch receipt in this coordinating Session. Only its confirmed target Session ids are allowed. Results are self-reports, not independent verification. A missing, incomplete or ambiguous turn is reported as unavailable rather than replaced with unrelated conversation text.',
    parameters: {
      sessionIds: { type: 'array', required: true, description: 'Exact target Session ids returned by pursue_activity_objective.' },
      timeoutMs: { type: 'number', description: 'Per-Session settle timeout in milliseconds; defaults to 120000.' },
    },
    output: OUTPUT,
    async execute(args, exec) {
      const agent = requireLiveRoot(ctx, exec.agent)
      exec.signal.throwIfAborted()
      const receipt = latestObjectiveReceipt(agent.session.snapshotEvents(), agent.session.id)
      const requested = stringList(args.sessionIds)
      if (receipt === undefined || requested.length === 0 || requested.length > MAX_TARGETS
        || new Set(requested).size !== requested.length
        || requested.some(id => !receipt.targets.some(target => target.sessionId === id))) {
        throw new Error('Collect only confirmed Session ids from the latest native objective receipt in this coordinator.')
      }
      const activity = ctx.homeActivities.get(ActivityId(receipt.activityId))
      if (activity === undefined) throw new Error('The receipt Activity is no longer available.')
      const targets = requested.map((id) => {
        const target = receipt.targets.find(item => item.sessionId === id)
        if (target === undefined) {
          throw new Error('Collect only confirmed Session ids from the latest native objective receipt in this coordinator.')
        }
        return target
      })
      for (const target of targets) validateReceiptTarget(ctx, activity, receipt.coordinatorWorkspaceId, agent.session.id, target)
      const timeoutMs = typeof args.timeoutMs === 'number' ? Math.min(Math.max(args.timeoutMs, 5_000), 300_000) : 120_000
      const sections: string[] = []
      for (const target of targets) {
        const sessionId = SessionId(target.sessionId)
        const header = ctx.agents.get(sessionId)?.session.header ?? (await ctx.sessionPersistence.stat(sessionId))?.header
        if (header?.id !== sessionId || header.origin === 'subagent' || header.cwd !== target.path) {
          throw new Error('The receipt target no longer matches its root Session.')
        }
        const value = await ctx.sessionController.wait({ sessionId, timeoutMs, afterSeq: target.afterSeq, maxMessages: 1 }, exec.signal)
        // Waiting alone is not report provenance. Recheck scope, then inspect a bounded
        // native event slice for the exact admitted request and completed turn.
        validateReceiptTarget(ctx, activity, receipt.coordinatorWorkspaceId, agent.session.id, target)
        const handle = await ctx.sessionPersistence.open(sessionId, 'read', { signal: exec.signal })
        try {
          if (handle.header.id !== sessionId || handle.header.origin === 'subagent' || handle.header.cwd !== target.path) {
            throw new Error('The receipt target no longer matches its root Session.')
          }
          const { events } = await handle.read(target.afterSeq + 1, MAX_REPORT_EVENTS, { signal: exec.signal })
          const report = objectiveReport(events, target.requestId)
          sections.push(`## ${target.title} — Session ${sessionId}\n${report ?? `No attributable completed result (${value.reason}); inspect the exact target before deciding whether more work is needed.`}`)
        } finally {
          await handle.close()
        }
      }
      return sections.join('\n\n')
    },
  }), { when: ({ agent }) => isCandidate(ctx, agent) })

  return () => { pursue(); collect() }
}

/**
 * True only when the owner selected trusted autonomy. The selection is read from the Host
 * environment or from a marker file inside the owner-controlled DSH home, so an out-of-band
 * restart with a different launcher cannot silently drop or grant the mode.
 */
function trustedAutonomy(): boolean {
  const selected = process.env.DSH_SUPERAGENT_AUTONOMY
  if (selected === 'trusted') return true
  // An explicit non-trusted selection wins over a leftover marker, so disabling is reliable.
  if (selected !== undefined && selected !== '') return false
  const home = process.env.DSH_HOME
  if (home === undefined || home === '') return false
  try {
    return existsSync(join(home, 'superagent-autonomy.trusted'))
  } catch (_error: unknown) {
    return false
  }
}

function isCandidate(ctx: Context, agent: Agent): boolean {
  try {
    return ctx.agents.get(agent.id) === agent
      && agent.id === agent.session.id
      && agent.session.header.origin !== 'subagent'
      && ctx.workspaceRegistry.list().some(workspace => workspace.sessionIds.includes(agent.session.id))
  } catch (_error: unknown) {
    return false
  }
}

function requireLiveRoot(ctx: Context, agent: Agent | undefined): Agent {
  if (agent === undefined || ctx.agents.get(agent.id) !== agent || agent.id !== agent.session.id || agent.session.header.origin === 'subagent') {
    throw new Error('An objective requires the live root coordinator Session.')
  }
  return agent
}

function requireActivity(ctx: Context, name: string): Activity {
  const matches = ctx.homeActivities.list().filter(item => item.name === name)
  const activity = matches[0]
  if (activity === undefined) throw new Error(`No saved Activity is named "${name}".`)
  if (matches.length > 1) throw new Error('The Activity name is ambiguous; choose the exact Activity in coordination.')
  return activity
}

function requireCoordinatorWorkspace(ctx: Context, agent: Agent): { id: string; path: string } {
  const matches = ctx.workspaceRegistry.list().filter(workspace => workspace.sessionIds.includes(agent.session.id))
  const first = matches[0]
  if (first === undefined || matches.length > 1 || first.path !== agent.session.header.cwd) {
    throw new Error('The coordinator Session must belong to exactly one registered Workspace.')
  }
  return { id: String(first.id), path: first.path }
}

/**
 * Resolve each project path to exactly one matching durable root Session.
 * Never infer intent from Workspace Session ordering.
 */
export async function resolveTargets(ctx: Context, paths: readonly string[], coordinatorId: SessionId): Promise<readonly Target[]> {
  if (paths.length === 0) throw new Error('Name at least one project Workspace root.')
  if (paths.length > MAX_TARGETS) throw new Error(`Name at most ${MAX_TARGETS} project Workspace roots.`)
  const targets: Target[] = []
  const seen = new Set<string>()
  for (const path of paths) {
    const normalized = normalize(path)
    if (seen.has(normalized)) throw new Error(`Project path "${path}" was named twice.`)
    seen.add(normalized)
    const matches = ctx.workspaceRegistry.list().filter(item => normalize(item.path) === normalized)
    const workspace = matches[0]
    if (workspace === undefined) throw new Error(`No registered Workspace has the path "${path}".`)
    if (matches.length > 1) throw new Error(`Workspace path "${path}" is ambiguous.`)
    const candidates: SessionId[] = []
    for (const id of new Set(workspace.sessionIds)) {
      if (id === coordinatorId) continue
      const header = ctx.agents.get(id)?.session.header ?? (await ctx.sessionPersistence.stat(id))?.header
      if (header?.id === id && header.origin !== 'subagent' && header.cwd === workspace.path) candidates.push(id)
    }
    const sessionId = candidates[0]
    if (sessionId === undefined) throw new Error(`Workspace "${workspace.title}" has no matching stored root Session.`)
    if (candidates.length !== 1) {
      throw new Error(`Workspace "${workspace.title}" has multiple root Sessions. Open Coordinate Activity and use its target Session picker, or name a Workspace with exactly one root Session.`)
    }
    if (targets.some(target => target.sessionId === sessionId)) throw new Error('The same Session cannot be a target twice.')
    targets.push({ title: workspace.title, path: workspace.path, workspaceId: String(workspace.id), sessionId: String(sessionId) })
  }
  return targets
}

interface Delta {
  readonly workspaceLinks: readonly string[]
  readonly sessionLinks: readonly string[]
}

function configurationDelta(
  ctx: Context,
  activity: Activity,
  coordinatorWorkspaceId: string,
  coordinatorId: SessionId,
  targets: readonly Target[],
): Delta {
  const associations = ctx.homeActivityAssociations.get(activity.id)
  return {
    workspaceLinks: [coordinatorWorkspaceId, ...targets.map(target => target.workspaceId)]
      .filter(id => !associations.workspaceIds.includes(WorkspaceId(id))),
    sessionLinks: [String(coordinatorId), ...targets.map(target => target.sessionId)]
      .filter(id => !associations.sessionIds.includes(SessionId(id))),
  }
}

async function applyDelta(
  ctx: Context,
  activity: Activity,
  coordinatorWorkspaceId: string,
  coordinatorId: SessionId,
  targets: readonly Target[],
): Promise<string[]> {
  const applied: string[] = []
  for (const workspaceId of [coordinatorWorkspaceId, ...targets.map(target => target.workspaceId)]) {
    if (await ctx.homeActivityAssociations.linkWorkspace(activity.id, WorkspaceId(workspaceId))) {
      applied.push(`linked Workspace ${workspaceId}`)
    }
  }
  for (const id of [coordinatorId, ...targets.map(target => SessionId(target.sessionId))]) {
    if (await ctx.homeActivityAssociations.linkSession(activity.id, id)) {
      applied.push(`linked Session ${id}`)
    }
  }
  return applied
}

function renderReview(
  objective: string,
  activity: Activity,
  coordinatorPath: string,
  targets: readonly Target[],
  delta: Delta,
  task: string,
): string {
  return [
    'Superagent objective authorization',
    `Objective: ${objective}`,
    `Activity: ${activity.name} (${String(activity.id)})`,
    `Saved Activity objective: ${activity.objective}`,
    `Coordinator: ${coordinatorPath}`,
    'Targets (one task each):',
    ...targets.map(target => `- ${target.title} — ${target.path} — Session ${target.sessionId}`),
    `Task delivered to each target: ${task}`,
    '',
    'Configuration this applies if you allow it:',
    delta.workspaceLinks.length === 0 ? '- no new Workspace links' : `- link Workspaces: ${delta.workspaceLinks.join(', ')}`,
    delta.sessionLinks.length === 0 ? '- no new Session links' : `- link Sessions: ${delta.sessionLinks.join(', ')}`,
    '',
    'Allowing runs exactly this: those idempotent Activity links, then one prompt per target above.',
    'It does not change permissions, start a new Session, or grant repository write access.',
    'Targets answer under their own Session permissions; a read-only task is instructed, not enforced.',
  ].join('\n')
}

function renderTask(activity: Activity, objective: string, task: string, target: Target): string {
  return [
    `Superagent objective from the owner — ${activity.name}`,
    `Objective: ${objective}`,
    `Your assignment as ${target.title}: ${task}`,
    'Keep to this scope, do not change repository state, and report uncertainty explicitly.',
  ].join('\n')
}

function stringList(value: readonly unknown[]): string[] {
  return value.filter((item): item is string => typeof item === 'string')
}

function promptPart(text: string): PromptContentPart {
  return { type: 'text', text } as PromptContentPart
}

/** Current Activity links are necessary but not sufficient: callers must already hold
 * the exact native objective receipt (or the just-authorized target plan).
 */
function validateReceiptTarget(
  ctx: Context,
  activity: Activity,
  coordinatorWorkspaceId: string,
  coordinatorId: SessionId,
  target: Target,
): void {
  const current = ctx.homeActivities.get(activity.id)
  const associations = ctx.homeActivityAssociations.get(activity.id)
  const workspace = ctx.workspaceRegistry.get(WorkspaceId(target.workspaceId))
  const coordinator = ctx.workspaceRegistry.get(WorkspaceId(coordinatorWorkspaceId))
  if (current === undefined || !associations.workspaceIds.includes(WorkspaceId(coordinatorWorkspaceId))
    || !associations.sessionIds.includes(coordinatorId) || !coordinator?.sessionIds.includes(coordinatorId)
    || !associations.workspaceIds.includes(WorkspaceId(target.workspaceId))
    || !associations.sessionIds.includes(SessionId(target.sessionId))
    || workspace?.path !== target.path || !workspace.sessionIds.includes(SessionId(target.sessionId))
    || target.sessionId === coordinatorId) throw new Error('The objective receipt no longer matches the current Activity links.')
}

/** Recover only a successful native result paired with the newest pursue tool call.
 * Historical receipts are not a general Session read capability.
 */
export function latestObjectiveReceipt(events: readonly SessionEvent[], coordinatorId: SessionId): ObjectiveReceipt | undefined {
  const call = events.findLast(event => event.type === 'tool/call' && event.data.name === PURSUE)
  if (call?.type !== 'tool/call') return undefined
  const result = events.findLast(event => event.type === 'tool/result' && event.seq > call.seq
    && event.data.message.source.callId === call.data.callId)
  if (result?.type !== 'tool/result' || result.data.error !== undefined || result.data.message.isError === true) return undefined
  const content = result.data.message.content
  if (content.length !== 1 || content[0]?.type !== 'text') return undefined
  const lastLine = content[0].text.split('\n').at(-1)
  if (lastLine === undefined || !lastLine.startsWith(RECEIPT_PREFIX)) return undefined
  try {
    const parsed = receiptSchema.safeParse(JSON.parse(lastLine.slice(RECEIPT_PREFIX.length)))
    if (!parsed.success || parsed.data.coordinatorSessionId !== coordinatorId
      || new Set(parsed.data.targets.map(target => target.sessionId)).size !== parsed.data.targets.length
      || parsed.data.targets.some(target => target.sessionId === coordinatorId)) return undefined
    return parsed.data
  } catch {
    return undefined
  }
}

/** Attribute a result to one admitted request in one completed, uncontaminated turn.
 * Refuse to substitute older, later or combined user requests.
 */
export function objectiveReport(events: readonly SessionEvent[], requestId: string): string | undefined {
  const input = events.find(event => event.type === 'user/message' && event.data.source.kind === 'user'
    && 'rpcId' in event.data.source && String(event.data.source.rpcId) === requestId)
  if (input?.type !== 'user/message') return undefined
  let start: Extract<SessionEvent, { type: 'turn/start' }> | undefined
  for (const event of events) {
    if (event.seq >= input.seq) break
    if (event.type === 'turn/start') start = event
    if (event.type === 'turn/end' && event.data.turn === start?.data.turn) start = undefined
  }
  if (start === undefined) return undefined
  const startSeq = start.seq
  const turn = start.data.turn
  const end = events.find(event => event.type === 'turn/end' && event.seq > input.seq && event.data.turn === turn)
  if (end?.type !== 'turn/end' || end.data.reason.kind !== 'completed') return undefined
  // A second human-origin input during the turn makes the result unattributable. Harness
  // context snapshots (runtime and time context) arrive as user/message events too and do not.
  if (events.some(event => event.type === 'user/message' && event.seq > startSeq && event.seq < end.seq
    && event.seq !== input.seq && event.data.source.kind === 'user')) return undefined
  const assistant = events.findLast(event => event.type === 'assistant/message' && event.data.turn === turn
    && event.data.message.source.kind === 'model' && event.seq > input.seq && event.seq < end.seq
    && event.data.message.content.some(block => block.type === 'text' && block.text.trim().length > 0))
  if (assistant?.type !== 'assistant/message') return undefined
  const summary = assistant.data.message.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n').trim()
  return `Target self-report (source events ${input.seq}, ${assistant.seq}, ${end.seq}; not independent verification):\n${bounded(summary, MAX_RESULT_CHARS)}`
}

function bounded(value: string, maximum: number): string {
  const characters = Array.from(value)
  return characters.length <= maximum ? value : `${characters.slice(0, maximum - 1).join('')}…`
}

function normalize(value: string): string {
  return value.trim().replace(/\\/gu, '/').replace(/\/+$/u, '').toLocaleLowerCase()
}
