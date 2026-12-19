/**
 * Read-only recovery view of the durable responsibilities a coordinator recorded.
 *
 * Authority: the same coordinator context the responsibility write path requires — the live root
 * Session and one of its own Workspaces are both linked to the Activity. It reads the append-only
 * ledger this Harness already stores and the current Workspace registry, and it returns only the
 * responsibilities whose proposal this Session itself recorded. Other coordinators' entries are
 * counted, never quoted. It never reads Session content, never returns a report body, and never
 * changes a fact, a link, or an authority.
 *
 * It exists because a coordinator could not otherwise tell an authorized-but-unsent prompt from an
 * interrupted one, and re-dispatching is the failure that duplicates work.
 * @module @deepseek-ai/dsh-command-home-activity/coordination-responsibilities
 */

import type { Context } from '@deepseek-ai/cordis'
import { registerAgentScopedTool } from './agent-tool-visibility.ts'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { Activity } from '@deepseek-ai/dsh-home-activity'
import type { HomeActivityAssociations } from '@deepseek-ai/dsh-home-activity/associations'
import type { ActivityResponsibilityHistory } from '@deepseek-ai/dsh-home-activity/responsibility-types'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace'

const TOOL_NAME = 'list_activity_responsibilities'

/** Hard caps that keep one recovery view bounded regardless of ledger size. */
const MAX_RESPONSIBILITIES = 12
const DEFAULT_RESPONSIBILITIES = 6
const MAX_TASK_CODE_UNITS = 320
const MAX_BODY_CODE_UNITS = 8_000

const OUTPUT = {
  schema: { type: 'string' as const },
  render: (_args: unknown, value: string) => [{ type: 'text' as const, text: value }],
}

/** Recovery classification derived only from append-only fact kinds and their recorded outcomes. */
type ResponsibilityState =
  | 'proposed-not-authorized'
  | 'authorized-not-dispatched'
  | 'dispatch-uncertain'
  | 'admission-refused'
  | 'admitted-awaiting-report'
  | 'reported'

/** Register the coordinator's read-only responsibility recovery view.
 * @param ctx - Application context with Activity, association, responsibility, Workspace, and Agent services.
 * @returns The tool-registration disposer.
 */
export function registerActivityCoordinationResponsibilitiesTool(ctx: Context): () => void {
  return registerAgentScopedTool(ctx, defineTool({
    name: TOOL_NAME,
    description: 'List the durable responsibilities this coordinating Session itself recorded for a saved Activity, newest first, with the exact fact history state of each. Use it after an interrupted dispatch to tell an authorized-but-unsent prompt from an uncertain one before deciding anything, and instead of re-dispatching to find out. Read-only: it returns no Session content, no report body, and no other coordinator\'s responsibility, and it never dispatches, records, or changes a responsibility. Collect report text with collect_activity_objective_results.',
    parameters: {
      activityName: { type: 'string', required: true, description: 'Exact saved Activity name this Session coordinates.' },
      limit: { type: 'number', description: `How many responsibilities to show, newest first; 1 to ${MAX_RESPONSIBILITIES}, defaults to ${DEFAULT_RESPONSIBILITIES}.` },
    },
    output: OUTPUT,
    execute(args, exec) {
      const agent = exec.agent
      if (agent === undefined || !isCoordinatingRootAgent(ctx, agent)) {
        throw new Error('Responsibility recovery requires the live coordinating root DSH Agent.')
      }
      exec.signal.throwIfAborted()
      const activity = requireCoordinatedActivity(ctx, agent.session.id, args.activityName)
      const limit = boundedLimit(args.limit)
      const recorded = ctx.homeActivityResponsibilities.list(activity.id)
      const own = recorded.filter(history => history.proposal.source.sessionId === agent.session.id)
      return Promise.resolve(render(activity, own, recorded.length - own.length, limit, ctx))
    },
  }), ({ agent }) => coordinatesSavedActivity(ctx, agent))
}

