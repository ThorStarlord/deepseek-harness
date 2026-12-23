/**
 * Durable bounded standing mandates and their cumulative expenditure reservations.
 *
 * The mandate is an owner-issued authorization for one Activity and one supervising
 * Session. It does not replace per-responsibility facts; it supplies a bounded
 * authority under which a later responsibility may be dispatched. Reservations
 * are the single cumulative-allocation ledger: one row is reserved before a target
 * prompt is admitted and settled from that target Session's provider usage.
 */
import { randomUUID } from 'node:crypto'
import { closeSync, mkdirSync, openSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { z } from 'zod'
import type { Context } from '@deepseek-ai/cordis'
import { defineDomain, domainTable, type KvTable } from '@deepseek-ai/dsh-storage-domain'

/** Responsibility authority kinds a bounded standing mandate currently supports. */
export const STANDING_MANDATE_CHANGE_KINDS = ['read-only', 'analysis'] as const

/** One permitted responsibility authority under a standing mandate. */
export type StandingMandateChangeKind = (typeof STANDING_MANDATE_CHANGE_KINDS)[number]

/** Largest allocation accepted for one bounded mandate. */
export const MAX_STANDING_MANDATE_ALLOCATION = 2_000_000

/** Largest duration accepted for a bounded mandate. */
export const MAX_STANDING_MANDATE_DURATION_MS = 30 * 24 * 60 * 60 * 1_000

/** An owner-issued authorization for bounded repeated supervision by one Session. */
export interface StandingMandateRecord {
  readonly id: string
  readonly activityId: string
  readonly label: string
  readonly supervisorSessionId: string
  readonly workspaceIds: readonly string[]
  readonly targetSessionIds: readonly string[]
  readonly allowedChangeKinds: readonly StandingMandateChangeKind[]
  readonly allocationTokens: number
  readonly issuedAt: string
  readonly expiresAt: string
  readonly principal: { readonly kind: 'owner' }
  readonly revokedAt?: string | undefined
}

/** One reservation of cumulative mandate allocation for one target responsibility. */
export interface StandingMandateReservationRecord {
  readonly id: string
  readonly mandateId: string
  readonly activityId: string
  readonly supervisorSessionId: string
  readonly targetSessionId: string
  readonly amountTokens: number
  readonly consumedTokens: number
  readonly unknownUsage: boolean
  readonly createdAt: string
  readonly settledAt?: string | undefined
  readonly responsibilityId?: string | undefined
}

/** A bounded standing-mandate refusal with a stable reason category. */
export type StandingMandateErrorCode =
  | 'unknown-mandate'
  | 'unknown-reservation'
  | 'inactive'
  | 'unknown-usage'
  | 'oversubscribed'
  | 'duplicate-active'
  | 'invalid-input'
  | 'ownership'
  | 'storage'

/** Expected standing-mandate refusal. */
export class StandingMandateError extends Error {
  /** @param code - Stable rejection category. @param message - User-readable reason. */
  constructor(readonly code: StandingMandateErrorCode, message: string) {
    super(message)
    this.name = 'StandingMandateError'
  }
}

const safeLine = z.string().trim().min(1).regex(/^[^\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+$/u)
const idSchema = z.uuid()
const sessionIdSchema = z.string().trim().min(1).max(256).regex(/^\S+$/u)
const workspaceIdSchema = z.uuid()
const changeKindSchema = z.enum(STANDING_MANDATE_CHANGE_KINDS)

const mandateSchema = z.object({
  id: idSchema,
  activityId: idSchema,
  label: safeLine.max(120),
  supervisorSessionId: sessionIdSchema,
  workspaceIds: z.array(workspaceIdSchema).min(1).max(4),
  targetSessionIds: z.array(sessionIdSchema).min(1).max(4),
  allowedChangeKinds: z.array(changeKindSchema).min(1).max(2),
  allocationTokens: z.number().int().positive().max(MAX_STANDING_MANDATE_ALLOCATION),
  issuedAt: z.iso.datetime(),
  expiresAt: z.iso.datetime(),
  principal: z.object({ kind: z.literal('owner') }).strict(),
  revokedAt: z.iso.datetime().optional(),
}).strict() satisfies z.ZodType<StandingMandateRecord>

const reservationSchema = z.object({
  id: idSchema,
  mandateId: idSchema,
  activityId: idSchema,
  supervisorSessionId: sessionIdSchema,
  targetSessionId: sessionIdSchema,
  amountTokens: z.number().int().positive().max(MAX_STANDING_MANDATE_ALLOCATION),
  consumedTokens: z.number().int().nonnegative(),
  unknownUsage: z.boolean(),
  createdAt: z.iso.datetime(),
  settledAt: z.iso.datetime().optional(),
  responsibilityId: z.string().trim().min(1).max(128).optional(),
}).strict() satisfies z.ZodType<StandingMandateReservationRecord>

/** Additive durable mandate and reservation tables. */
export const standingMandateDomain = defineDomain({
  name: 'command_home_activity_standing_mandates',
  version: 1,
  layout: 'per-record',
  tables: {
    mandates: domainTable<string, StandingMandateRecord>(mandateSchema),
    reservations: domainTable<string, StandingMandateReservationRecord>(reservationSchema),
  },
})

/** One durable view of the current cumulative allocation position. */
export interface StandingMandateSummary {
  readonly mandate: StandingMandateRecord
  readonly reservedTokens: number
  readonly settledTokens: number
  readonly availableTokens: number
  readonly unknownUsage: boolean
  readonly active: boolean
  readonly reservations: readonly StandingMandateReservationRecord[]
}

/** Input for creating one owner-issued standing mandate. */
export interface CreateStandingMandateInput {
  readonly activityId: string
  readonly label: string
  readonly supervisorSessionId: string
  readonly workspaceIds: readonly string[]
  readonly targetSessionIds: readonly string[]
  readonly allowedChangeKinds: readonly StandingMandateChangeKind[]
  readonly allocationTokens: number
  readonly expiresAt: string
}

function isoNow(now: Date): string {
  return now.toISOString()
}

function validateMandate(record: StandingMandateRecord): StandingMandateRecord {
  const parsed = mandateSchema.safeParse(record)
  if (!parsed.success) throw new StandingMandateError('invalid-input', parsed.error.issues.map(issue => issue.message).join('; '))
  const issued = Date.parse(parsed.data.issuedAt)
  const expires = Date.parse(parsed.data.expiresAt)
  if (!(expires > issued)) throw new StandingMandateError('invalid-input', 'Mandate expiry must be later than its issue time.')
  if (expires - issued > MAX_STANDING_MANDATE_DURATION_MS) {
    throw new StandingMandateError('invalid-input', 'Mandate duration must not exceed 30 days.')
  }
  if (new Set(parsed.data.workspaceIds).size !== parsed.data.workspaceIds.length) {
    throw new StandingMandateError('invalid-input', 'Mandate workspace ids must be unique.')
  }
  if (new Set(parsed.data.targetSessionIds).size !== parsed.data.targetSessionIds.length) {
    throw new StandingMandateError('invalid-input', 'Mandate target Session ids must be unique.')
  }
  if (new Set(parsed.data.allowedChangeKinds).size !== parsed.data.allowedChangeKinds.length) {
    throw new StandingMandateError('invalid-input', 'Mandate change kinds must be unique.')
  }
  return parsed.data
}

function processAlive(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error: unknown) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/** One exclusive-owner Host lock, held for the lifetime of the mandate store. */
interface ExclusiveOwnerLock {
  release(): void
}

function acquireExclusiveOwnerLock(path: string): ExclusiveOwnerLock {
  mkdirSync(dirname(path), { recursive: true })
  const token = randomUUID()
  const payload = JSON.stringify({ pid: process.pid, token, acquiredAt: new Date().toISOString() })
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const descriptor = openSync(path, 'wx')
      try {
        writeFileSync(descriptor, payload, 'utf8')
      } finally {
        closeSync(descriptor)
      }
      return {
        release(): void {
          try {
            if (readFileSync(path, 'utf8') === payload) unlinkSync(path)
          } catch (error: unknown) {
            if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
              throw new StandingMandateError('ownership', `The standing-mandate Host lock could not be released: ${error instanceof Error ? error.message : 'unknown failure'}.`)
            }
          }
        },
      }
    } catch (error: unknown) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
        throw new StandingMandateError('ownership', `The standing-mandate Host lock could not be established: ${error instanceof Error ? error.message : 'unknown failure'}.`)
      }
      let holderPid: number | undefined
      try {
        const holder = JSON.parse(readFileSync(path, 'utf8')) as { pid?: unknown }
        if (typeof holder.pid === 'number') holderPid = holder.pid
      } catch {
        // An unreadable lock is never silently replaced: a live Host may have
        // been interrupted between creating and writing the ownership record.
        throw new StandingMandateError('ownership', `The standing-mandate Host lock at ${path} is unreadable. If no other Host is running, remove that file and retry.`)
      }
      if (holderPid === undefined) {
        throw new StandingMandateError('ownership', `The standing-mandate Host lock at ${path} has no valid owner pid. If no other Host is running, remove that file and retry.`)
      }
      if (processAlive(holderPid)) {
        throw new StandingMandateError('ownership', `Another DSH Host (pid ${holderPid}) owns this standing-mandate home; only one exclusive-owner Host may issue or dispatch mandates for it.`)
      }
      if (attempt === 0) {
        try {
          unlinkSync(path)
        } catch (unlinkError: unknown) {
          if ((unlinkError as NodeJS.ErrnoException).code !== 'ENOENT') {
            throw new StandingMandateError('ownership', `The stale standing-mandate Host lock at ${path} could not be removed: ${unlinkError instanceof Error ? unlinkError.message : 'unknown failure'}.`)
          }
        }
        continue
      }
      throw new StandingMandateError('ownership', `The standing-mandate Host lock at ${path} was reacquired by another Host.`)
    }
  }
  throw new StandingMandateError('ownership', `The standing-mandate Host lock at ${path} could not be established.`)
}

