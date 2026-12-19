/**
 * Read-only discovery of the registered Workspaces a coordinating root Session may target.
 *
 * Authority: available to any live root Session, because the objective route requires absolute
 * project roots that a new conversation cannot know. It reads Workspace registration metadata and
 * Session headers only: no Session content, no message history, no credential or Activity state.
 * It names a target the way the owner registered it and never chooses one; the objective route and
 * the owner's own review still decide what is dispatched.
 * @module @deepseek-ai/dsh-command-home-activity/coordination-workspaces
 */

import type { Context } from '@deepseek-ai/cordis'
import { registerAgentScopedTool } from './agent-tool-visibility.ts'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { defineTool } from '@deepseek-ai/dsh-tools'

const TOOL_NAME = 'list_coordination_workspaces'

/** Hard caps that keep one discovery result bounded regardless of local project count. */
const MAX_WORKSPACES = 40
const MAX_BODY_CODE_UNITS = 8_000

/** One registered Workspace and the root Sessions a responsibility could target. */
interface WorkspaceTarget {
  readonly title: string
  readonly path: string
  readonly coordinator: boolean
  readonly rootSessions: number
  readonly loaded: number
  readonly archived: number
}

/** One registered Workspace whose stored Session headers could not be read. */
interface UnreadableWorkspace {
  readonly title: string
  readonly path: string
}

const OUTPUT = {
  schema: { type: 'string' as const },
  render: (_args: unknown, value: string) => [{ type: 'text' as const, text: value }],
}

/** Register the Workspace inventory tool for a live root Session.
 * @param ctx - Application context with the Workspace registry, Agent, and Session persistence services.
 * @returns The tool-registration disposer.
 */
export function registerActivityCoordinationWorkspacesTool(ctx: Context): () => void {
  return registerAgentScopedTool(ctx, defineTool({
    name: TOOL_NAME,
    description: 'List the project Workspaces this Harness has registered, with the exact absolute root to name and the eligible/loaded/archived root Session counts each holds. Call it before proposing an objective so the owner does not have to type repository paths, and instead of inspecting Harness storage. Read-only: it never starts, resumes, or messages a Session, and reads no Session content. The owner still chooses the coordination scope.',
    parameters: {},
    output: OUTPUT,
    async execute(_args, exec) {
      const agent = exec.agent
      if (agent === undefined || ctx.agents.get(agent.id) !== agent || agent.id !== agent.session.id
        || agent.session.header.origin === 'subagent') {
        throw new Error('Coordination Workspace discovery requires the live root DSH Agent.')
      }
      exec.signal.throwIfAborted()
      const workspaces = ctx.workspaceRegistry.list()
      const targets: WorkspaceTarget[] = []
      const unreadable: UnreadableWorkspace[] = []
      for (const workspace of workspaces.slice(0, MAX_WORKSPACES)) {
        exec.signal.throwIfAborted()
        const roots: SessionId[] = []
        let loaded = 0
        let archived = 0
        let readable = true
        const archivedIds = ctx.workspaceRegistry.archivedSessionIds
        for (const sessionId of new Set(workspace.sessionIds)) {
          try {
            const header = ctx.agents.get(sessionId)?.session.header ?? (await ctx.sessionPersistence.stat(sessionId))?.header
            if (header?.id !== sessionId || header.origin === 'subagent' || header.cwd !== workspace.path) continue
            if (archivedIds.includes(sessionId)) {
              archived += 1
              continue
            }
            roots.push(sessionId)
            if (ctx.agents.get(sessionId) !== undefined) loaded += 1
          } catch (_error: unknown) {
            readable = false
          }
        }
        if (!readable) {
          unreadable.push({ title: workspace.title, path: workspace.path })
          continue
        }
        targets.push({
          title: workspace.title,
          path: workspace.path,
          coordinator: roots.includes(agent.session.id),
          rootSessions: roots.length,
          loaded,
          archived,
        })
      }
      return render(targets, unreadable, workspaces.length - Math.min(workspaces.length, MAX_WORKSPACES))
    },
  }), ({ agent }) => isLiveRoot(ctx, agent))
}

/** Decide availability without reading Session content or failing step preparation. */
function isLiveRoot(ctx: Context, agent: Agent): boolean {
  try {
    return ctx.agents.get(agent.id) === agent
      && agent.id === agent.session.id
      && agent.session.header.origin !== 'subagent'
  } catch (_error: unknown) {
    return false
  }
}

function render(targets: readonly WorkspaceTarget[], unreadable: readonly UnreadableWorkspace[], hidden: number): string {
  const lines: string[] = [
    'Registered project Workspaces',
    'Each line names the registered title and the exact absolute root to pass to the objective route.',
    '',
  ]
  const body: string[] = []
  let truncated = false
  for (const target of targets) {
    const line = target.coordinator
      ? `- ${bounded(target.title, 200)} — ${bounded(target.path, 400)} — this conversation (not a target)`
      : `- ${bounded(target.title, 200)} — ${bounded(target.path, 400)} — ${describeTargets(target)}`
    if (body.join('\n').length + line.length > MAX_BODY_CODE_UNITS) {
      truncated = true
      break
    }
    body.push(line)
  }
  const unreadableLines = unreadable.slice(0, 8).map(target => `- ${bounded(target.title, 200)} — ${bounded(target.path, 400)} — Session headers unreadable`)
  lines.push(...body, ...unreadableLines)
  if (truncated || hidden > 0) {
    lines.push('- More Workspaces are registered than this bounded listing shows. Ask the owner to open the Workspace list for the complete set.')
  }
  if (targets.length === 0 && unreadable.length === 0) {
    lines.push('- No project Workspace is registered in this Harness. Ask the owner to add the intended repository first.')
  }
  lines.push(
    '',
    'An objective target may have one eligible root Session, which is reused, or no eligible root Session, in which case the objective route creates one. Archived root Sessions are excluded. When several eligible root Sessions exist, the objective route reuses the newest idle one and names its exact identity in the approval review. A target may name an exact Session id in the objective call; Coordinate Activity is for previewing context, not for selecting this objective\'s target.',
    'For an objective that spans these Workspaces, call pursue_activity_objective with one bounded responsibility per Workspace instead of investigating several repositories directly in this conversation. It reuses an eligible existing root Session or creates one when none exists.',
    'Choose the Workspace whose registered purpose matches the objective. Do not target this conversation, and do not read Harness storage to identify a Session.',
  )
  return lines.join('\n')
}

function describeTargets(target: WorkspaceTarget): string {
  const archived = target.archived > 0 ? `; ${target.archived} archived ignored` : ''
  if (target.rootSessions === 0) return target.archived > 0
    ? `${target.archived} archived root Sessions ignored; no eligible root Session`
    : 'no existing root Session'
  if (target.rootSessions === 1) return `1 eligible root Session, ${target.loaded === 1 ? 'loaded' : 'not loaded'}${archived}`
  return `${target.rootSessions} eligible root Sessions, ${target.loaded} loaded${archived}`
}

/** Trim one model-visible field to a bounded length without splitting a surrogate pair. */
function bounded(value: string, maximum: number): string {
  const characters = Array.from(value)
  return characters.length <= maximum ? value : `${characters.slice(0, maximum - 1).join('')}…`
}