/** Decide the tool's availability without reading Session logs or failing step preparation. */
function coordinatesSavedActivity(ctx: Context, agent: Agent): boolean {
  try {
    if (!isCoordinatingRootAgent(ctx, agent)) return false
    const workspaceIds = callerWorkspaceIds(ctx, agent.session.id)
    if (workspaceIds.length === 0) return false
    return ctx.homeActivities.list().some((activity) => {
      const associations = ctx.homeActivityAssociations.get(activity.id)
      return associations.sessionIds.includes(agent.session.id)
        && workspaceIds.some(workspaceId => associations.workspaceIds.includes(workspaceId))
    })
  } catch (_error: unknown) {
    // Unreadable association or ledger storage hides the tool instead of failing the step.
    return false
  }
}

function isCoordinatingRootAgent(ctx: Context, agent: Agent): boolean {
  return ctx.agents.get(agent.id) === agent
    && agent.id === agent.session.id
    && agent.session.header.origin !== 'subagent'
}

function callerWorkspaceIds(ctx: Context, sessionId: SessionId): readonly WorkspaceId[] {
  return ctx.workspaceRegistry.list()
    .filter(workspace => workspace.sessionIds.includes(sessionId))
    .map(workspace => workspace.id)
}

/** Resolve the named Activity only when this Session genuinely coordinates it. */
function requireCoordinatedActivity(ctx: Context, sessionId: SessionId, name: string): Activity {
  const workspaceIds = callerWorkspaceIds(ctx, sessionId)
  const matches = ctx.homeActivities.list().filter(activity => activity.name === name)
  const activity = matches[0]
  if (activity === undefined) throw new Error(`No saved Activity is named "${name}".`)
  if (matches.length > 1) throw new Error('The Activity name is ambiguous; choose the exact Activity in coordination.')
  const associations: HomeActivityAssociations = ctx.homeActivityAssociations.get(activity.id)
  if (!associations.sessionIds.includes(sessionId)
    || !workspaceIds.some(workspaceId => associations.workspaceIds.includes(workspaceId))) {
    throw new Error(`This Session does not coordinate "${name}". Link this Session and one of its Workspaces to the Activity first.`)
  }
  return activity
}

function boundedLimit(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return DEFAULT_RESPONSIBILITIES
  return Math.min(Math.max(Math.trunc(value), 1), MAX_RESPONSIBILITIES)
}

/** Classify one history without inferring anything the facts do not record. */
function stateOf(history: ActivityResponsibilityHistory): ResponsibilityState {
  const kinds = new Set(history.facts.map(fact => fact.kind))
  const settled = history.facts.filter(fact => fact.kind === 'dispatch-settled').at(-1)
  if (!kinds.has('dispatch-attempted')) {
    return kinds.has('confirmed') ? 'authorized-not-dispatched' : 'proposed-not-authorized'
  }
  if (settled === undefined || settled.kind !== 'dispatch-settled') return 'dispatch-uncertain'
  if (settled.outcome === 'not-admitted') return 'admission-refused'
  if (settled.outcome === 'uncertain') return 'dispatch-uncertain'
  return kinds.has('reported') ? 'reported' : 'admitted-awaiting-report'
}

const GUIDANCE: Readonly<Record<ResponsibilityState, string>> = {
  'proposed-not-authorized': 'Recorded as a recommendation only; nothing was authorized or sent.',
  'authorized-not-dispatched': 'Authorized but no dispatch attempt is recorded; nothing was sent.',
  'dispatch-uncertain': 'A dispatch attempt is recorded with no settled admission, or the attempt settled uncertain. Do not dispatch again: confirm the target state with the owner and reconcile it in Coordinate Activity.',
  'admission-refused': 'The prompt route did not admit the prompt; no target work started.',
  'admitted-awaiting-report': 'The target accepted the prompt and no attributed report is recorded yet. Collect it rather than dispatching again.',
  reported: 'An attributed report is recorded; collect it to read the report text.',
}

/** Responsibilities this Session recorded, newest first; ties keep the later append first. */
function newestFirst(histories: readonly ActivityResponsibilityHistory[]): ActivityResponsibilityHistory[] {
  return [...histories].reverse().sort((left, right) => {
    if (left.proposal.recordedAt === right.proposal.recordedAt) return 0
    return left.proposal.recordedAt < right.proposal.recordedAt ? 1 : -1
  })
}