/** Read/write access to the mandate and reservation tables, serialized per store instance. */
export class StandingMandateStore {
  private operationTail: Promise<void> = Promise.resolve()
  private ownerLock: ExclusiveOwnerLock | undefined

  constructor(private readonly ctx: Context, options: { exclusiveOwnerLockPath?: string } = {}) {
    if (options.exclusiveOwnerLockPath !== undefined) {
      this.ownerLock = acquireExclusiveOwnerLock(options.exclusiveOwnerLockPath)
    }
  }

  private async withTables<T>(
    operation: (
      mandates: KvTable<string, StandingMandateRecord>,
      reservations: KvTable<string, StandingMandateReservationRecord>,
    ) => Promise<T> | T,
  ): Promise<T> {
    const current = await this.ctx.storageDomain.open(standingMandateDomain)
    try {
      return await operation(current.table('mandates'), current.table('reservations'))
    } finally {
      await current.close().catch(() => undefined)
    }
  }

  /**
   * Issue one new owner-authorized mandate after checking for an active mandate on this Activity.
   * @param input - owner-issued mandate fields.
   * @param now - clock used for issue and expiry checks.
   * @returns the persisted mandate record.
   */
  async create(input: CreateStandingMandateInput, now = new Date()): Promise<StandingMandateRecord> {
    const issuedAt = isoNow(now)
    const record = validateMandate({
      ...input,
      id: randomUUID(),
      issuedAt,
      principal: { kind: 'owner' },
    })
    return await this.enqueue(async () => await this.withTables(async (mandates, reservations) => {
      const existing = this.activeRecords(mandates, reservations, record.activityId, now)
      if (existing.length > 0) {
        throw new StandingMandateError('duplicate-active', `Activity ${record.activityId} already has an active standing mandate (${existing[0]?.mandate.id}). Revoke it or let it expire before issuing another.`)
      }
      await mandates.put(record.id, record)
      return record
    }))
  }

