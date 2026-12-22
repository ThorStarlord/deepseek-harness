/** Owner-approved skill authoring, usage curation, and an isolated managed-skill provider. */
import type { Context } from '@deepseek-ai/cordis'
import type { PreStepDecision } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-session'
import z from '@deepseek-ai/schemastery'
import { FileSystemSkillProvider } from '@deepseek-ai/dsh-skill-filesystem'
import {
  DEFAULT_MAX_PENDING_PROPOSALS,
  DEFAULT_MAX_SKILL_CHARS,
  DEFAULT_MAX_SUPPORTING_FILE_CHARS,
  MAX_PENDING_PROPOSALS_LIMIT,
  MAX_SKILL_CHARS_LIMIT,
  MAX_SUPPORTING_FILE_CHARS_LIMIT,
  SKILL_PROVIDER_NAME,
  SkillStore,
  resolveSkillAuthoringOptions,
  skillAuthoringError,
  type SkillAcceptance,
  type SkillAuthoringSnapshot,
  type SkillProposalInput,
  type SkillProposalRecord,
} from './store.ts'
import { ManagedSkillProvider } from './provider.ts'
import { registerSkillAuthoringTools } from './tool.ts'

/** Cordis plugin name used by Loader diagnostics. */
export const name = 'tool-skill-authoring'

/** Services required for the isolated provider and model-facing authoring tools. */
export const inject = ['skills', 'tools']

/** Skill proposal port consumed by the proposal-only Superagent Home curator and its owner commands. */
export interface SkillProposalService {
  /** Stage one proposal without requesting owner approval or changing managed skill files. */
  propose(input: SkillProposalInput): Promise<SkillProposalRecord>
  /** Read the managed-skill and proposal ledger for reviewer context. */
  snapshot(): Promise<SkillAuthoringSnapshot>
  /** Read every proposal still awaiting an owner decision. */
  pending(): Promise<SkillProposalRecord[]>
  /** Read one proposal with its status and optional decision. */
  proposal(proposalId: string): Promise<SkillProposalRecord | undefined>
  /** Apply one pending proposal after the store's digest, fingerprint, and conflict checks. */
  accept(proposalId: string): Promise<SkillAcceptance>
  /** Mark one pending proposal rejected without changing managed skill files. */
  reject(proposalId: string): Promise<void>
}

export type { SkillAcceptance, SkillAuthoringSnapshot, SkillProposalInput, SkillProposalRecord } from './store.ts'

/** Deployment-owned isolated root, bounds, and watcher settings. */
export interface Config {
  /** Absolute managed skill root. Defaults to `$DSH_HOME/agent-skills`. */
  directory?: string
  /** Maximum characters in one SKILL.md. Defaults to 100000 and accepts 1..200000. */
  maxSkillChars?: number
  /** Maximum characters in one supporting file. Defaults to 1048576 and accepts 1..2000000. */
  maxSupportingFileChars?: number
  /** Maximum unresolved proposals retained in state. Defaults to 64 and accepts 1..256. */
  maxPendingProposals?: number
  /** Whether the managed root is watched for direct filesystem changes. Defaults to true. */
  watch?: boolean
}

/** Schemastery validation for {@link Config}. */
export const Config: z<Config> = z.object({
  directory: z.string(),
  maxSkillChars: z.number().step(1).min(1).max(MAX_SKILL_CHARS_LIMIT).default(DEFAULT_MAX_SKILL_CHARS),
  maxSupportingFileChars: z.number().step(1).min(1).max(MAX_SUPPORTING_FILE_CHARS_LIMIT).default(DEFAULT_MAX_SUPPORTING_FILE_CHARS),
  maxPendingProposals: z.number().step(1).min(1).max(MAX_PENDING_PROPOSALS_LIMIT).default(DEFAULT_MAX_PENDING_PROPOSALS),
  watch: z.boolean().default(true),
})

/**
 * Register the isolated agent-managed provider, owner-approved authoring tools,
 * and usage observers. The root is independent of project, owner, and bundled
 * skill trees; no background model call is started.
 * @param ctx - plugin context with the skill registry and tool registry.
 * @param config - isolated root, bounds, and watcher settings.
 */
export function apply(ctx: Context, config: Config = {}): void {
  const options = resolveSkillAuthoringOptions(config)
  let invalidate: (() => void) | undefined
  const store = new SkillStore(options, () => { invalidate?.() })
  ctx.provide('superagentSkillProposals', {
    propose: (input: SkillProposalInput) => store.propose(input),
    snapshot: () => store.snapshot(),
    pending: () => store.pendingProposals(),
    proposal: (proposalId: string) => store.proposal(proposalId),
    accept: async (proposalId: string) => {
      const proposal = await store.proposal(proposalId)
      if (proposal === undefined) {
        throw skillAuthoringError('SKILL_PROPOSAL_NOT_FOUND', `no skill proposal has id ${proposalId}`)
      }
      return store.accept(proposal)
    },
    reject: async (proposalId: string) => {
      const proposal = await store.proposal(proposalId)
      if (proposal === undefined) {
        throw skillAuthoringError('SKILL_PROPOSAL_NOT_FOUND', `no skill proposal has id ${proposalId}`)
      }
      await store.recordDecision(proposal, 'rejected', { reason: 'owner rejected via /curator reject' })
    },
  } satisfies SkillProposalService)
  let baseProvider: FileSystemSkillProvider | undefined
  ctx.skills.registerProvider((control) => {
    invalidate = control.invalidate
    baseProvider = new FileSystemSkillProvider(ctx, control, {
      providerName: SKILL_PROVIDER_NAME,
      includeDefaultRoots: false,
      customSkillDirs: [options.directory],
      watch: options.watch,
    })
    return new ManagedSkillProvider(baseProvider, store)
  })
  ctx.effect(function* () {
    yield async () => { await baseProvider?.dispose() }
  }, 'tool-skill-authoring.providerWatcher')
  registerSkillAuthoringTools(ctx, store)

  ctx.on('session/event', (session, event) => {
    if (event.type !== 'tool/call' || event.data.name !== 'skill') return
    let name: unknown
    try {
      const parsed: unknown = JSON.parse(event.data.arguments)
      name = typeof parsed === 'object' && parsed !== null && 'name' in parsed ? parsed.name : undefined
    } catch {
      return
    }
    if (typeof name !== 'string') return
    void store.recordUsage(name, String(session.id)).catch((error: unknown) => {
      ctx.logger.warn(`tool-skill-authoring usage tracking failed: ${String(error)}`)
    })
  })

  ctx.on('agent/pre-step', async ({ agent }, next): Promise<PreStepDecision> => {
    const decision = await next()
    if (decision.kind === 'reject') return decision
    for (const message of decision.messages) {
      const source: unknown = message.source
      if (typeof source !== 'object' || source === null || !('kind' in source) || source.kind !== 'skill-invocation') continue
      const name = 'name' in source && typeof source.name === 'string' ? source.name : undefined
      if (name === undefined) continue
      void store.recordUsage(name, String(agent.session.id)).catch((error: unknown) => {
        ctx.logger.warn(`tool-skill-authoring usage tracking failed: ${String(error)}`)
      })
    }
    return decision
  }, { prepend: true })
}