function render(
  activity: Activity,
  own: readonly ActivityResponsibilityHistory[],
  others: number,
  limit: number,
  ctx: Context,
): string {
  const ordered = newestFirst(own)
  const shown = ordered.slice(0, limit)
  const lines: string[] = [
    `Activity responsibilities recorded by this Session — ${bounded(activity.name, 200)}`,
    `Activity ID: ${String(activity.id)}`,
    `${own.length} recorded by this Session; newest first. Report text is not included here.`,
  ]
  if (others > 0) {
    lines.push(others === 1
      ? '1 responsibility recorded by another coordinator is not shown here; it is visible in Coordinate Activity.'
      : `${others} responsibilities recorded by other coordinators are not shown here; they are visible in Coordinate Activity.`)
  }
  lines.push('')
  if (shown.length === 0) {
    lines.push(own.length === 0 && others > 0
      ? 'This Session has recorded no responsibility in this Activity.'
      : 'No responsibility recorded by this Session exists for this Activity yet.')
  }
  const titleCounts = linkedTitleCounts(ctx, activity.id)
  const body: string[] = []
  let truncated = false
  for (const history of shown) {
    const section = renderResponsibility(history, titleCounts, ctx)
    if (body.join('\n').length + section.length > MAX_BODY_CODE_UNITS) {
      truncated = true
      break
    }
    body.push(section)
  }
  lines.push(...body)
  const omitted = ordered.length - body.length
  if (truncated || omitted > 0) {
    lines.push(`- ${Math.max(omitted, 1)} older recorded responsibilit${Math.max(omitted, 1) === 1 ? 'y is' : 'ies are'} not shown.`)
  }
  lines.push(
    '',
    'States: dispatch-uncertain means settlement is unknown. Never repeat such a dispatch; the owner reconciles it in Coordinate Activity. admitted-awaiting-report means collect, not dispatch.',
  )
  return lines.join('\n')
}

/** Titles of the Workspaces currently linked to the Activity, for disambiguating a shared title. */
function linkedTitleCounts(ctx: Context, activityId: Activity['id']): Map<string, number> {
  const counts = new Map<string, number>()
  const associations = ctx.homeActivityAssociations.get(activityId)
  for (const workspaceId of associations.workspaceIds) {
    const title = ctx.workspaceRegistry.get(workspaceId)?.title
    if (title === undefined) continue
    counts.set(title, (counts.get(title) ?? 0) + 1)
  }
  return counts
}

function renderResponsibility(
  history: ActivityResponsibilityHistory,
  titleCounts: ReadonlyMap<string, number>,
  ctx: Context,
): string {
  const state = stateOf(history)
  const target = history.proposal.proposal.target
  const workspace = ctx.workspaceRegistry.get(target.workspaceId)
  const label = workspace === undefined
    ? 'unknown Workspace'
    : (titleCounts.get(workspace.title) ?? 0) > 1
      ? `${bounded(workspace.title, 200)} — ${bounded(workspace.path, 400)}`
      : bounded(workspace.title, 200)
  const facts = history.facts.map(fact => fact.kind).join(' → ')
  const settled = history.facts.filter(fact => fact.kind === 'dispatch-settled').at(-1)
  const reported = history.facts.filter(fact => fact.kind === 'reported').at(-1)
  const progress = ctx.homeActivityResponsibilities.listTargetStatusReports(history.activityId, history.id)
  return [
    `- ${String(history.id).slice(0, 8)} · ${label} · ${state}`,
    `  task: ${bounded(history.proposal.proposal.task, MAX_TASK_CODE_UNITS)}`,
    `  facts: ${facts}`,
    ...(settled?.kind === 'dispatch-settled' ? [`  admission: ${settled.outcome}${settled.diagnostic === undefined ? '' : ` (${settled.diagnostic})`}`] : []),
    ...(reported?.kind === 'reported'
      ? [`  report: recorded from source events ${reported.sourceEventSeqs.join(', ')}`]
      : []),
    ...(progress.length === 0 ? [] : [`  target progress reports: ${progress.length}`]),
    `  ${GUIDANCE[state]}`,
  ].join('\n')
}

/** Trim one model-visible field to a bounded length without splitting a surrogate pair. */
function bounded(value: string, maximum: number): string {
  const characters = Array.from(value)
  return characters.length <= maximum ? value : `${characters.slice(0, maximum - 1).join('')}…`
}
