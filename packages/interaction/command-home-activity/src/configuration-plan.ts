/**
 * Owner-authorized coordination configuration.
 *
 * The model may only PREPARE a configuration proposal. Preparation resolves every
 * identity, records the exact material facts, and binds them to a digest; it writes
 * nothing and grants nothing. Applying that proposal is an owner-initiated slash
 * command, so it follows the authenticated Client path instead of the execution
 * approval policy. That matters because `danger-full-access` pins `approval: never`,
 * which makes every approval ask fail closed before any human sees it.
 *
 * Apply re-resolves the plan from live state and refuses on any drift, so the
 * configuration the owner reviewed is exactly the configuration that runs. All
 * writes still go through the single-writer Activity, Workspace, and association
 * services; this module never touches storage directly.
 * @module @deepseek-ai/dsh-command-home-activity/configuration-plan
 */

import { createHash } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { ActivityId } from '@deepseek-ai/dsh-home-activity'
import type { Activity } from '@deepseek-ai/dsh-home-activity'
import { SessionId } from '@deepseek-ai/dsh-session'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { z } from 'zod'

/** Tag that marks one reviewable configuration proposal in model output. */
export const CONFIGURATION_PROPOSAL_RECORD_TYPE = 'activity-configuration-proposal'

/** Version of the proposal wire shape; apply refuses any other version. */
export const CONFIGURATION_PROPOSAL_SCHEMA_VERSION = 1

/** Hard cap that keeps one proposal bounded regardless of the registered catalog. */
export const MAX_CONFIGURATION_PROJECTS = 8

/** Largest proposal payload the apply command parses, in UTF-8 bytes. */
export const MAX_CONFIGURATION_PROPOSAL_BYTES = 16_384

/** Descriptive boundaries recorded when the proposal creates its Activity. */
const NEW_ACTIVITY_BOUNDARIES = Object.freeze({
  inScope: Object.freeze(['Ask a linked project Session for a bounded read-only finding about its own project.']),
  outOfScope: Object.freeze(['Do not modify any project repository, commit, publish, or change permissions.']),
})

/** One project the owner chose to coordinate, named by an absolute repository path. */
export interface ConfigurationIntent {
  /** Exact Activity name; an existing Activity with this name is reused. */
  readonly activityName: string
  /** Descriptive one-line objective; it grants nothing. */
  readonly objective: string
  /** Absolute repository paths, in the order the owner selected them. */
  readonly projectPaths: readonly string[]
}

/** One project as resolved against the live Workspace registry. */
export interface ResolvedConfigurationProject {
  readonly path: string
  readonly title: string
  /** Registered Workspace identity, or null when apply must register it. */
  readonly workspaceId: string | null
  /** Stored Sessions in that Workspace at resolution time, sorted for stability. */
  readonly sessionIds: readonly string[]
}

/**
 * Every fact the owner reviews: the stable selectors and the registered identities
 * they resolve to. The identifiers are presentation and adoption hints; the digest
 * binds the stable projection, so a resource created by this same proposal is adopted
 * on retry instead of reported as drift.
 */
export interface ResolvedConfiguration {
  readonly activityId: string | null
  readonly activityName: string
  readonly objective: string
  readonly coordinatorWorkspaceId: string
  readonly coordinatorWorkspacePath: string
  readonly coordinatorSessionId: string
  readonly projects: readonly ResolvedConfigurationProject[]
}

/** The exact object the owner copies into `/activity config apply`. */
export interface ConfigurationProposal {
  readonly recordType: typeof CONFIGURATION_PROPOSAL_RECORD_TYPE
  readonly schemaVersion: typeof CONFIGURATION_PROPOSAL_SCHEMA_VERSION
  readonly intent: ConfigurationIntent
  readonly resolved: ResolvedConfiguration
  readonly planDigest: string
}

const resolvedProjectSchema = z.object({
  path: z.string().min(1).max(1_024),
  title: z.string().min(1).max(200),
  workspaceId: z.string().min(1).max(128).nullable(),
  sessionIds: z.array(z.string().min(1).max(256)).max(64),
})

