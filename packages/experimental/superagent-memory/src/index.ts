/** Developmental memory context and owner-approved proposals for Superagent Home.
 * The store reads global MEMORY.md and USER.md plus one MEMORY.md per linked
 * Activity, freezes one snapshot per Session, and keeps the text explicitly
 * non-authoritative. When the optional proposal tool is enabled, model turns
 * may stage add/patch/supersede proposals but accepted memory changes only
 * after the owner allows that exact proposal through the approval seam.
 * @module @deepseek-ai/dsh-superagent-memory
 */
import type { Context } from '@deepseek-ai/cordis'
import type { Session, SessionId } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-home-activity'
import type {} from '@deepseek-ai/dsh-home-activity/associations'
import type {} from '@deepseek-ai/dsh-system-prompt'
import z from '@deepseek-ai/schemastery'
import {
  DEFAULT_MAX_CHARS,
  DEFAULT_MAX_ENTRY_CHARS,
  DEFAULT_MAX_FILE_CHARS,
  DEFAULT_MAX_PENDING_PROPOSALS,
  DEFAULT_MAX_TOTAL_CHARS,
  DEFAULT_MEMORY_SHARE,
  MAX_CHARS_LIMIT,
  MAX_ENTRY_CHARS_LIMIT,
  MAX_FILE_CHARS_LIMIT,
  MAX_MEMORY_SHARE,
  MAX_PENDING_PROPOSALS_LIMIT,
  MAX_TOTAL_CHARS_LIMIT,
  MIN_ENTRY_CHARS,
  MIN_FILE_CHARS,
  MIN_MEMORY_SHARE,
  MemoryStore,
  memoryError,
  resolveMemoryStoreOptions,
  type MemoryActivityRef,
  type MemoryAcceptance,
  type MemoryProposalInput,
  type MemoryProposalRecord,
  type MemoryProposalState,
  type MemorySnapshot,
  type MemorySnapshotOptions,
} from './store.ts'
import { registerMemoryProposalTool } from './tool.ts'

export type {
  MemoryActivityRef,
  MemoryAcceptance,
  MemoryProposalInput,
  MemoryProposalRecord,
  MemoryProposalState,
  MemorySnapshotOptions,
} from './store.ts'

/** Memory proposal port consumed by the proposal-only Superagent Home curator and its owner commands. */
export interface MemoryProposalService {
  /** Stage one proposal without requesting owner approval or changing accepted memory. */
  propose(input: MemoryProposalInput): Promise<MemoryProposalRecord>
  /** Render the current accepted snapshot, including stable entry ids, for one source Session. */
  snapshotForSession(sessionId: SessionId): string
  /** Saved Activity ids currently linked to one source Session. */
  linkedActivityIds(sessionId: SessionId): string[]
  /** Read every proposal without a decision, in staging order. */
  pending(): MemoryProposalRecord[]
  /** Read one proposal with its optional decision from the durable audit log. */
  proposal(proposalId: string): MemoryProposalState | undefined
  /** Apply one pending proposal after the store's digest, hash, and conflict checks. */
  accept(proposalId: string): Promise<MemoryAcceptance>
  /** Mark one pending proposal rejected without changing accepted memory. */
  reject(proposalId: string): Promise<void>
}

/** Cordis plugin name used by Loader diagnostics. */
export const name = 'superagent-memory'

/** Prompt-registry service required for the Session-scoped section. */
export const inject = ['systemPrompt']

/** Deployment-owned memory-file, quota, cap, and proposal-tool settings. */
export interface Config {
  /** Absolute directory holding accepted memory and its internal audit files. Defaults to `$DSH_HOME/memories`. */
  directory?: string
  /** Total rendered character cap. Defaults to 4000 and accepts 1..16000. */
  maxChars?: number
  /** Combined global and Activity MEMORY share of rendered content. Defaults to 0.65 and accepts 0.1..0.9. */
  memoryShare?: number
  /** Maximum characters in one accepted entry. Defaults to 1200 and accepts 64..8000. */
  maxEntryChars?: number
  /** Maximum characters in one accepted memory file. Defaults to 8000, accepts 512..32000, and must exceed maxEntryChars. */
  maxFileChars?: number
  /** Maximum characters across all accepted memory files. Defaults to 16000, accepts 512..64000, and must be at least maxFileChars. */
  maxTotalChars?: number
  /** Maximum unresolved proposals retained by the store. Defaults to 64 and accepts 1..256. */
  maxPendingProposals?: number
  /** Enable the owner-approved memory proposal tool. Defaults to false; the Superagent Home optional bundle enables it. */
  proposals?: boolean
}

