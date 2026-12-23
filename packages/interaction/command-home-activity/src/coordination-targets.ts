/**
 * Read-only discovery of the saved Activities a coordinating root Session is linked to.
 *
 * Authority: the tool is available only to a live root Session that the owner placed in an
 * Activity together with one of that Session's own Workspaces — the same coordinator context
 * the write path (`propose`) already requires. An Activity link alone grants nothing: this
 * module reads existing Activity configuration, registered Workspace metadata, and Session
 * liveness only. It never reads Session content, never resolves a Session log, and never adds a
 * resource the owner did not already register and link. What it prints is the same coordination
 * context the owner sees in `/coordinate`.
 * @module @deepseek-ai/dsh-command-home-activity/coordination-targets
 */

import type { Context } from '@deepseek-ai/cordis'
import { registerAgentScopedTool } from './agent-tool-visibility.ts'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { Activity } from '@deepseek-ai/dsh-home-activity'
import type { HomeActivityAssociations } from '@deepseek-ai/dsh-home-activity/associations'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace'

const TOOL_NAME = 'list_activity_targets'

/** Hard caps that keep one discovery result bounded regardless of how many links exist. */
const MAX_ACTIVITIES = 5
const MAX_TARGETS_PER_ACTIVITY = 12
const MAX_OBJECTIVE_CODE_UNITS = 600
const MAX_SCOPE_ITEMS = 8
const MAX_SCOPE_STATEMENT_CODE_UNITS = 200
const MAX_BODY_CODE_UNITS = 6_000

const OUTPUT = {
  schema: { type: 'string' as const },
  render: (_args: unknown, value: string) => [{ type: 'text' as const, text: value }],
}

/** One linked root Session target, named by the Workspace the human selected. */
interface ActivityTarget {
  readonly workspaceTitle: string
  readonly workspacePath: string
  readonly loaded: boolean
}

/** One coordinated Activity and the root Sessions a responsibility could target. */
interface CoordinatedActivity {
  readonly activity: Activity
  readonly targets: readonly ActivityTarget[]
}

/** Register the Activity target inventory tool. It is visible only to a live root Session that coordinates a saved Activity.
 * @param ctx - Application context with Activity, association, Workspace, and Agent services.
 * @returns The tool-registration disposer.
 */
export function registerActivityCoordinationTargetsTool(ctx: Context): () => void {
  return registerAgentScopedTool(ctx, defineTool({
    name: TOOL_NAME,
    description: 'List the saved Activities this Session coordinates and the existing independent root Sessions linked to each Activity through one of its Workspaces. Call it before preparing a responsibility for an existing Session, and instead of spawning a child agent when the human names an existing Session. Read-only: it never starts, resumes, or messages a Session, names each target by Workspace title instead of identities, and reads no Session content.',
    parameters: {},
    output: OUTPUT,
    execute(_args, exec) {
      const agent = exec.agent
      if (agent === undefined || !isCoordinatingRootAgent(ctx, agent)) {
        throw new Error('Activity target discovery requires the live coordinating root DSH Agent.')
      }
      exec.signal.throwIfAborted()
      const coordinated = coordinatedActivities(ctx, agent.session.id)
      if (coordinated.length === 0) {
        throw new Error('This Session coordinates no saved Activity, so no linked target can be listed.')
      }
      return Promise.resolve(renderActivityTargets(coordinated))
    },
  }), ({ agent }) => coordinatesSavedActivity(ctx, agent))
}

/** Decide the tool's availability without reading Session logs or failing step preparation. */
function coordinatesSavedActivity(ctx: Context, agent: Agent): boolean {
  try {
    return isCoordinatingRootAgent(ctx, agent) && listsCoordinatedActivity(ctx, agent.session.id)
  } catch (_error: unknown) {
    // Unreadable association storage hides the tool instead of failing the step.
    return false
  }
}

function isCoordinatingRootAgent(ctx: Context, agent: Agent): boolean {
  return ctx.agents.get(agent.id) === agent
    && agent.id === agent.session.id
    && agent.session.header.origin !== 'subagent'
}

/** Require the same coordinator context the write path requires: the caller Session and one of
 * its own Workspaces are both linked to the Activity. A lone Session link therefore exposes nothing.
 * @param ctx - Application context with the Workspace registry and Activity associations.
 * @param sessionId - live caller Session identity.
 * @returns true when at least one Activity links the caller and one of the caller's Workspaces.
 */
function listsCoordinatedActivity(ctx: Context, sessionId: SessionId): boolean {
  const workspaceIds = callerWorkspaceIds(ctx, sessionId)
  if (workspaceIds.length === 0) return false
  return ctx.homeActivities.list().some((activity) => {
    const associations = ctx.homeActivityAssociations.get(activity.id)
    return associations.sessionIds.includes(sessionId)
      && workspaceIds.some(workspaceId => associations.workspaceIds.includes(workspaceId))
  })
}

/** Registered Workspaces that currently account for the caller Session. */
function callerWorkspaceIds(ctx: Context, sessionId: SessionId): readonly WorkspaceId[] {
  return ctx.workspaceRegistry.list()
    .filter(workspace => workspace.sessionIds.includes(sessionId))
    .map(workspace => workspace.id)
}

function coordinatedActivities(ctx: Context, callerSessionId: SessionId): readonly CoordinatedActivity[] {
  const workspaceIds = callerWorkspaceIds(ctx, callerSessionId)
  const coordinated: CoordinatedActivity[] = []
  for (const activity of ctx.homeActivities.list()) {
    const associations = ctx.homeActivityAssociations.get(activity.id)
    if (!associations.sessionIds.includes(callerSessionId)) continue
    if (!workspaceIds.some(workspaceId => associations.workspaceIds.includes(workspaceId))) continue
    coordinated.push({ activity, targets: linkedTargets(ctx, associations, callerSessionId) })
  }
  return coordinated
}