const proposalSchema = z.object({
  recordType: z.literal(CONFIGURATION_PROPOSAL_RECORD_TYPE),
  schemaVersion: z.literal(CONFIGURATION_PROPOSAL_SCHEMA_VERSION),
  intent: z.object({
    activityName: z.string().min(1).max(200),
    objective: z.string().min(1).max(2_000),
    projectPaths: z.array(z.string().min(1).max(1_024)).min(1).max(MAX_CONFIGURATION_PROJECTS),
  }),
  resolved: z.object({
    activityId: z.string().min(1).max(128).nullable(),
    activityName: z.string().min(1).max(200),
    objective: z.string().min(1).max(2_000),
    coordinatorWorkspaceId: z.string().min(1).max(128),
    coordinatorWorkspacePath: z.string().min(1).max(1_024),
    coordinatorSessionId: z.string().min(1).max(256),
    projects: z.array(resolvedProjectSchema).min(1).max(MAX_CONFIGURATION_PROJECTS),
  }),
  planDigest: z.string().regex(/^sha256:[0-9a-f]{64}$/u),
})

/** Outcome of preparing a proposal: the review text and the proposal it describes. */
export interface PreparedConfiguration {
  readonly proposal: ConfigurationProposal
  readonly text: string
}

/** Apply succeeded; `text` is the owner-facing confirmation. */
export interface AppliedConfiguration {
  readonly text: string
}

/**
 * Reject a caller that is not the live root Agent. Preparation and application both
 * require the real coordinator, never a child, a stale handle, or a detached Session.
 * @param ctx - Application context with the Agent registry.
 * @param agent - Caller presented by the tool or command invocation.
 */
export function requireLiveRootAgent(ctx: Context, agent: Agent): void {
  if (ctx.agents.get(agent.id) !== agent || agent.id !== agent.session.id || agent.session.header.origin === 'subagent') {
    throw new Error('Coordination configuration requires the live root DSH Agent.')
  }
}

/**
 * The single registered Workspace that accounts for the caller Session.
 * @param ctx - Application context with the Workspace registry.
 * @param sessionId - live caller Session identity.
 * @returns The one matching Workspace.
 */
function coordinatorWorkspace(ctx: Context, sessionId: SessionId): { id: string; path: string } {
  const matches = ctx.workspaceRegistry.list().filter(workspace => workspace.sessionIds.includes(sessionId))
  const first = matches[0]
  if (first === undefined) {
    throw new Error('This Session is not connected to a registered Workspace, so it cannot act as the coordinator.')
  }
  if (matches.length > 1) {
    throw new Error('This Session belongs to more than one Workspace; coordination configuration needs exactly one coordinator Workspace.')
  }
  return { id: String(first.id), path: first.path }
}

/**
 * Compare registry paths the same way the Workspace registry does on this host.
 * @param value - Absolute path from the proposal or the registry.
 * @returns Normalized path used only for identity comparison.
 */
function normalizePath(value: string): string {
  return value.trim().replace(/\\/gu, '/').replace(/\/+$/u, '').toLocaleLowerCase()
}

/**
 * Resolve the intent against live state. Preparation and application both call this,
 * so a stale proposal cannot describe a plan that is no longer what would run.
 * @param ctx - Application context with Activity, Workspace, and Session services.
 * @param sessionId - caller Session that becomes the coordinator.
 * @param intent - the owner-selected Activity name, objective, and project paths.
 * @returns Every material fact, with nothing written.
 */
export function resolveConfiguration(
  ctx: Context,
  sessionId: SessionId,
  intent: ConfigurationIntent,
): ResolvedConfiguration {
  const coordinator = coordinatorWorkspace(ctx, sessionId)
  const named = ctx.homeActivities.list().filter(item => item.name === intent.activityName)
  if (named.length > 1) throw new Error('More than one saved Activity has this name. Choose a distinct Activity name before preparing coordination.')
  const existing = named[0]
  if (existing !== undefined && existing.objective !== intent.objective) {
    throw new Error('The saved Activity has a different objective. Use its exact saved objective or choose a distinct Activity name.')
  }
  const seen = new Set<string>()
  const projects: ResolvedConfigurationProject[] = []
  for (const path of intent.projectPaths) {
    const key = normalizePath(path)
    if (seen.has(key)) throw new Error(`Project path "${path}" was named more than once.`)
    seen.add(key)
    const matches = ctx.workspaceRegistry.list().filter(item => normalizePath(item.path) === key)
    if (matches.length > 1) throw new Error(`More than one registered Workspace matches "${path}". Resolve the ambiguity before preparing coordination.`)
    const workspace = matches[0]
    projects.push({
      path,
      title: workspace?.title ?? path.split(/[\\/]/u).filter(Boolean).at(-1) ?? path,
      workspaceId: workspace === undefined ? null : String(workspace.id),
      sessionIds: workspace === undefined ? [] : [...workspace.sessionIds].map(String).sort(),
    })
  }
  return {
    activityId: existing === undefined ? null : String(existing.id),
    activityName: intent.activityName,
    objective: intent.objective,
    coordinatorWorkspaceId: coordinator.id,
    coordinatorWorkspacePath: coordinator.path,
    coordinatorSessionId: String(sessionId),
    projects,
  }
}