  /**
   * Read one mandate by exact identity.
   * @param id - mandate identity.
   * @param now - clock used for expiry checks.
   * @returns the mandate summary, or undefined when absent.
   */
  async get(id: string, now = new Date()): Promise<StandingMandateSummary | undefined> {
    return await this.enqueue(() => this.withTables((mandates, reservations) => {
      const mandate = mandates.get(id)
      if (mandate === undefined) return undefined
      return this.summarize(mandate, reservations, now)
    }))
  }

  /**
   * List every mandate with its current cumulative allocation summary.
   * @param now - clock used for expiry checks.
   * @returns mandate summaries in newest-issued-first order.
   */
  async list(now = new Date()): Promise<readonly StandingMandateSummary[]> {
    return await this.enqueue(() => this.withTables((mandates, reservations) => {
      const result: StandingMandateSummary[] = []
      for (const [, mandate] of mandates.entries()) result.push(this.summarize(mandate, reservations, now))
      return result.sort((left, right) => right.mandate.issuedAt.localeCompare(left.mandate.issuedAt))
    }))
  }

  /**
   * Revoke a mandate prospectively; existing reservations still settle.
   * @param id - mandate identity.
   * @param now - clock recorded as the revocation time.
   * @returns the revoked mandate record.
   */
  async revoke(id: string, now = new Date()): Promise<StandingMandateRecord> {
    return await this.enqueue(async () => await this.withTables(async (mandates) => {
      const mandate = mandates.get(id)
      if (mandate === undefined) throw new StandingMandateError('unknown-mandate', `No standing mandate has id ${id}.`)
      if (mandate.revokedAt !== undefined) return mandate
      const revoked = validateMandate({ ...mandate, revokedAt: isoNow(now) })
      await mandates.put(id, revoked)
      return revoked
    }))
  }

