/** Versioned host-only sidecar for objective implementation baseline evidence. */
import { z } from 'zod'
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'

/** Immutable dispatch-time repository evidence for one bounded responsibility. */
export const objectiveBaselineSchema = z.object({
  activityId: z.uuid(),
  responsibilityId: z.uuid(),
  root: z.string().min(1).max(1024),
  head: z.string().regex(/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/u),
  entries: z.array(z.object({
    path: z.string().min(1).max(4096),
    fingerprint: z.string().regex(/^[a-f0-9]{64}$/u),
  }).strict()).max(50_000),
}).strict()

/** Validated objective baseline row keyed by the exact responsibility. */
export type ObjectiveBaseline = z.infer<typeof objectiveBaselineSchema>

/** Separate domain: existing strict responsibility fact generations stay unchanged. */
export const objectiveBaselinesDomain = defineDomain({
  name: 'home_activity_objective_baselines',
  version: 1,
  tables: { baselines: domainTable<string, ObjectiveBaseline>(objectiveBaselineSchema) },
})