/**
 * Serialize a value with sorted object keys so a digest is stable across engines.
 * @param value - JSON-safe value to canonicalize.
 * @returns Deterministic JSON text.
 */
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(item => canonicalJson(item)).join(',')}]`
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([left], [right]) => left.localeCompare(right))
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(',')}}`
  }
  if (value === undefined) return 'null'
  return JSON.stringify(value)
}

/**
 * The facts that cannot legitimately change between review and apply.
 *
 * Registered identities are deliberately excluded: an Activity or Workspace that the
 * proposal would create gains an id when it is created, and that is adoption rather
 * than drift. The selector that matters to the owner is the exact Activity name plus
 * its objective, and the exact Workspace path plus its stored Sessions.
 * @param resolved - resolved configuration.
 * @returns The stable projection hashed by {@link digestConfiguration}.
 */
function stableProjection(resolved: ResolvedConfiguration): unknown {
  return {
    activityName: resolved.activityName,
    objective: resolved.objective,
    coordinatorWorkspacePath: resolved.coordinatorWorkspacePath,
    coordinatorSessionId: resolved.coordinatorSessionId,
    projects: resolved.projects.map(project => ({ path: project.path, sessionIds: project.sessionIds })),
  }
}

/**
 * Digest exactly the stable material facts the owner reviews.
 * @param resolved - resolved configuration.
 * @returns `sha256:` followed by the lowercase hex digest.
 */
export function digestConfiguration(resolved: ResolvedConfiguration): string {
  return `sha256:${createHash('sha256').update(canonicalJson(stableProjection(resolved)), 'utf8').digest('hex')}`
}

/**
 * Prepare a proposal for owner review. Writes nothing and requests nothing.
 * @param ctx - Application context with Activity, Workspace, and Session services.
 * @param agent - live root caller.
 * @param intent - the owner-selected Activity name, objective, and project paths.
 * @returns The proposal plus the owner-facing review text.
 */
export function prepareConfiguration(
  ctx: Context,
  agent: Agent,
  intent: ConfigurationIntent,
): PreparedConfiguration {
  requireLiveRootAgent(ctx, agent)
  if (intent.projectPaths.length === 0) throw new Error('Name at least one project repository.')
  if (intent.projectPaths.length > MAX_CONFIGURATION_PROJECTS) {
    throw new Error(`Name at most ${MAX_CONFIGURATION_PROJECTS} project repositories.`)
  }
  const resolved = resolveConfiguration(ctx, agent.session.id, intent)
  const proposal: ConfigurationProposal = {
    recordType: CONFIGURATION_PROPOSAL_RECORD_TYPE,
    schemaVersion: CONFIGURATION_PROPOSAL_SCHEMA_VERSION,
    intent,
    resolved,
    planDigest: digestConfiguration(resolved),
  }
  return { proposal, text: renderPrepared(proposal) }
}

/**
 * Render the review the owner reads before authorizing anything.
 * @param proposal - prepared proposal.
 * @returns Bounded plain text with the exact apply command on one line.
 */
function renderPrepared(proposal: ConfigurationProposal): string {
  const { resolved } = proposal
  const lines = [
    'Coordination configuration proposal',
    `Activity: ${resolved.activityName} (${resolved.activityId === null ? 'will be created on apply' : `reuse ${resolved.activityId}`})`,
    `Objective: ${resolved.objective}`,
    `Coordinator: ${resolved.coordinatorWorkspacePath} (${resolved.coordinatorWorkspaceId}) · Session ${resolved.coordinatorSessionId}`,
    'Projects:',
  ]
  for (const project of resolved.projects) {
    const workspace = project.workspaceId === null ? 'workspace will be registered on apply' : `workspace ${project.workspaceId}`
    const sessions = project.sessionIds.length === 0
      ? 'no stored Session'
      : `${project.sessionIds.length} stored Session(s) will be linked: ${project.sessionIds.join(', ')}`
    lines.push(`- ${project.title} — ${project.path} — ${workspace}; ${sessions}`)
  }
  lines.push(
    '',
    'Nothing has been written, and this proposal authorizes nothing.',
    'Applying links the coordinator Workspace and this Session, then each project Workspace and its stored Sessions to the Activity.',
    'It does not start, message, or inspect any Session, does not modify any repository, and grants no resource access.',
    '',
    `Proposal digest: ${proposal.planDigest}`,
    'To apply exactly this configuration, the owner runs this single line:',
    `/activity config apply ${JSON.stringify(proposal)}`,
    'The command revalidates every identity and refuses if any material fact changed after this proposal was prepared.',
  )
  return lines.join('\n')
}

