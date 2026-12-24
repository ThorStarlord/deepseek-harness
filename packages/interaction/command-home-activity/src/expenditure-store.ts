/**
 * Durable authorization state for estimated-hard expenditure envelopes.
 *
 * The enforcement map is process-local; this table keeps the authorization and
 * settled state so a restarted Host can reconstruct the same envelope instead
 * of silently allowing a fresh spend.
 */
import { z } from 'zod'
import type { Context } from '@deepseek-ai/cordis'
import { defineDomain, domainTable, type Domain, type KvTable } from '@deepseek-ai/dsh-storage-domain'

/** One persisted envelope for a target Session. */
export interface ExpenditureEnvelopeRecord {
  readonly sessionId: string
  readonly responsibilityId: string
  readonly limitTokens: number
  readonly consumedTokens: number
  readonly unknownUsage: boolean
  readonly exhausted: boolean
  /** A provider request was admitted and its settlement is not yet durable. */
  readonly pendingReservation?: boolean | undefined
  /** Authorization came from the client's Session metadata and outranks a composition default. */
  readonly sessionCarried?: boolean | undefined
  readonly updatedAt: string
  /** Coordinating Session that authorized this target envelope, when known. */
  readonly coordinatorId?: string | undefined
  /** Target title used in supervision notices, when known. */
  readonly title?: string | undefined
  /** Activity name used in supervision notices, when known. */
  readonly activityName?: string | undefined
  /** Activity identity used for deterministic status records, when known. */
  readonly activityId?: string | undefined
  /** Owner-issued standing mandate that reserved this envelope's allocation, when known. */
  readonly mandateId?: string | undefined
  /** Exact standing-mandate reservation settled when this envelope is released. */
  readonly mandateReservationId?: string | undefined
}

const recordSchema = z.object({
  sessionId: z.string().min(1).max(256),
  responsibilityId: z.string().min(1).max(128),
  limitTokens: z.number().int().positive().max(2_000_000),
  consumedTokens: z.number().int().nonnegative(),
  unknownUsage: z.boolean(),
  exhausted: z.boolean(),
  pendingReservation: z.boolean().optional(),
  sessionCarried: z.boolean().optional(),
  updatedAt: z.iso.datetime(),
  coordinatorId: z.string().min(1).max(256).optional(),
  title: z.string().min(1).max(200).optional(),
  activityName: z.string().min(1).max(120).optional(),
  activityId: z.string().min(1).max(128).optional(),
  mandateId: z.string().min(1).max(128).optional(),
  mandateReservationId: z.string().min(1).max(128).optional(),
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

/** Read/write access to durable envelope state, opened for each serialized operation. */
export class ExpenditureEnvelopeStore {
  private operationTail: Promise<void> = Promise.resolve()

  constructor(private readonly ctx: Context) {}

  /**
   * Read fresh durable tables so another process's later settlement is visible.
   * @param operation - work performed while both domains are open.
   * @returns the operation's result.
   */
  private async withTables<T>(
    operation: (
      table: KvTable<string, ExpenditureEnvelopeRecord>,
      legacyTable: KvTable<string, ExpenditureEnvelopeRecord>,
    ) => Promise<T>,
  ): Promise<T> {
    const current = await this.ctx.storageDomain.open(expenditureEnvelopeDomain)
    let legacy: Domain<typeof legacyExpenditureEnvelopeDomain> | undefined
    try {
      legacy = await this.ctx.storageDomain.open(legacyExpenditureEnvelopeDomain)
      if (legacy === undefined) throw new Error('The legacy expenditure domain did not open.')
      return await operation(current.table('envelopes'), legacy.table('envelopes'))
    } finally {
      await legacy?.close().catch(() => undefined)
      await current.close().catch(() => undefined)
    }
  }

  /**
   * Read one durable envelope.
   * @param sessionId - target Session identity.
   * @returns the stored record, or undefined when none was authorized.
   */
  async get(sessionId: string): Promise<ExpenditureEnvelopeRecord | undefined> {
    return await this.enqueue(() => this.withTables(async (table, legacy) => {
      const record = await table.get(envelopeStorageKey(sessionId))
      if (record?.sessionId === sessionId) return record
      const legacyRecord = await legacy.get(sessionId)
      return legacyRecord?.sessionId === sessionId ? legacyRecord : undefined
    }))
  }

  /**
   * List every durable envelope after pending writes settle; current records win.
   * @returns all stored envelope records in current-record order.
   */
  async list(): Promise<readonly ExpenditureEnvelopeRecord[]> {
    return await this.enqueue(() => this.withTables(async (table, legacy) => {
      const records = new Map<string, ExpenditureEnvelopeRecord>()
      for (const [, record] of await table.entries()) records.set(record.sessionId, record)
      for (const [, record] of await legacy.entries()) {
        if (!records.has(record.sessionId)) records.set(record.sessionId, record)
      }
      return [...records.values()]
    }))
  }

  /**
   * Replace one durable envelope after an authorization or settlement change.
   * @param record - complete current envelope state.
   */
  async put(record: ExpenditureEnvelopeRecord): Promise<void> {
    await this.enqueue(() => this.withTables(async (table) => {
      await table.put(envelopeStorageKey(record.sessionId), record)
    }))
  }

  /**
   * Remove one envelope after its responsibility is released.
   * @param sessionId - target Session identity.
   */
  async delete(sessionId: string): Promise<void> {
    await this.enqueue(() => this.withTables(async (table, legacy) => {
      await table.delete(envelopeStorageKey(sessionId))
      await legacy.delete(sessionId)
    }))
  }

  /** Serialize operations so a later settlement cannot be overwritten by an earlier one. */
  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.operationTail.then(operation, operation)
    this.operationTail = next.then(() => undefined, () => undefined)
    return next
  }

  /** Wait for pending operations before the Host releases this store. */
  async close(): Promise<void> {
    await this.operationTail
  }
}
