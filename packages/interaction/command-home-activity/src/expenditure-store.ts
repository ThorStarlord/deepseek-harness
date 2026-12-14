/**
 * Durable authorization state for estimated-hard expenditure envelopes.
 *
 * The enforcement map is process-local; this table keeps the authorization and
 * settled state so a restarted Host can reconstruct the same envelope instead
 * of silently allowing a fresh spend.
 */
import { z } from 'zod'
import type { Context } from '@deepseek-ai/cordis'
import { defineDomain, domainTable, type KvTable } from '@deepseek-ai/dsh-storage-domain'

/** One persisted envelope for a target Session. */
export interface ExpenditureEnvelopeRecord {
  readonly sessionId: string
  readonly responsibilityId: string
  readonly limitTokens: number
  readonly consumedTokens: number
  readonly unknownUsage: boolean
  readonly exhausted: boolean
  readonly updatedAt: string
  /** Coordinating Session that authorized this target envelope, when known. */
  readonly coordinatorId?: string | undefined
  /** Target title used in supervision notices, when known. */
  readonly title?: string | undefined
  /** Activity name used in supervision notices, when known. */
  readonly activityName?: string | undefined
  /** Activity identity used for deterministic status records, when known. */
  readonly activityId?: string | undefined
}

const recordSchema = z.object({
  sessionId: z.string().min(1).max(256),
  responsibilityId: z.string().min(1).max(128),
  limitTokens: z.number().int().positive().max(2_000_000),
  consumedTokens: z.number().int().nonnegative(),
  unknownUsage: z.boolean(),
  exhausted: z.boolean(),
  updatedAt: z.iso.datetime(),
  coordinatorId: z.string().min(1).max(256).optional(),
  title: z.string().min(1).max(200).optional(),
  activityName: z.string().min(1).max(120).optional(),
  activityId: z.string().min(1).max(128).optional(),
}).strict() satisfies z.ZodType<ExpenditureEnvelopeRecord>

const envelopeTables = {
  envelopes: domainTable<string, ExpenditureEnvelopeRecord>(recordSchema),
}

/** Original whole-file domain retained as the legacy read source. */
const legacyExpenditureEnvelopeDomain = defineDomain({
  name: 'command_home_activity_expenditure',
  version: 1,
  tables: envelopeTables,
})

/** Additive durable table owned by the objective route. */
export const expenditureEnvelopeDomain = defineDomain({
  name: 'command_home_activity_expenditure_v2',
  version: 1,
  layout: 'per-record',
  tables: envelopeTables,
})

/** Per-record keys must be path-safe; preserve ordinary safe ids and encode every other id. */
function envelopeStorageKey(sessionId: string): string {
  if (/^[a-zA-Z0-9_-]+$/.test(sessionId) && !sessionId.startsWith('z')) return sessionId
  return `z${Buffer.from(sessionId, 'utf8').toString('base64url')}`
}

/** Read/write access to durable envelope state, opened lazily on first use. */
export class ExpenditureEnvelopeStore {
  private table: KvTable<string, ExpenditureEnvelopeRecord> | undefined
  private legacyTable: KvTable<string, ExpenditureEnvelopeRecord> | undefined
  private opening: Promise<KvTable<string, ExpenditureEnvelopeRecord>> | undefined
  private operationTail: Promise<void> = Promise.resolve()
  private domain: Awaited<ReturnType<Context['storageDomain']['open']>> | undefined
  private legacyDomain: Awaited<ReturnType<Context['storageDomain']['open']>> | undefined

  constructor(private readonly ctx: Context) {}

  /** Open the current per-record domain and the legacy whole-file domain once. */
  private async open(): Promise<KvTable<string, ExpenditureEnvelopeRecord>> {
    this.opening ??= (async () => {
      let domain: Awaited<ReturnType<Context['storageDomain']['open']>> | undefined
      let legacyDomain: Awaited<ReturnType<Context['storageDomain']['open']>> | undefined
      try {
        domain = await this.ctx.storageDomain.open(expenditureEnvelopeDomain)
        legacyDomain = await this.ctx.storageDomain.open(legacyExpenditureEnvelopeDomain)
      } catch (error: unknown) {
        await domain?.close().catch(() => undefined)
        await legacyDomain?.close().catch(() => undefined)
        throw error
      }
      this.domain = domain
      this.table = domain.table('envelopes')
      this.legacyDomain = legacyDomain
      this.legacyTable = legacyDomain.table('envelopes')
      return this.table
    })().catch((error: unknown) => {
      this.opening = undefined
      throw error
    })
    return this.opening
  }

  /**
   * Read one durable envelope.
   * @param sessionId - target Session identity.
   * @returns the stored record, or undefined when none was authorized.
   */
  async get(sessionId: string): Promise<ExpenditureEnvelopeRecord | undefined> {
    await this.operationTail
    const table = await this.open()
    const record = await table.get(envelopeStorageKey(sessionId))
    if (record?.sessionId === sessionId) return record
    const legacy = await this.legacyTable?.get(sessionId)
    return legacy?.sessionId === sessionId ? legacy : undefined
  }

  /** List every durable envelope after pending writes settle; current records win. */
  async list(): Promise<readonly ExpenditureEnvelopeRecord[]> {
    await this.operationTail
    const table = await this.open()
    const records = new Map<string, ExpenditureEnvelopeRecord>()
    for (const [, record] of await table.entries()) records.set(record.sessionId, record)
    for (const [, record] of await this.legacyTable?.entries() ?? []) {
      if (!records.has(record.sessionId)) records.set(record.sessionId, record)
    }
    return [...records.values()]
  }

  /**
   * Replace one durable envelope after an authorization or settlement change.
   * @param record - complete current envelope state.
   */
  async put(record: ExpenditureEnvelopeRecord): Promise<void> {
    await this.enqueue(async () => { await (await this.open()).put(envelopeStorageKey(record.sessionId), record) })
  }

  /**
   * Remove one envelope after its responsibility is released.
   * @param sessionId - target Session identity.
   */
  async delete(sessionId: string): Promise<void> {
    await this.enqueue(async () => {
      await (await this.open()).delete(envelopeStorageKey(sessionId))
      await this.legacyTable?.delete(sessionId)
    })
  }

  /** Serialize writes so a later settlement cannot be overwritten by an earlier one. */
  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.operationTail.then(operation, operation)
    this.operationTail = next.then(() => undefined, () => undefined)
    return next
  }

  /** Close the storage domain, if it was opened. */
  async close(): Promise<void> {
    await this.domain?.close()
    await this.legacyDomain?.close()
    this.domain = undefined
    this.legacyDomain = undefined
    this.table = undefined
    this.legacyTable = undefined
    this.opening = undefined
  }
}