/** Schemastery validation for {@link Config}. */
export const Config: z<Config> = z.object({
  directory: z.string(),
  maxChars: z.number().step(1).min(1).max(MAX_CHARS_LIMIT).default(DEFAULT_MAX_CHARS),
  memoryShare: z.number().min(MIN_MEMORY_SHARE).max(MAX_MEMORY_SHARE).default(DEFAULT_MEMORY_SHARE),
  maxEntryChars: z.number().step(1).min(MIN_ENTRY_CHARS).max(MAX_ENTRY_CHARS_LIMIT).default(DEFAULT_MAX_ENTRY_CHARS),
  maxFileChars: z.number().step(1).min(MIN_FILE_CHARS).max(MAX_FILE_CHARS_LIMIT).default(DEFAULT_MAX_FILE_CHARS),
  maxTotalChars: z.number().step(1).min(MIN_FILE_CHARS).max(MAX_TOTAL_CHARS_LIMIT).default(DEFAULT_MAX_TOTAL_CHARS),
  maxPendingProposals: z.number().step(1).min(1).max(MAX_PENDING_PROPOSALS_LIMIT).default(DEFAULT_MAX_PENDING_PROPOSALS),
  proposals: z.boolean().default(false),
})

function linkedActivities(ctx: Context, sessionId: SessionId): MemoryActivityRef[] {
  const activities = ctx.get('homeActivities')
  const associations = ctx.get('homeActivityAssociations')
  if (activities === undefined || associations === undefined) return []
  const linked: MemoryActivityRef[] = []
  for (const activity of activities.list()) {
    if (associations.get(activity.id).sessionIds.includes(sessionId)) linked.push({ id: String(activity.id) })
  }
  return linked
}

/**
 * Render a frozen, bounded, threat-filtered memory snapshot for one Session.
 * @param options - memory directory and character quotas.
 * @returns the rendered prompt text, or an empty string when no file is readable.
 */
export function renderMemorySnapshot(options: MemorySnapshotOptions): string {
  const { includeIds, linkedActivities: activities, ...config } = options
  const resolved = resolveMemoryStoreOptions(config)
  return new MemoryStore(resolved).renderSnapshot({
    ...includeIds === undefined ? {} : { includeIds },
    ...activities === undefined ? {} : { linkedActivities: activities },
  }).text
}

/**
 * Register one stable prompt section per Session and, when enabled, the
 * owner-approved proposal tool.
 * @param ctx - plugin context that owns the prompt-section and tool registrations.
 * @param config - memory directory, quotas, and proposal-tool setting.
 */
export function apply(ctx: Context, config: Config): void {
  const options = resolveMemoryStoreOptions(config)
  const store = new MemoryStore(options)
  const snapshots = new WeakMap<Session, MemorySnapshot>()
  ctx.provide('superagentMemoryProposals', {
    propose: (input: MemoryProposalInput) => store.propose(input),
    snapshotForSession: (sessionId: SessionId) => store.renderSnapshot({
      includeIds: true,
      linkedActivities: linkedActivities(ctx, sessionId),
    }).text,
    linkedActivityIds: (sessionId: SessionId) => linkedActivities(ctx, sessionId).map(activity => activity.id),
    pending: () => store.pendingProposals(),
    proposal: (proposalId: string) => store.proposal(proposalId),
    accept: async (proposalId: string) => {
      const state = store.proposal(proposalId)
      if (state === undefined) {
        throw memoryError('MEMORY_PROPOSAL_NOT_FOUND', `no memory proposal has id ${proposalId}`)
      }
      return store.accept(state.proposal)
    },
    reject: async (proposalId: string) => {
      const state = store.proposal(proposalId)
      if (state === undefined) {
        throw memoryError('MEMORY_PROPOSAL_NOT_FOUND', `no memory proposal has id ${proposalId}`)
      }
      await store.recordDecision(state.proposal, 'rejected', { reason: 'owner rejected via /curator reject' })
    },
  } satisfies MemoryProposalService)
  ctx.effect(() => ctx.systemPrompt.section({
    name: 'superagent:developmental-memory',
    order: 850,
    interpolate: false,
    text: (assembly) => {
      const agent = assembly.agent
      if (agent === undefined) return ''
      const session = agent.session
      let snapshot = snapshots.get(session)
      if (snapshot === undefined) {
        snapshot = store.renderSnapshot({
          includeIds: options.proposals,
          linkedActivities: linkedActivities(ctx, session.id),
        })
        snapshots.set(session, snapshot)
        if (snapshot.blocked > 0) {
          const count = snapshot.blocked
          ctx.logger.warn(
            `superagent-memory: omitted ${count} memory ${count === 1 ? 'entry' : 'entries'} `
            + `after threat scan for session ${String(session.id)}`,
          )
        }
        if (snapshot.oversized > 0) {
          const count = snapshot.oversized
          ctx.logger.warn(
            `superagent-memory: omitted ${count} memory ${count === 1 ? 'entry' : 'entries'} `
            + `after capacity limits for session ${String(session.id)}`,
          )
        }
      }
      return snapshot.text
    },
  }))
  if (options.proposals) registerMemoryProposalTool(ctx, store)
}