  /**
   * Reserve cumulative allocation before a target prompt is admitted.
   * @param input - mandate, target, optional responsibility, and token amount.
   * @param now - clock used for expiry checks and reservation time.
   * @returns the persisted reservation record.
   */
  async reserve(input: {
    mandateId: string
    targetSessionId: string
    responsibilityId?: string
    amountTokens: number
  }, now = new Date()): Promise<StandingMandateReservationRecord> {
    if (!Number.isSafeInteger(input.amountTokens) || input.amountTokens <= 0 || input.amountTokens > MAX_STANDING_MANDATE_ALLOCATION) {
      throw new StandingMandateError('invalid-input', `Reservation amount must be a positive integer no greater than ${MAX_STANDING_MANDATE_ALLOCATION}.`)
    }
    return await this.enqueue(async () => await this.withTables(async (mandates, reservations) => {
      const mandate = mandates.get(input.mandateId)
      if (mandate === undefined) throw new StandingMandateError('unknown-mandate', `No standing mandate has id ${input.mandateId}.`)
      if (mandate.revokedAt !== undefined || Date.parse(mandate.expiresAt) <= now.getTime()) {
        throw new StandingMandateError('inactive', `The standing mandate ${mandate.id} is revoked or expired; no provider admission is authorized.`)
      }
      if (!mandate.targetSessionIds.includes(input.targetSessionId)) {
        throw new StandingMandateError('invalid-input', `The standing mandate ${mandate.id} does not select target Session ${input.targetSessionId}.`)
      }
      const summary = this.summarize(mandate, reservations, now)
      if (summary.unknownUsage) {
        throw new StandingMandateError('unknown-usage', `The standing mandate ${mandate.id} has unknown settled usage; no further reservation is allowed until the owner revokes it and issues a new bounded mandate.`)
      }
      if (input.amountTokens > summary.availableTokens) {
        throw new StandingMandateError('oversubscribed', `The standing mandate ${mandate.id} has only ${summary.availableTokens.toLocaleString('en-US')} tokens available after commitments; the requested ${input.amountTokens.toLocaleString('en-US')} cannot be reserved.`)
      }
      const reservation: StandingMandateReservationRecord = {
        id: randomUUID(),
        mandateId: mandate.id,
        activityId: mandate.activityId,
        supervisorSessionId: mandate.supervisorSessionId,
        targetSessionId: input.targetSessionId,
        amountTokens: input.amountTokens,
        consumedTokens: 0,
        unknownUsage: false,
        createdAt: isoNow(now),
        ...(input.responsibilityId === undefined ? {} : { responsibilityId: input.responsibilityId }),
      }
      const parsed = reservationSchema.safeParse(reservation)
      if (!parsed.success) throw new StandingMandateError('invalid-input', parsed.error.issues.map(issue => issue.message).join('; '))
      await reservations.put(reservation.id, parsed.data)
      return parsed.data
    }))
  }

