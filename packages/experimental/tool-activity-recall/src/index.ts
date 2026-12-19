/** Activity-scoped session recall for the Superagent Home preset.
 *
 * The tool requires an explicit saved Activity id. The caller Session must be
 * linked to that Activity, and every Workspace linked to the Activity must
 * resolve to an exact cwd root. Without that explicit scope the tool rejects;
 * it never widens ordinary same-workspace session recall.
 * @module @deepseek-ai/dsh-tool-activity-recall
 */
import type { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ActivityId } from '@deepseek-ai/dsh-home-activity/activity-types'
import type {} from '@deepseek-ai/dsh-home-activity/associations'
import { HarnessError } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { SessionSearchHit } from '@deepseek-ai/dsh-session-query'
import type {} from '@deepseek-ai/dsh-session-query'
import { defineTool, type ToolRunContext } from '@deepseek-ai/dsh-tools'
import z from '@deepseek-ai/schemastery'
import type {} from '@deepseek-ai/dsh-workspace'

/** Cordis plugin name used by Loader diagnostics. */
export const name = 'tool-activity-recall'

/** Tool and session-query services required by the model-facing consumer. */
export const inject = ['tools', 'sessionQuery']

const DEFAULT_MAX_RESULTS = 20
const MAX_RESULTS_LIMIT = 100

/** Deployment-owned result bounds for one Activity-scoped recall call. */
export interface Config {
  /** Maximum matching Sessions returned by one call. Defaults to 20 and accepts 1..100. */
  maxResults?: number
}

/** Schemastery validation for {@link Config}. */
export const Config: z<Config> = z.object({
  maxResults: z.number().step(1).min(1).max(MAX_RESULTS_LIMIT).default(DEFAULT_MAX_RESULTS),
})

function resolveOptions(config: Config): { maxResults: number } {
  const maxResults = config.maxResults ?? DEFAULT_MAX_RESULTS
  if (!Number.isSafeInteger(maxResults) || maxResults < 1 || maxResults > MAX_RESULTS_LIMIT) {
    throw new TypeError(`activity-recall: maxResults must be an integer from 1 to ${MAX_RESULTS_LIMIT}`)
  }
  return { maxResults }
}

function recallError(message: string, code = 'ACTIVITY_RECALL_UNAUTHORIZED', cause?: unknown): HarnessError {
  return new HarnessError(message, code, cause === undefined ? undefined : { cause })
}

function validateArgs(args: { activity_id?: unknown; query?: unknown; exact_phrase?: unknown }): {
  activityId: string
  query: string
  exactPhrase: boolean
} {
  const activityId = args.activity_id
  const query = args.query
  if (typeof activityId !== 'string' || activityId.trim() === '') {
    throw recallError('activity_session_search requires a non-empty activity_id', 'ACTIVITY_RECALL_INVALID_ARGS')
  }
  if (typeof query !== 'string' || query.trim() === '') {
    throw recallError('activity_session_search requires a non-empty query', 'ACTIVITY_RECALL_INVALID_ARGS')
  }
  return { activityId, query, exactPhrase: args.exact_phrase === true }
}

function resolveRoots(ctx: Context, callerId: SessionId, activityId: string): string[] {
  const associationsService = ctx.get('homeActivityAssociations')
  const registry = ctx.get('workspaceRegistry')
  if (associationsService === undefined || registry === undefined) {
    throw recallError('activity-scoped recall requires the Home Activity and Workspace services', 'ACTIVITY_RECALL_UNAVAILABLE')
  }
  let associations
  try {
    associations = associationsService.get(brandString<ActivityId>(activityId))
  } catch (error: unknown) {
    throw recallError('activity-scoped recall requires a saved Activity the caller is linked to', 'ACTIVITY_RECALL_UNAUTHORIZED', error)
  }
  if (!associations.sessionIds.includes(callerId)) {
    throw recallError('the caller Session is not linked to this Activity')
  }
  if (associations.workspaceIds.length === 0) {
    throw recallError('the Activity has no linked Workspace roots for recall')
  }
  const roots: string[] = []
  for (const workspaceId of associations.workspaceIds) {
    const workspace = registry.get(workspaceId)
    if (workspace === undefined) {
      throw recallError('activity-scoped recall could not authorize every linked Workspace root')
    }
    if (!roots.includes(workspace.path)) roots.push(workspace.path)
  }
  return roots
}