/**
 * Parse the owner-supplied proposal. Bounded before parsing so an oversized paste
 * fails as a rejected proposal rather than as a stalled command.
 * @param raw - command input after `config apply`.
 * @returns The validated proposal.
 */
export function parseConfigurationProposal(raw: string): ConfigurationProposal {
  if (Buffer.byteLength(raw, 'utf8') > MAX_CONFIGURATION_PROPOSAL_BYTES) {
    throw new Error(`A configuration proposal must not exceed ${MAX_CONFIGURATION_PROPOSAL_BYTES} bytes. Prepare it again with configure_activity_coordination.`)
  }
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch {
    throw new Error('A configuration proposal must be the exact JSON object the configure_activity_coordination tool returned.')
  }
  const parsed = proposalSchema.safeParse(value)
  if (!parsed.success) {
    throw new Error(`This configuration proposal is invalid: ${parsed.error.issues.map(issue => `${issue.path.join('.')} ${issue.message}`).join('; ')}`)
  }
  return parsed.data
}

/**
 * List the stable material facts that differ between the reviewed proposal and live state.
 *
 * A previously absent identity can be adopted when a retry finds it under the
 * reviewed name or path. An already-reviewed identity, title or material fact
 * that changed is a difference and refuses the apply.
 * @param reviewed - facts echoed by the proposal the owner copied.
 * @param live - facts resolved again immediately before applying.
 * @returns Human-readable differences; empty when the reviewed plan still holds.
 */
function configurationDrift(reviewed: ResolvedConfiguration, live: ResolvedConfiguration): string[] {
  const drift: string[] = []
  if (reviewed.activityId !== null && reviewed.activityId !== live.activityId) drift.push('The existing Activity identity changed.')
  if (reviewed.coordinatorWorkspaceId !== live.coordinatorWorkspaceId) drift.push('The coordinator Workspace identity changed.')
  if (reviewed.activityName !== live.activityName) drift.push(`Activity name is now "${live.activityName}".`)
  if (reviewed.objective !== live.objective) drift.push('The Activity objective changed.')
  if (reviewed.coordinatorWorkspacePath !== live.coordinatorWorkspacePath) drift.push('The coordinator Workspace changed.')
  if (reviewed.coordinatorSessionId !== live.coordinatorSessionId) drift.push('The coordinator Session changed.')
  if (reviewed.projects.length !== live.projects.length) drift.push('The number of project Workspaces changed.')
  for (const [index, project] of live.projects.entries()) {
    const before = reviewed.projects[index]
    if (before === undefined) {
      drift.push(`Project ${index + 1} is new.`)
      continue
    }
    if (before.workspaceId !== null && before.workspaceId !== project.workspaceId) drift.push(`Project ${index + 1} Workspace identity changed.`)
    if (before.title !== project.title) drift.push(`Project ${index + 1} Workspace title changed.`)
    if (before.path !== project.path) drift.push(`Project ${index + 1} path is now "${project.path}".`)
    if (before.sessionIds.join('\n') !== project.sessionIds.join('\n')) {
      drift.push(`Project "${project.title}" stored Sessions changed.`)
    }
  }
  return drift
}

/**
 * Apply one owner-reviewed proposal after revalidating it against live state.
 * @param ctx - Application context with Activity, Workspace, association, and Session services.
 * @param agent - live root caller; must be the Session that prepared the proposal.
 * @param raw - exact proposal JSON the owner supplied to `/activity config apply`.
 * @returns The applied-change summary.
 * @throws when the proposal is invalid, stale, or belongs to another Session.
 */