function linkedTargets(
  ctx: Context,
  associations: HomeActivityAssociations,
  callerSessionId: SessionId,
): readonly ActivityTarget[] {
  const targets: ActivityTarget[] = []
  const seen = new Set<SessionId>()
  for (const workspaceId of associations.workspaceIds) {
    const workspace = ctx.workspaceRegistry.get(workspaceId)
    if (workspace === undefined) continue
    for (const sessionId of associations.sessionIds) {
      if (sessionId === callerSessionId || seen.has(sessionId)) continue
      if (!workspace.sessionIds.includes(sessionId)) continue
      const agent = ctx.agents.get(sessionId)
      if (agent?.session.header.origin === 'subagent') continue
      seen.add(sessionId)
      targets.push({
        workspaceTitle: workspace.title,
        workspacePath: workspace.path,
        loaded: agent !== undefined,
      })
    }
  }
  return targets
}

function renderActivityTargets(coordinated: readonly CoordinatedActivity[]): string {
  const lines: string[] = [
    'Activity coordination targets',
    'This Session coordinates the saved Activities below. Each target is an existing root Session in a Workspace linked to the Activity.',
    'Identities are intentionally omitted. Name a target only by the exact Workspace title shown here; the human selects it and confirms the responsibility.',
    '',
  ]
  const body: string[] = []
  let truncated = false
  for (const { activity, targets } of coordinated.slice(0, MAX_ACTIVITIES)) {
    const section = renderActivity(activity, targets)
    if (body.join('\n').length + section.length > MAX_BODY_CODE_UNITS) {
      truncated = true
      break
    }
    body.push(section)
  }
  const remainingActivities = coordinated.length - Math.min(coordinated.length, MAX_ACTIVITIES)
  if (remainingActivities > 0) truncated = true
  lines.push(...body)
  if (truncated) {
    lines.push(
      '- More coordinated Activities exist than this bounded listing shows. Ask the human to open `/coordinate` for the complete list.',
      '',
    )
  }
  lines.push(
    'How to propose a responsibility:',
    '- Propose at most one responsibility at a time, for exactly one target.',
    '- Set "target" to the exact Workspace title shown above; the Client resolves it to exactly one currently linked Workspace.',
    '- Use the exact Workspace path when the title is shared or the Workspace has multiple linked Sessions; the human still chooses the exact Session.',
    '- Reply with exactly one Markdown code block tagged dsh-activity-responsibility-proposal. Its content must be this JSON object:',
    '{"recordType":"activity-responsibility-proposal","schemaVersion":1,"target":"<exact Workspace title>","proposal":{"task":"...","inScope":["..."],"outOfScope":["..."],"expectedOutcome":"...","prerequisites":["..."],"conflictingWork":["..."]}}',
    '- Every string is single-line. task holds at most 4000 characters, expectedOutcome at most 2000, and each list holds at most 32 items of at most 1000 characters each; inScope requires at least one item.',
    '- The block authorizes nothing: the human reviews, edits, saves, and separately confirms the exact responsibility before anything is sent.',
    '- If the human asked for work on an existing Session, do not substitute a fresh child agent.',
  )
  return lines.join('\n')
}

function renderActivity(activity: Activity, targets: readonly ActivityTarget[]): string {
  const lines: string[] = [
    `## ${bounded(activity.name, 200)}`,
    `Objective: ${bounded(activity.objective, MAX_OBJECTIVE_CODE_UNITS)}`,
    'In scope:',
    ...scopeLines(activity.boundaries.inScope),
    'Out of scope:',
    ...scopeLines(activity.boundaries.outOfScope, 'None recorded.'),
    'Targets:',
    ...targetLines(targets),
    '',
  ]
  return lines.join('\n')
}

/** A Workspace path is printed only when two linked Workspaces of this Activity share a title. */
function targetLines(targets: readonly ActivityTarget[]): string[] {
  if (targets.length === 0) {
    return ['- None linked. Ask the human to link an existing root Session and its Workspace to this Activity before proposing a responsibility.']
  }
  const titleCounts = new Map<string, number>()
  for (const target of targets) titleCounts.set(target.workspaceTitle, (titleCounts.get(target.workspaceTitle) ?? 0) + 1)
  const shown = targets.slice(0, MAX_TARGETS_PER_ACTIVITY)
  const lines = shown.map(target => (titleCounts.get(target.workspaceTitle) ?? 0) > 1
    ? `- ${bounded(target.workspaceTitle, 200)} — ${bounded(target.workspacePath, 400)} — ${target.loaded ? 'loaded' : 'not-loaded'}`
    : `- ${bounded(target.workspaceTitle, 200)} — ${target.loaded ? 'loaded' : 'not-loaded'}`)
  if (targets.length > shown.length) {
    lines.push(`- ${targets.length - shown.length} more linked target(s) not shown; ask the human to narrow the Activity links.`)
  }
  return lines
}

function scopeLines(statements: readonly string[], empty = 'None recorded.'): string[] {
  if (statements.length === 0) return [`- ${empty}`]
  const lines = statements.slice(0, MAX_SCOPE_ITEMS)
    .map(statement => `- ${bounded(statement, MAX_SCOPE_STATEMENT_CODE_UNITS)}`)
  if (statements.length > lines.length) lines.push(`- ${statements.length - lines.length} more statement(s) not shown.`)
  return lines
}

/** Trim one model-visible field to a bounded length without splitting a surrogate pair. */
function bounded(value: string, maximum: number): string {
  const characters = Array.from(value)
  return characters.length <= maximum ? value : `${characters.slice(0, maximum - 1).join('')}…`
}