function snippetText(hit: SessionSearchHit): string {
  const raw = hit.bestMatch.snippet
  const collapsed = raw.replace(/\s+/gu, ' ').trim()
  return collapsed.length > 500 ? `${collapsed.slice(0, 497)}...` : collapsed
}

function formatResult(activityId: string, roots: readonly string[], hits: readonly SessionSearchHit[], capped: boolean): string {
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
      /* v8 ignore next -- the cwd filter above admits only hits with an authorized root. */
      lines.push(`- ${String(hit.header.id)} [${hit.header.cwd ?? 'no cwd'}] — ${snippetText(hit)}`)
    }
    if (capped) lines.push('', 'The result limit was reached; refine the query.')
  }
  return lines.join('\n')
}

/**
 * Search prior Sessions under the exact Workspace roots of a caller-linked Activity.
 * @param args - explicit Activity id and full-text query.
 * @param exec - caller identity and cancellation signal.
 * @returns a bounded text report naming the authorized roots and matches.
 */
async function execute(
  ctx: Context,
  args: { activity_id: string; query: string; exact_phrase?: boolean },
  exec: ToolRunContext,
  maxResults: number,
): Promise<string> {
  const { activityId, query, exactPhrase } = validateArgs(args)
  const agent = exec.agent
  if (agent === undefined) {
    throw recallError('activity-scoped recall requires an agent-bound caller', 'ACTIVITY_RECALL_CALLER_UNAVAILABLE')
  }
  const callerId = agent.session.id
  const roots = resolveRoots(ctx, callerId, activityId)
  const page = await ctx.sessionQuery.searchSessions({
    query,
    queryMode: exactPhrase ? 'phrase' : 'terms',
    sessionFilters: [{ kind: 'cwd', values: roots }],
    limit: maxResults,
  }, { signal: exec.signal })
  const hits = page.items.filter(hit => hit.header.id !== callerId && hit.header.cwd !== undefined && roots.includes(hit.header.cwd))
  return formatResult(activityId, roots, hits, page.nextCursor !== undefined)
}

/**
 * Register the explicit Activity-scoped recall tool.
 * @param ctx - plugin context that owns the tool registration.
 * @param config - result-count bound.
 */
export function apply(ctx: Context, config: Config): void {
  const options = resolveOptions(config)
  ctx.tools.register(defineTool({
    name: 'activity_session_search',
    description: 'Search prior sessions across the exact Workspace roots explicitly linked to one saved Activity. '
      + 'Requires an activity_id and a caller Session linked to that Activity; every linked Workspace must resolve. '
      + 'By default every whitespace-separated query term must occur in a matching event; set exact_phrase to require '
      + 'the terms as one adjacent phrase. Use session_search for ordinary same-workspace recall.',
    parameters: {
      activity_id: {
        type: 'string',
        description: 'Saved Activity whose linked Workspaces define the recall roots. The caller must be linked to it.',
        required: true,
      },
      query: {
        type: 'string',
        description: 'Full-text query over prior session history in the Activity roots. Default matching requires every whitespace-separated term in one event.',
        required: true,
      },
      exact_phrase: {
        type: 'boolean',
        description: 'Require the query as one adjacent phrase instead of requiring every term in a matching event.',
      },
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: value }],
    },
    presentCall: args => ({
      card: 'generic',
      title: 'Search Activity sessions',
      kind: 'search',
      rawInput: { activity_id: args.activity_id, query: args.query },
    }),
    execute: (args, exec) => execute(ctx, args, exec, options.maxResults),
  }))
}