export async function applyConfiguration(
  ctx: Context,
  agent: Agent,
  raw: string,
): Promise<AppliedConfiguration> {
  const proposal = parseConfigurationProposal(raw)
  requireLiveRootAgent(ctx, agent)
  if (proposal.resolved.coordinatorSessionId !== String(agent.session.id)) {
    throw new Error('This proposal was prepared by a different coordinator Session. Prepare it again in the Session that will coordinate.')
  }
  const live = resolveConfiguration(ctx, agent.session.id, proposal.intent)
  const drift = configurationDrift(proposal.resolved, live)
  if (drift.length > 0 || digestConfiguration(live) !== proposal.planDigest) {
    throw new Error([
      'Nothing was applied: the reviewed configuration no longer matches live state.',
      ...drift.map(item => `- ${item}`),
      'Prepare a fresh proposal with configure_activity_coordination, review it, and apply that one instead.',
    ].join('\n'))
  }

  const created: string[] = []
  const added: string[] = []
  const activity = live.activityId === null
    ? await createActivity(ctx, proposal.intent, created)
    : requireActivity(ctx, live.activityId)
  if (await ctx.homeActivityAssociations.linkWorkspace(activity.id, WorkspaceId(live.coordinatorWorkspaceId))) {
    added.push(`Workspace ${live.coordinatorWorkspaceId}`)
  }
  if (await ctx.homeActivityAssociations.linkSession(activity.id, SessionId(live.coordinatorSessionId))) {
    added.push(`Session ${live.coordinatorSessionId}`)
  }
  for (const project of live.projects) {
    const workspaceId = project.workspaceId === null
      ? await createWorkspace(ctx, project, created)
      : WorkspaceId(project.workspaceId)
    if (await ctx.homeActivityAssociations.linkWorkspace(activity.id, workspaceId)) added.push(`Workspace ${workspaceId}`)
    for (const sessionId of project.sessionIds) {
      if (await ctx.homeActivityAssociations.linkSession(activity.id, SessionId(sessionId))) added.push(`Session ${sessionId}`)
    }
  }
  const links = ctx.homeActivityAssociations.get(activity.id)
  return {
    text: [
      renderApplied(proposal, activity, links, created, added),
      '',
      `Applied. ${created.length === 0 ? 'No new resource was needed.' : `Created: ${created.join(', ')}.`}`,
      `Activity ${String(activity.id)} now links ${links.workspaceIds.length} Workspace(s) and ${links.sessionIds.length} Session(s).`,
    ].join('\n'),
  }
}

function renderApplied(
  proposal: ConfigurationProposal,
  activity: Activity,
  links: { readonly workspaceIds: readonly string[]; readonly sessionIds: readonly string[] },
  created: readonly string[],
  added: readonly string[],
): string {
  const { intent, resolved } = proposal
  return [
    `Activity: ${activity.name} (${String(activity.id)})`,
    `Objective: ${activity.objective}`,
    `Coordinator Workspace: ${resolved.coordinatorWorkspacePath}`,
    `Coordinator Session: ${resolved.coordinatorSessionId}`,
    'Projects:',
    ...intent.projectPaths.map(path => `- ${path}`),
    `Digest applied: ${proposal.planDigest}`,
    created.length === 0 ? 'No new Activity or Workspace was registered.' : `Registered during apply: ${created.join(', ')}.`,
    added.length === 0
      ? 'Every reviewed Workspace and Session was already linked; the links are idempotent.'
      : `New links recorded: ${added.join('; ')}.`,
    `Links now recorded separately: ${links.workspaceIds.length} Workspace(s), ${links.sessionIds.length} Session(s).`,
  ].join('\n')
}

async function createActivity(ctx: Context, intent: ConfigurationIntent, created: string[]): Promise<Activity> {
  const activity = await ctx.homeActivities.create({
    name: intent.activityName,
    objective: intent.objective,
    boundaries: NEW_ACTIVITY_BOUNDARIES,
  })
  created.push(`Activity ${String(activity.id)}`)
  return activity
}

function requireActivity(ctx: Context, activityId: string): Activity {
  const activity = ctx.homeActivities.get(ActivityId(activityId))
  if (activity === undefined) throw new Error('The reviewed Activity no longer exists. Prepare a fresh proposal.')
  return activity
}

async function createWorkspace(
  ctx: Context,
  project: ResolvedConfigurationProject,
  created: string[],
): Promise<WorkspaceId> {
  const workspace = await ctx.workspaceRegistry.create(project.path, project.title)
  created.push(`Workspace ${String(workspace.id)} (${workspace.path})`)
  return workspace.id
}
