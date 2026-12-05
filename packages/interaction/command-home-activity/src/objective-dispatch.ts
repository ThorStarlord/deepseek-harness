/**
 * Objective-level authorization for a bounded Superagent task.
 *
 * The owner states an objective; this tool resolves the configuration delta and the durable
 * target Sessions, presents the whole bounded plan as ONE approval, and only on
 * `allowed-once` applies the missing associations and delivers one task prompt per target.
 * Nothing here fabricates a confirmation or a principal: the durable authority record is the
 * approval audit pair the approval service already appends to this Session's log.
 * @module @deepseek-ai/dsh-command-home-activity/objective-dispatch
 */

import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { Activity } from '@deepseek-ai/dsh-home-activity'
import { SessionId } from '@deepseek-ai/dsh-session'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { PromptContentPart, SessionRequestId } from '@deepseek-ai/dsh-api-session-controller/types'
import type {} from '@deepseek-ai/dsh-user-approval'

const PURSUE = 'pursue_activity_objective'
const COLLECT = 'collect_activity_objective_results'
const MAX_TARGETS = 4
const MAX_RESULT_CHARS = 6_000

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
      const targets = await resolveTargets(ctx, stringList(args.projectPaths))
      const delta = configurationDelta(ctx, activity, coordinator.id, targets)
      const review = renderReview(args.objective, activity, coordinator.path, targets, delta, args.task)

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

      const applied = await applyDelta(ctx, activity, coordinator.id, targets)
      const dispatched: Target[] = []
      for (const target of targets) {
        await ctx.sessionController.prompt({
          requestId: randomUUID() as SessionRequestId,
          sessionId: SessionId(target.sessionId),
          mode: 'queue',
          content: [promptPart(renderTask(activity, args.objective, args.task, target))],
        }, exec.signal)
        dispatched.push(target)
      }
      return [
        `Authorized and dispatched (${authorization}): ${activity.name}`,
        `Objective: ${args.objective}`,
        applied.length === 0 ? 'Configuration: already complete; nothing new was linked.' : `Configuration applied: ${applied.join('; ')}.`,
        'Dispatched to:',
        ...dispatched.map(target => `- ${target.title} — ${target.sessionId}`),
        '',
        'Collect the reports with collect_activity_objective_results using exactly these Session ids:',
        ...dispatched.map(target => `- ${target.sessionId}`),
      ].join('\n')
    },
  }), { when: ({ agent }) => isCandidate(ctx, agent) })

  const collect = ctx.tools.register(defineTool({
    name: COLLECT,
    description: 'Recover the bounded assistant results from the target Sessions an authorized objective dispatched to. Read-only: it waits for each Session to settle and returns a bounded extract of its assistant output, so the coordinator can compare findings without the human copying reports.',
    parameters: {
      sessionIds: { type: 'array', required: true, description: 'Exact target Session ids returned by pursue_activity_objective.' },
      timeoutMs: { type: 'number', description: 'Per-Session settle timeout in milliseconds; defaults to 120000.' },
    },
    output: OUTPUT,
    async execute(args, exec) {
      requireLiveRoot(ctx, exec.agent)
      exec.signal.throwIfAborted()
      const timeoutMs = typeof args.timeoutMs === 'number' ? Math.min(Math.max(args.timeoutMs, 5_000), 300_000) : 120_000
      const sections: string[] = []
      for (const raw of stringList(args.sessionIds).slice(0, MAX_TARGETS)) {
        const sessionId = SessionId(raw)
        const value = await ctx.sessionController.wait({ sessionId, timeoutMs, maxMessages: 8 }, exec.signal)
        const reason = (value as { reason?: string }).reason ?? 'unknown'
        sections.push(`## ${String(sessionId)} — ${reason}\n${bounded(extractText(value, reason), MAX_RESULT_CHARS)}`)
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
  const activity = ctx.homeActivities.list().find(item => item.name === name)
  if (activity === undefined) throw new Error(`No saved Activity is named "${name}".`)
  return activity
}

function requireCoordinatorWorkspace(ctx: Context, agent: Agent): { id: string; path: string } {
  const matches = ctx.workspaceRegistry.list().filter(workspace => workspace.sessionIds.includes(agent.session.id))
  const first = matches[0]
  if (first === undefined || matches.length > 1) {
    throw new Error('The coordinator Session must belong to exactly one registered Workspace.')
  }
  return { id: String(first.id), path: first.path }
}

/**
 * Resolve each project path to its durable root Session. A target is only usable when it is a
 * loaded root Agent: dispatching to a dead identity would be a false claim of delivery.
 */
async function resolveTargets(ctx: Context, paths: readonly string[]): Promise<readonly Target[]> {
  if (paths.length === 0) throw new Error('Name at least one project Workspace root.')
  if (paths.length > MAX_TARGETS) throw new Error(`Name at most ${MAX_TARGETS} project Workspace roots.`)
  const targets: Target[] = []
  const seen = new Set<string>()
  for (const path of paths) {
    const normalized = normalize(path)
    if (seen.has(normalized)) throw new Error(`Project path "${path}" was named twice.`)
    seen.add(normalized)
    const workspace = ctx.workspaceRegistry.list().find(item => normalize(item.path) === normalized)
    if (workspace === undefined) throw new Error(`No registered Workspace has the path "${path}".`)
    const sessionId = workspace.sessionIds[0]
    if (sessionId === undefined) throw new Error(`Workspace "${workspace.title}" has no stored Session to address.`)
    const live = ctx.agents.get(SessionId(String(sessionId)))
    if (live !== undefined && live.session.header.origin === 'subagent') {
      throw new Error(`Workspace "${workspace.title}" points at a child Session, not a durable root Session.`)
    }
    // A stored root Session is a legitimate target even when no Agent is loaded: the prompt
    // path resumes it, so trusted autonomy needs no manual "open each Session first" step.
    if (live === undefined && await ctx.sessionPersistence.stat(SessionId(String(sessionId))) === undefined) {
      throw new Error(`Workspace "${workspace.title}" has no stored root Session to address.`)
    }
    targets.push({ title: workspace.title, path: workspace.path, workspaceId: String(workspace.id), sessionId: String(sessionId) })
  }
  return targets
}

interface Delta {
  readonly workspaceLinks: readonly string[]
  readonly sessionLinks: readonly string[]
}

function configurationDelta(ctx: Context, activity: Activity, coordinatorWorkspaceId: string, targets: readonly Target[]): Delta {
  const associations = ctx.homeActivityAssociations.get(activity.id)
  return {
    workspaceLinks: [coordinatorWorkspaceId, ...targets.map(target => target.workspaceId)]
      .filter(id => !associations.workspaceIds.includes(WorkspaceId(id))),
    sessionLinks: targets.map(target => target.sessionId)
      .filter(id => !associations.sessionIds.includes(SessionId(id))),
  }
}

async function applyDelta(ctx: Context, activity: Activity, coordinatorWorkspaceId: string, targets: readonly Target[]): Promise<string[]> {
  const applied: string[] = []
  for (const workspaceId of [coordinatorWorkspaceId, ...targets.map(target => target.workspaceId)]) {
    if (await ctx.homeActivityAssociations.linkWorkspace(activity.id, WorkspaceId(workspaceId))) {
      applied.push(`linked Workspace ${workspaceId}`)
    }
  }
  for (const target of targets) {
    if (await ctx.homeActivityAssociations.linkSession(activity.id, SessionId(target.sessionId))) {
      applied.push(`linked Session ${target.sessionId}`)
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

/** Collect assistant-authored text from a wait payload, in transcript order. */
function extractText(value: unknown, reason: string): string {
  const collected: string[] = []
  const walk = (node: unknown): void => {
    if (collected.length >= 8 || node === null || typeof node !== 'object') return
    if (Array.isArray(node)) { for (const item of node) walk(item); return }
    const record = node as Record<string, unknown>
    if (record.type === 'text' && typeof record.text === 'string' && record.text.trim() !== '') {
      collected.push(record.text)
      return
    }
    for (const key of ['records', 'output', 'event', 'data', 'message', 'content']) {
      if (key in record) walk(record[key])
    }
  }
  walk(value)
  const unique = [...new Set(collected)]
  if (unique.length > 0) return unique.join('\n\n')
  return `(no assistant text; target is ${reason === 'idle' ? 'idle without a new reply' : reason})`
}

function bounded(value: string, maximum: number): string {
  const characters = Array.from(value)
  return characters.length <= maximum ? value : `${characters.slice(0, maximum - 1).join('')}…`
}

function normalize(value: string): string {
  return value.trim().replace(/\\/gu, '/').replace(/\/+$/u, '').toLocaleLowerCase()
}
