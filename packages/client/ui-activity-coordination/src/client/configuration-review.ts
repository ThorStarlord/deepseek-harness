/** Read an exact native setup-tool result; a model paraphrase is not a configuration source. */
import type { SessionBinding } from '@deepseek-ai/dsh-api-session-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'

const PREFIX = '/activity config apply '
const TOOL = 'configure_activity_coordination'
const MAX_BYTES = 16_384

/** A configuration that the owner may inspect; the Host still validates the original command. */
export interface PreparedConfigurationReview {
  readonly eventSeq: number
  readonly command: string
  readonly activityName: string
  readonly objective: string
  readonly activityId: string | null
  readonly coordinatorWorkspacePath: string
  readonly coordinatorWorkspaceId: string
  readonly coordinatorSessionId: string
  readonly projects: readonly ConfigurationProject[]
  readonly review: string
}

interface ConfigurationProject {
  readonly title: string
  readonly path: string
  readonly workspaceId: string | null
  readonly sessionIds: readonly string[]
}

/** Result of one owner apply request; `uncertain` means the command's outcome is unknown rather than failed. */
export type ConfigurationApplyResult = {
  readonly status: 'applied' | 'refused' | 'uncertain'
  readonly message?: string
}

/** Command actions the owner review panel calls for one Session; the Host still validates the exact proposal that apply sends. */
export interface ConfigurationReviewActions {
  /** Read the latest native proposal, loading older Session history when the visible window has evicted it. */
  readonly read: () => PreparedConfigurationReview | undefined | Promise<PreparedConfigurationReview | undefined>
  readonly apply: (review: PreparedConfigurationReview) => Promise<ConfigurationApplyResult>
  /** Display-only title for a stored Session; the exact id in the proposal remains authoritative. */
  readonly sessionTitle?: (sessionId: string) => string | undefined
}

type Entries = ReturnType<SessionBinding['eventSource']['getSnapshot']>['entries']

/** Find the newest preparation call and its successful durable result in this Session window.
 * A later failed or unfinished preparation invalidates the earlier suggestion.
 * @param entries - the existing authenticated Client event window.
 * @param sessionId - the exact coordinator Session to which the proposal belongs.
 * @returns a reviewable proposal, or undefined if its native source is incomplete or ambiguous.
 */
export function preparedConfiguration(entries: Entries, sessionId: SessionId): PreparedConfigurationReview | undefined {
  let callId: string | undefined
  let selected: PreparedConfigurationReview | undefined
  for (const entry of entries) {
    if (entry.type !== 'event') continue
    const event = entry.event
    if (event.type === 'tool/call' && event.data.name === TOOL) {
      callId = String(event.data.callId)
      selected = undefined
    }
    if (event.type !== 'tool/result' || callId === undefined
      || String(event.data.message.source.callId) !== callId) continue
    selected = undefined
    const message = event.data.message
    if (event.data.error !== undefined || message.isError === true || message.content.length !== 1) continue
    const block = message.content[0]
    if (block?.type !== 'text') continue
    selected = parsePreparedConfiguration(block.text, sessionId, event.seq)
  }
  return selected
}

/** Parse the exact command emitted by the native preparation tool, not a reconstructed one.
 * @param text - the successful tool result's single text block.
 * @param sessionId - current coordinator Session.
 * @param eventSeq - source event identity.
 * @returns a complete review or undefined.
 */
export function parsePreparedConfiguration(text: string, sessionId: SessionId, eventSeq: number): PreparedConfigurationReview | undefined {
  const commands = text.split(/\r?\n/u).filter(line => line.startsWith(PREFIX))
  const command = commands[0]
  if (commands.length !== 1 || command === undefined) return undefined
  const raw = command.slice(PREFIX.length)
  if (new TextEncoder().encode(raw).length > MAX_BYTES) return undefined
  let value: unknown
  try { value = JSON.parse(raw) } catch { return undefined }
  if (!record(value) || value.recordType !== 'activity-configuration-proposal'
    || value.schemaVersion !== 1 || typeof value.planDigest !== 'string'
    || !/^sha256:[0-9a-f]{64}$/u.test(value.planDigest)
    || !record(value.resolved) || !record(value.intent)) return undefined
  const resolved = value.resolved
  const intent = value.intent
  if (resolved.coordinatorSessionId !== sessionId
    || !nonempty(resolved.activityName) || !nonempty(resolved.objective)
    || resolved.activityName !== intent.activityName || resolved.objective !== intent.objective
    || !nullableIdentity(resolved.activityId)
    || !nonempty(resolved.coordinatorWorkspacePath) || !nonempty(resolved.coordinatorWorkspaceId)
    || !Array.isArray(resolved.projects) || resolved.projects.length === 0 || resolved.projects.length > 8
    || !Array.isArray(intent.projectPaths) || intent.projectPaths.length !== resolved.projects.length) return undefined
  const projects: ConfigurationProject[] = []
  for (const [index, project] of (resolved.projects as unknown[]).entries()) {
    if (!record(project) || !nonempty(project.title) || !nonempty(project.path)
      || project.path !== intent.projectPaths[index] || !nullableIdentity(project.workspaceId)
      || !Array.isArray(project.sessionIds) || project.sessionIds.length > 64
      || !project.sessionIds.every(nonempty)) return undefined
    projects.push({ title: project.title, path: project.path, workspaceId: project.workspaceId, sessionIds: project.sessionIds })
  }
  // Show readable material facts plus the complete exact payload for inspection.
  // Preserve the original command bytes for the authenticated Host to validate independently.
  return {
    eventSeq, command,
    activityName: resolved.activityName,
    objective: resolved.objective,
    activityId: resolved.activityId,
    coordinatorWorkspacePath: resolved.coordinatorWorkspacePath,
    coordinatorWorkspaceId: resolved.coordinatorWorkspaceId,
    coordinatorSessionId: sessionId,
    projects,
    review: JSON.stringify(value, null, 2),
  }
}

function nonempty(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

function nullableIdentity(value: unknown): value is string | null {
  return value === null || nonempty(value)
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
