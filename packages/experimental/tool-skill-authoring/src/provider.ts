/** Skill provider wrapper for the isolated agent-managed root. */
import type {
  SkillCandidate,
  SkillDefinition,
  SkillLookupOptions,
  SkillProvider,
  SkillProviderObservation,
} from '@deepseek-ai/dsh-skill'
import { FileSystemSkillProvider } from '@deepseek-ai/dsh-skill-filesystem'
import { AGENT_SKILL_RANK, SKILL_PROVIDER_NAME, type SkillStore } from './store.ts'

/**
 * Expose one filesystem root as lower-precedence managed skills. Deprecated and
 * removed entries stay on disk or in the archive but disappear from the catalog.
 */
export class ManagedSkillProvider implements SkillProvider {
  /** Stable provider name used by the skill registry and ledger checks. */
  readonly name = SKILL_PROVIDER_NAME

  /**
   * @param base - filesystem provider restricted to the managed root.
   * @param store - lifecycle ledger that decides which entries are hidden.
   */
  constructor(
    private readonly base: FileSystemSkillProvider,
    private readonly store: SkillStore,
  ) {}

  /**
   * List managed candidates that are not deprecated or removed.
   * @param options - caller cancellation and scope for registry discovery.
   * @returns mapped candidates, or an incomplete observation when the root is unavailable.
   */
  async list(options: SkillLookupOptions): Promise<readonly SkillCandidate[] | SkillProviderObservation> {
    const result = await this.base.list(options)
    const hidden = await this.store.hiddenNames()
    const candidates = (Array.isArray(result) ? result : result.candidates)
      .filter(candidate => !hidden.has(candidate.name))
      .map(candidate => ({
        ...candidate,
        source: 'agent-managed',
        rank: AGENT_SKILL_RANK,
      }))
    return Array.isArray(result) ? candidates : { candidates, complete: result.complete }
  }

  /**
   * Load one candidate through the filesystem provider.
   * @param candidate - candidate previously returned by {@link list}.
   * @param options - caller cancellation.
   * @returns the full skill body or undefined when its file disappeared.
   */
  async get(candidate: SkillCandidate, options: SkillLookupOptions): Promise<SkillDefinition | undefined> {
    return await this.base.get(candidate, options)
  }
}
