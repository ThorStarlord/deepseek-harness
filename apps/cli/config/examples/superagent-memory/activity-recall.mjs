/** Activity-scoped session recall for the explicit Superagent/Home preset.
 *
 * The tool requires an explicit saved Activity id. The caller Session must be
 * linked to that Activity, and every Workspace linked to the Activity must
 * resolve to an exact cwd root. Without that explicit scope the tool rejects;
 * it never widens the ordinary same-workspace session-search behavior.
 */
import { defineTool } from '@deepseek-ai/dsh-tools'
import { HarnessError } from '@deepseek-ai/dsh-llm'

export const name = 'activity-recall'

export const inject = ['tools', 'sessionQuery']

const DEFAULT_MAX_RESULTS = 20
const MAX_RESULTS_LIMIT = 100
const TEXT_OUTPUT = {
  schema: { type: 'string' },
  render: (_args, value) => [{ type: 'text', text: value }],
}

function resolveOptions(config) {
  const maxResults = config.maxResults ?? DEFAULT_MAX_RESULTS
  if (!Number.isSafeInteger(maxResults) || maxResults < 1 || maxResults > MAX_RESULTS_LIMIT) {
    throw new TypeError(`activity-recall: maxResults must be an integer from 1 to ${MAX_RESULTS_LIMIT}`)
  }
  return { maxResults }
}

function recallError(message, code = 'ACTIVITY_RECALL_UNAUTHORIZED', cause) {
  return new HarnessError(message, code, cause === undefined ? undefined : { cause })
}

function resolveRoots(ctx, callerId, activityId) {
  const associationsService = ctx.get('homeActivityAssociations')
  const registry = ctx.get('workspaceRegistry')
  if (associationsService === undefined || registry === undefined) {
    throw recallError('activity-scoped recall requires the Home Activity and Workspace services', 'ACTIVITY_RECALL_UNAVAILABLE')
  }
  let associations
  try {
    associations = associationsService.get(activityId)
  } catch (error) {
    throw recallError('activity-scoped recall requires a saved Activity the caller is linked to', 'ACTIVITY_RECALL_UNAUTHORIZED', error)
  }
  if (!associations.sessionIds.includes(callerId)) {
    throw recallError('the caller Session is not linked to this Activity')
  }
  if (associations.workspaceIds.length === 0) {
    throw recallError('the Activity has no linked Workspace roots for recall')
  }
  const roots = []
  for (const workspaceId of associations.workspaceIds) {
    const workspace = registry.get(workspaceId)
    if (workspace === undefined) {
      throw recallError('activity-scoped recall could not authorize every linked Workspace root')
    }
    if (!roots.includes(workspace.path)) roots.push(workspace.path)
  }
  if (roots.length === 0) throw recallError('activity-scoped recall has no exact cwd roots')
  return roots
}

function snippetText(hit) {
  const raw = hit.bestMatch?.snippet ?? ''
  const collapsed = raw.replace(/\s+/gu, ' ').trim()
  return collapsed.length > 500 ? `${collapsed.slice(0, 497)}...` : collapsed
}

function formatResult(activityId, roots, hits, capped) {
  const lines = [
    'Activity-scoped session recall',
    `Activity: ${activityId}`,
    'Authorized Workspace roots:',
    ...roots.map(root => `- ${root}`),
  ]
  if (hits.length === 0) {
    lines.push('', 'No matching prior Sessions were found in these roots.')
  } else {
    lines.push('', 'Matching Sessions:')
    for (const hit of hits) {
      lines.push(`- ${String(hit.header.id)} [${hit.header.cwd ?? 'no cwd'}] — ${snippetText(hit)}`)
    }
    if (capped) lines.push('', 'The result limit was reached; refine the query.')
  }
  return lines.join('\n')
}

async function execute(ctx, args, exec, maxResults) {
  const agent = exec.agent
  if (agent === undefined) {
    throw recallError('activity-scoped recall requires an agent-bound caller', 'ACTIVITY_RECALL_CALLER_UNAVAILABLE')
  }
  const callerId = agent.session.id
  const roots = resolveRoots(ctx, callerId, args.activity_id)
  const page = await ctx.sessionQuery.searchSessions({
    query: args.query,
    sessionFilters: [{ kind: 'cwd', values: roots }],
    limit: maxResults,
  }, { signal: exec.signal })
  const hits = page.items.filter(hit => hit.header.id !== callerId && roots.includes(hit.header.cwd))
  return formatResult(args.activity_id, roots, hits, page.nextCursor !== undefined)
}

/** Register the explicit Activity-scoped recall tool. */
export function apply(ctx, config = {}) {
  const options = resolveOptions(config)
  ctx.tools.register(defineTool({
    name: 'activity_session_search',
    description: 'Search prior sessions across the exact Workspace roots explicitly linked to one saved Activity. '
      + 'Requires an activity_id and a caller Session linked to that Activity; every linked Workspace must resolve. '
      + 'Use session_search for ordinary same-workspace recall.',
    parameters: {
      activity_id: {
        type: 'string',
        required: true,
        description: 'Saved Activity whose linked Workspaces define the recall roots. The caller must be linked to it.',
      },
      query: {
        type: 'string',
        required: true,
        description: 'Literal full-text query over prior session history in the Activity roots.',
      },
    },
    output: TEXT_OUTPUT,
    execute: (args, exec) => execute(ctx, args, exec, options.maxResults),
  }))
}