  /**
   * Link an existing reservation to the durable responsibility it authorized.
   * @param id - reservation identity.
   * @param responsibilityId - durable responsibility identity.
   * @returns the linked reservation, or undefined when the reservation is absent.
   */
  async linkReservation(id: string, responsibilityId: string): Promise<StandingMandateReservationRecord | undefined> {
    if (typeof responsibilityId !== 'string' || responsibilityId.trim().length === 0) {
      throw new StandingMandateError('invalid-input', 'Reservation responsibility id must be non-empty.')
    }
    return await this.enqueue(async () => await this.withTables(async (_mandates, reservations) => {
      const existing = reservations.get(id)
      if (existing === undefined) return undefined
      if (existing.responsibilityId !== undefined && existing.responsibilityId !== responsibilityId) {
        throw new StandingMandateError('invalid-input', `The reservation ${id} is already linked to responsibility ${existing.responsibilityId}.`)
      }
      const linked = reservationSchema.parse({ ...existing, responsibilityId })
      await reservations.put(id, linked)
      return linked
    }))
  }

  /**
   * Settle a reserved amount from the target Session's observed usage. Idempotent.
   * A failure to persist this row leaves the reservation outstanding and fail-closed.
   * @param id - reservation identity.
   * @param input - observed consumed tokens and usage-unknown flag.
   * @param now - clock recorded as the settlement time.
   * @returns the settled reservation, or undefined when the reservation is absent.
   */
  async settleReservation(
    id: string,
    input: { consumedTokens: number; unknownUsage: boolean },
    now = new Date(),
  ): Promise<StandingMandateReservationRecord | undefined> {
    if (!Number.isSafeInteger(input.consumedTokens) || input.consumedTokens < 0) {
      throw new StandingMandateError('invalid-input', 'Settled provider usage must be a non-negative integer.')
    }
    return await this.enqueue(async () => await this.withTables(async (_mandates, reservations) => {
      const existing = reservations.get(id)
      if (existing === undefined) throw new StandingMandateError('unknown-reservation', `No standing-mandate reservation has id ${id}.`)
      if (existing.settledAt !== undefined) return existing
      const settled = reservationSchema.parse({
        ...existing,
        consumedTokens: input.consumedTokens,
        unknownUsage: input.unknownUsage,
        settledAt: isoNow(now),
      })
      await reservations.put(id, settled)
      return settled
    }))
  }

  private activeRecords(
    mandates: KvTable<string, StandingMandateRecord>,
    reservations: KvTable<string, StandingMandateReservationRecord>,
    activityId: string,
    now: Date,
  ): StandingMandateSummary[] {
    const result: StandingMandateSummary[] = []
    for (const [, mandate] of mandates.entries()) {
      if (mandate.activityId !== activityId) continue
      const summary = this.summarize(mandate, reservations, now)
      if (summary.active) result.push(summary)
    }
    return result
  }

  private summarize(
    mandate: StandingMandateRecord,
    reservations: KvTable<string, StandingMandateReservationRecord>,
    now: Date,
  ): StandingMandateSummary {
    let reserved = 0
    let settled = 0
    let unknown = false
    const rows: StandingMandateReservationRecord[] = []
    for (const [, reservation] of reservations.entries()) {
      if (reservation.mandateId !== mandate.id) continue
      rows.push(reservation)
      if (reservation.settledAt === undefined) {
        reserved += reservation.amountTokens
      } else {
        settled += reservation.consumedTokens
        if (reservation.unknownUsage) unknown = true
      }
    }
    rows.sort((left, right) => right.createdAt.localeCompare(left.createdAt))
    const active = mandate.revokedAt === undefined && Date.parse(mandate.expiresAt) > now.getTime() && !unknown
    const available = Math.max(0, mandate.allocationTokens - settled - reserved)
    return Object.freeze({
      mandate,
      reservedTokens: reserved,
      settledTokens: settled,
      availableTokens: available,
      unknownUsage: unknown,
      active,
      reservations: Object.freeze(rows),
    })
  }

  /** Wait for queued operations before the Host releases this store. */
  async close(): Promise<void> {
    await this.operationTail
    const lock = this.ownerLock
    this.ownerLock = undefined
    lock?.release()
  }

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.operationTail.then(operation, operation)
    this.operationTail = next.then(() => undefined, () => undefined)
    return next
  }
}
