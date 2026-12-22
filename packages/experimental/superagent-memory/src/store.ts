/** Bounded developmental-memory storage, proposal audit, and accepted-file rendering.
 * The owner-controlled MEMORY.md and USER.md files remain the accepted text;
 * Activity memory lives under one MEMORY.md per saved Activity, and a sidecar
 * state file carries stable entry identities and acceptance origin. Every
 * mutation runs under one cross-process writer lock and refuses stale file
 * snapshots before replacing accepted content.
 * @module @deepseek-ai/dsh-superagent-memory/store
 */
import { createHash, randomUUID } from 'node:crypto'
import { closeSync, openSync, readFileSync, readdirSync, readSync } from 'node:fs'
import { mkdir, rm } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import { withFileLock, writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { HarnessError } from '@deepseek-ai/dsh-llm'
import {
  blockedNotice,
  containsEntrySeparator,
  ENTRY_SEPARATOR,
  isUnsafeMemoryText,
  NOTICE,
  sizeNotice,
} from './safety.ts'

/** Default total rendered character cap. */
export const DEFAULT_MAX_CHARS = 4000
/** Maximum total rendered character cap. */
export const MAX_CHARS_LIMIT = 16000
/** Default MEMORY share of the rendered content budget. */
export const DEFAULT_MEMORY_SHARE = 0.65
/** Minimum MEMORY share of the rendered content budget. */
export const MIN_MEMORY_SHARE = 0.1
/** Maximum MEMORY share of the rendered content budget. */
export const MAX_MEMORY_SHARE = 0.9
/** Default maximum characters in one accepted entry. */
export const DEFAULT_MAX_ENTRY_CHARS = 1200
/** Minimum accepted-entry character cap. */
export const MIN_ENTRY_CHARS = 64
/** Maximum accepted-entry character cap. */
export const MAX_ENTRY_CHARS_LIMIT = 8000
/** Default maximum characters in one accepted memory file. */
export const DEFAULT_MAX_FILE_CHARS = 8000
/** Minimum accepted-file character cap. */
export const MIN_FILE_CHARS = 512
/** Maximum accepted-file character cap. */
export const MAX_FILE_CHARS_LIMIT = 32000
/** Default maximum characters across all accepted memory files. */
export const DEFAULT_MAX_TOTAL_CHARS = 16000
/** Maximum total accepted-memory character cap. */
export const MAX_TOTAL_CHARS_LIMIT = 64000
/** Default maximum number of unresolved proposals. */
export const DEFAULT_MAX_PENDING_PROPOSALS = 64
/** Maximum unresolved-proposal count. */
export const MAX_PENDING_PROPOSALS_LIMIT = 256

const STATE_FILE = 'memory-state.json'
const PROPOSAL_FILE = 'memory-proposals.jsonl'
const ARCHIVE_FILE = 'memory-archive.jsonl'
const ACTIVITIES_DIRECTORY = 'activities'
const MEMORY_FILE = 'MEMORY.md'
const USER_FILE = 'USER.md'
const MEMORY_LABEL = 'MEMORY.md (agent notes)'
const USER_LABEL = 'USER.md (user profile)'
const TRUNCATION_MARKER = '\n[truncated by developmental-memory capacity]'
const FILE_TRUNCATION_MARKER = '\n[truncated to this file\'s reserved quota]'
const RATIONALE_CHARS = 1000
const MAX_EVIDENCE_ITEMS = 8
const EVIDENCE_CHARS = 500
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu

/** Memory file family. */
export type MemoryTarget = 'memory' | 'user'
/** Memory visibility scope. */
export type MemoryScope = 'global' | 'activity'
/** Proposal action supported by the owner's approval seam. */
export type MemoryAction = 'add' | 'patch' | 'supersede'
/** Final disposition of one proposal. */
export type MemoryProposalDecision = 'accepted' | 'rejected' | 'refused' | 'conflict'

/** Stable machine-routable memory failure codes. */
export type MemoryErrorCode =
  | 'MEMORY_INVALID_OPTIONS'
  | 'MEMORY_INVALID_PROPOSAL'
  | 'MEMORY_UNSAFE_CONTENT'
  | 'MEMORY_CAP_EXCEEDED'
  | 'MEMORY_PROPOSAL_LIMIT'
  | 'MEMORY_ENTRY_NOT_FOUND'
  | 'MEMORY_FILE_CONFLICT'
  | 'MEMORY_PROPOSAL_NOT_FOUND'
  | 'MEMORY_PROPOSAL_ALREADY_DECIDED'
  | 'MEMORY_STORE_CORRUPT'
  | 'MEMORY_ACTIVITY_INVALID'
  | 'MEMORY_APPROVAL_UNAVAILABLE'
  | 'MEMORY_APPROVAL_FAILED'
  | 'MEMORY_TOOLS_UNAVAILABLE'
  | 'MEMORY_CALLER_UNAVAILABLE'
  | 'MEMORY_ACTIVITY_UNAVAILABLE'
  | 'MEMORY_ACTIVITY_NOT_LINKED'
  | 'MEMORY_ACTIVITY_UNKNOWN'
  | 'MEMORY_INVALID_ARGS'
  | 'MEMORY_COMMIT_FAILED'

/** Configuration fields accepted by the store and the plugin Config schema. */
export interface MemoryStoreOptionsInput {
  /** Absolute directory holding accepted memory and its internal audit files. */
  directory?: string
  /** Total rendered character cap. */
  maxChars?: number
  /** Combined MEMORY (global and Activity) share of the rendered content budget. */
  memoryShare?: number
  /** Maximum characters in one accepted entry. */
  maxEntryChars?: number
  /** Maximum characters in one accepted memory file. */
  maxFileChars?: number
  /** Maximum characters across all accepted memory files. */
  maxTotalChars?: number
  /** Maximum unresolved proposals retained by the store. */
  maxPendingProposals?: number
  /** Whether the model-facing proposal tool is enabled by the plugin. */
  proposals?: boolean
}

/** Resolved store settings. */
export interface MemoryStoreOptions extends Required<MemoryStoreOptionsInput> {}

/** A saved Activity whose Memory file belongs in one Session snapshot. */
export interface MemoryActivityRef {
  /** Saved Activity identity; the file lives under this exact UUID leaf. */
  id: string
}

/** Acceptance origin retained for an accepted entry. */
export interface MemoryEntryOrigin {
  /** Proposal that produced the accepted content. */
  proposalId: string
  /** Session whose proposal was approved. */
  sourceSessionId: string
  /** Event sequence of the tool call when the runtime supplied one. */
  sourceEventSeq?: number
  /** Activity that scoped an Activity memory proposal. */
  activityId?: string
  /** Proposal action that produced this content. */
  action: MemoryAction
  /** UTC acceptance timestamp. */
  acceptedAt: string
  /** Short owner-reviewable rationale carried from the proposal. */
  rationale: string
  /** Evidence references carried from the proposal. */
  evidence: readonly string[]
  /** Previous entry id replaced by a superseding proposal. */
  supersedes?: string
}

interface MemoryEntryState {
  id: string
  target: MemoryTarget
  scope: MemoryScope
  activityId?: string
  contentHash: string
  origin: MemoryEntryOrigin
}

interface MemoryStateFile {
  version: 1
  entries: Record<string, MemoryEntryState>
}

interface MemoryEntryRef {
  id: string
  content: string
  accepted: boolean
  origin?: MemoryEntryOrigin
}

/** One durable proposal in the append-only audit log. */
export interface MemoryProposalRecord {
  kind: 'proposal'
  version: 1
  proposalId: string
  target: MemoryTarget
  scope: MemoryScope
  activityId?: string
  action: MemoryAction
  content: string
  entryId?: string
  oldText?: string
  rationale: string
  evidence: readonly string[]
  sourceSessionId: string
  sourceEventSeq?: number
  createdAt: string
  expectedFileHash: string
  expectedEntryHash?: string
}

/** One durable decision for a proposal. */
export interface MemoryProposalDecisionRecord {
  kind: 'decision'
  version: 1
  proposalId: string
  decision: MemoryProposalDecision
  decidedAt: string
  outcome?: string
  reason?: string
  proposalDigest?: string
  resultingEntryId?: string
}

/** Queryable proposal and decision pair derived from the audit log. */
export interface MemoryProposalState {
  proposal: MemoryProposalRecord
  decision?: MemoryProposalDecisionRecord
}

/** Input used by the proposal tool to stage one proposed change. */
export interface MemoryProposalInput {
  target: MemoryTarget
  scope: MemoryScope
  activityId?: string
  action: MemoryAction
  content: string
  entryId?: string
  oldText?: string
  rationale: string
  evidence?: readonly string[]
  sourceSessionId: string
  sourceEventSeq?: number
}

/** Result of an owner-approved proposal application. */
export interface MemoryAcceptance {
  entryId: string
  target: MemoryTarget
  scope: MemoryScope
  activityId?: string
}

/** Bounded snapshot returned to the prompt and the plugin logger. */
export interface MemorySnapshot {
  text: string
  blocked: number
  oversized: number
}

/** Options accepted by the pure snapshot renderer. */
export interface MemorySnapshotOptions {
  /** Absolute directory holding accepted memory files. */
  readonly directory: string
  /** Total rendered character cap. */
  readonly maxChars: number
  /** Combined MEMORY share of the rendered content budget. */
  readonly memoryShare?: number
  /** Maximum characters in one accepted entry. */
  readonly maxEntryChars?: number
  /** Maximum characters in one accepted memory file. */
  readonly maxFileChars?: number
  /** Maximum characters across all accepted memory files. */
  readonly maxTotalChars?: number
  /** Maximum unresolved proposals retained by the store. */
  readonly maxPendingProposals?: number
  /** Stable entry ids are rendered for proposal targeting. */
  readonly includeIds?: boolean
  /** Saved Activities whose Memory files belong in this snapshot. */
  readonly linkedActivities?: readonly MemoryActivityRef[]
}

/**
 * Create a stable, machine-routable memory failure.
 * @param code - stable failure class.
 * @param message - visible, actionable explanation.
 * @param cause - optional underlying failure.
 * @returns a typed HarnessError carrying the code.
 */
export function memoryError(code: MemoryErrorCode, message: string, cause?: unknown): HarnessError {
  return new HarnessError(message, code, cause === undefined ? undefined : { cause })
}

function defaultDirectory(): string {
  const home = process.env.DSH_HOME !== undefined && process.env.DSH_HOME.trim() !== ''
    ? process.env.DSH_HOME
    : join(homedir(), '.dsh')
  return join(home, 'memories')
}

function integerOption(name: string, value: number, min: number, max: number): number {
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw memoryError('MEMORY_INVALID_OPTIONS', `superagent-memory: ${name} must be an integer from ${min} to ${max}`)
  }
  return value
}

/**
 * Resolve and validate deployment memory settings.
 * @param config - unresolved plugin or pure-renderer settings.
 * @returns complete settings with quoted and checked bounds.
 */
export function resolveMemoryStoreOptions(config: MemoryStoreOptionsInput = {}): MemoryStoreOptions {
  const rawDirectory = config.directory ?? defaultDirectory()
  if (!isAbsolute(rawDirectory)) {
    throw memoryError('MEMORY_INVALID_OPTIONS', 'superagent-memory: directory must be an absolute path')
  }
  const maxChars = integerOption('maxChars', config.maxChars ?? DEFAULT_MAX_CHARS, 1, MAX_CHARS_LIMIT)
  const memoryShare = config.memoryShare ?? DEFAULT_MEMORY_SHARE
  if (!Number.isFinite(memoryShare) || memoryShare < MIN_MEMORY_SHARE || memoryShare > MAX_MEMORY_SHARE) {
    throw memoryError(
      'MEMORY_INVALID_OPTIONS',
      `superagent-memory: memoryShare must be a finite number from ${MIN_MEMORY_SHARE} to ${MAX_MEMORY_SHARE}`,
    )
  }
  const maxEntryChars = integerOption('maxEntryChars', config.maxEntryChars ?? DEFAULT_MAX_ENTRY_CHARS, MIN_ENTRY_CHARS, MAX_ENTRY_CHARS_LIMIT)
  const maxFileChars = integerOption('maxFileChars', config.maxFileChars ?? DEFAULT_MAX_FILE_CHARS, MIN_FILE_CHARS, MAX_FILE_CHARS_LIMIT)
  if (maxFileChars < maxEntryChars + 1) {
    throw memoryError('MEMORY_INVALID_OPTIONS', 'superagent-memory: maxFileChars must exceed maxEntryChars by at least one')
  }
  const maxTotalChars = integerOption('maxTotalChars', config.maxTotalChars ?? DEFAULT_MAX_TOTAL_CHARS, MIN_FILE_CHARS, MAX_TOTAL_CHARS_LIMIT)
  if (maxTotalChars < maxFileChars) {
    throw memoryError('MEMORY_INVALID_OPTIONS', 'superagent-memory: maxTotalChars must be at least maxFileChars')
  }
  return {
    directory: resolve(rawDirectory),
    maxChars,
    memoryShare,
    maxEntryChars,
    maxFileChars,
    maxTotalChars,
    maxPendingProposals: integerOption(
      'maxPendingProposals',
      config.maxPendingProposals ?? DEFAULT_MAX_PENDING_PROPOSALS,
      1,
      MAX_PENDING_PROPOSALS_LIMIT,
    ),
    proposals: config.proposals === true,
  }
}

function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && 'code' in error
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isString(value: unknown): value is string {
  return typeof value === 'string'
}

function corrupt(message: string, cause?: unknown): HarnessError {
  return memoryError('MEMORY_STORE_CORRUPT', message, cause)
}

function parseEntries(text: string): string[] {
  const entries: string[] = []
  for (const raw of text.split(ENTRY_SEPARATOR)) {
    const entry = raw.trim()
    if (entry !== '') entries.push(entry)
  }
  return entries
}

function canonicalText(entries: readonly string[]): string {
  return entries.length === 0 ? '' : `${entries.join('\n§\n')}\n`
}

function readFileIfPresent(path: string): string | undefined {
  try {
    return readFileSync(path, 'utf8')
  } catch (error) {
    if (isNodeError(error) && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) return undefined
    throw error
  }
}

function readBoundedSync(path: string, maxBytes: number): { text: string; truncated: boolean } {
  let descriptor: number | undefined
  try {
    descriptor = openSync(path, 'r')
    const buffer = Buffer.alloc(maxBytes + 1)
    const count = readSync(descriptor, buffer, 0, buffer.length, 0)
    return {
      text: buffer.subarray(0, Math.min(count, maxBytes)).toString('utf8'),
      truncated: count > maxBytes,
    }
  } catch (error) {
    if (isNodeError(error) && (error.code === 'ENOENT' || error.code === 'EISDIR' || error.code === 'ENOTDIR')) {
      return { text: '', truncated: false }
    }
    throw error
  } finally {
    if (descriptor !== undefined) closeSync(descriptor)
  }
}

function isEntryOrigin(value: unknown): value is MemoryEntryOrigin {
  if (!isRecord(value)) return false
  return isString(value.proposalId)
    && isString(value.sourceSessionId)
    && (value.sourceEventSeq === undefined || typeof value.sourceEventSeq === 'number')
    && (value.activityId === undefined || isString(value.activityId))
    && (value.action === 'add' || value.action === 'patch' || value.action === 'supersede')
    && isString(value.acceptedAt)
    && isString(value.rationale)
    && Array.isArray(value.evidence)
    && value.evidence.every(isString)
    && (value.supersedes === undefined || isString(value.supersedes))
}

function isMemoryEntryState(value: unknown): value is MemoryEntryState {
  if (!isRecord(value)) return false
  return isString(value.id)
    && (value.target === 'memory' || value.target === 'user')
    && (value.scope === 'global' || value.scope === 'activity')
    && (value.activityId === undefined || isString(value.activityId))
    && isString(value.contentHash)
    && isEntryOrigin(value.origin)
}

function emptyState(): MemoryStateFile {
  return { version: 1, entries: {} }
}

function parseMemoryState(text: string | undefined): MemoryStateFile {
  if (text === undefined || text.trim() === '') return emptyState()
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch (error) {
    throw corrupt('superagent-memory: memory state is not valid JSON', error)
  }
  if (!isRecord(raw) || raw.version !== 1 || !isRecord(raw.entries)) {
    throw corrupt('superagent-memory: memory state has an unsupported format')
  }
  const entries: Record<string, MemoryEntryState> = {}
  for (const [id, value] of Object.entries(raw.entries)) {
    if (!isMemoryEntryState(value) || value.id !== id) {
      throw corrupt('superagent-memory: memory state contains an invalid entry')
    }
    entries[id] = value
  }
  return { version: 1, entries }
}

function serializeState(state: MemoryStateFile): string {
  return `${JSON.stringify(state, null, 2)}\n`
}

function isMemoryProposalRecord(value: unknown): value is MemoryProposalRecord {
  if (!isRecord(value)) return false
  if (value.kind !== 'proposal' || value.version !== 1) return false
  if (!isString(value.proposalId) || !isString(value.content) || !isString(value.rationale)
    || !isString(value.sourceSessionId) || !isString(value.createdAt) || !isString(value.expectedFileHash)
    || !Array.isArray(value.evidence) || !value.evidence.every(isString)) return false
  if (!(value.target === 'memory' || value.target === 'user')) return false
  if (!(value.scope === 'global' || value.scope === 'activity')) return false
  if (!(value.action === 'add' || value.action === 'patch' || value.action === 'supersede')) return false
  if (value.activityId !== undefined && !isString(value.activityId)) return false
  if (value.entryId !== undefined && !isString(value.entryId)) return false
  if (value.oldText !== undefined && !isString(value.oldText)) return false
  if (value.sourceEventSeq !== undefined && typeof value.sourceEventSeq !== 'number') return false
  if (value.expectedEntryHash !== undefined && !isString(value.expectedEntryHash)) return false
  if (value.action === 'add') return value.entryId === undefined && value.oldText === undefined
  if (value.action === 'patch') return value.entryId !== undefined && value.oldText !== undefined
  return value.entryId !== undefined && value.oldText === undefined
}

function isDecisionRecord(value: unknown): value is MemoryProposalDecisionRecord {
  if (!isRecord(value) || value.kind !== 'decision' || value.version !== 1) return false
  if (!isString(value.proposalId) || !isString(value.decidedAt)) return false
  if (!(value.decision === 'accepted' || value.decision === 'rejected'
    || value.decision === 'refused' || value.decision === 'conflict')) return false
  if (value.outcome !== undefined && !isString(value.outcome)) return false
  if (value.reason !== undefined && !isString(value.reason)) return false
  if (value.proposalDigest !== undefined && !isString(value.proposalDigest)) return false
  if (value.resultingEntryId !== undefined && !isString(value.resultingEntryId)) return false
  return true
}

function readProposalLog(directory: string): Array<MemoryProposalRecord | MemoryProposalDecisionRecord> {
  const text = readFileIfPresent(join(directory, PROPOSAL_FILE))
  if (text === undefined || text.trim() === '') return []
  const records: Array<MemoryProposalRecord | MemoryProposalDecisionRecord> = []
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue
    let raw: unknown
    try {
      raw = JSON.parse(line)
    } catch (error) {
      throw corrupt('superagent-memory: proposal audit contains invalid JSON', error)
    }
    if (isMemoryProposalRecord(raw) || isDecisionRecord(raw)) {
      records.push(raw)
      continue
    }
    throw corrupt('superagent-memory: proposal audit contains an invalid record')
  }
  return records
}

function readProposalStates(directory: string): {
  records: Array<MemoryProposalRecord | MemoryProposalDecisionRecord>
  states: MemoryProposalState[]
} {
  const records = readProposalLog(directory)
  const proposals = new Map<string, MemoryProposalRecord>()
  const decisions = new Map<string, MemoryProposalDecisionRecord>()
  for (const record of records) {
    if (record.kind === 'proposal') {
      if (proposals.has(record.proposalId)) throw corrupt('superagent-memory: duplicate proposal id')
      proposals.set(record.proposalId, record)
    } else {
      if (decisions.has(record.proposalId) || !proposals.has(record.proposalId)) {
        throw corrupt('superagent-memory: decision does not pair with exactly one proposal')
      }
      decisions.set(record.proposalId, record)
    }
  }
  const states: MemoryProposalState[] = []
  for (const proposal of proposals.values()) {
    const decision = decisions.get(proposal.proposalId)
    states.push(decision === undefined ? { proposal } : { proposal, decision })
  }
  return { records, states }
}

/**
 * Compute the stable digest used to bind an approval decision to the exact
 * proposal record the owner reviewed.
 * @param proposal - immutable proposal record.
 * @returns SHA-256 digest over the record fields.
 */
export function memoryProposalDigest(proposal: MemoryProposalRecord): string {
  return sha256(JSON.stringify({
    kind: proposal.kind,
    version: proposal.version,
    proposalId: proposal.proposalId,
    target: proposal.target,
    scope: proposal.scope,
    activityId: proposal.activityId,
    action: proposal.action,
    content: proposal.content,
    entryId: proposal.entryId,
    oldText: proposal.oldText,
    rationale: proposal.rationale,
    evidence: proposal.evidence,
    sourceSessionId: proposal.sourceSessionId,
    sourceEventSeq: proposal.sourceEventSeq,
    createdAt: proposal.createdAt,
    expectedFileHash: proposal.expectedFileHash,
    expectedEntryHash: proposal.expectedEntryHash,
  }))
}

function appendLine(text: string | undefined, line: string): string {
  if (text === undefined || text === '') return `${line}\n`
  return `${text}${text.endsWith('\n') ? '' : '\n'}${line}\n`
}

function targetPath(
  options: MemoryStoreOptions,
  target: MemoryTarget,
  scope: MemoryScope,
  activityId: string | undefined,
): { path: string; key: string; activityId?: string } {
  if (target === 'user' && scope !== 'global') {
    throw memoryError('MEMORY_ACTIVITY_INVALID', 'superagent-memory: USER.md is global; Activity scope requires MEMORY.md')
  }
  if (scope === 'activity') {
    if (activityId === undefined || !UUID_PATTERN.test(activityId)) {
      throw memoryError('MEMORY_ACTIVITY_INVALID', 'superagent-memory: Activity scope requires a saved Activity UUID')
    }
    return {
      path: join(options.directory, ACTIVITIES_DIRECTORY, activityId, MEMORY_FILE),
      key: `activity:${activityId}:${target}`,
      activityId,
    }
  }
  if (activityId !== undefined) {
    throw memoryError('MEMORY_ACTIVITY_INVALID', 'superagent-memory: global memory cannot carry an activityId')
  }
  return {
    path: join(options.directory, target === 'memory' ? MEMORY_FILE : USER_FILE),
    key: `global:${target}`,
  }
}

function entryRefs(
  entries: readonly string[],
  state: MemoryStateFile,
  target: { target: MemoryTarget; scope: MemoryScope; activityId?: string; key: string },
  includeIds: boolean,
): MemoryEntryRef[] {
  if (!includeIds) {
    return entries.map(content => ({ id: '', content, accepted: false }))
  }
  const accepted = Object.values(state.entries).filter(entry =>
    entry.target === target.target
    && entry.scope === target.scope
    && entry.activityId === target.activityId)
  const byHash = new Map<string, MemoryEntryState[]>()
  for (const entry of accepted) {
    const queue = byHash.get(entry.contentHash) ?? []
    queue.push(entry)
    byHash.set(entry.contentHash, queue)
  }
  const ownerCounts = new Map<string, number>()
  return entries.map((content) => {
    const hash = sha256(content)
    const stateEntry = byHash.get(hash)?.shift()
    if (stateEntry !== undefined) {
      return { id: stateEntry.id, content, accepted: true, origin: stateEntry.origin }
    }
    const ownerHash = sha256(`${target.key}\0${content}`)
    const count = (ownerCounts.get(ownerHash) ?? 0) + 1
    ownerCounts.set(ownerHash, count)
    return { id: `owner-${ownerHash.slice(0, 16)}-${count}`, content, accepted: false }
  })
}

function cappedEntries(entries: MemoryEntryRef[], options: MemoryStoreOptions): { entries: MemoryEntryRef[]; omitted: number } {
  let omitted = 0
  const result = [...entries]
  while (result.length > 0 && canonicalText(result.map(entry => entry.content)).length > options.maxFileChars) {
    result.pop()
    omitted += 1
  }
  return { entries: result, omitted }
}

function readSnapshotFile(
  path: string,
  target: { target: MemoryTarget; scope: MemoryScope; activityId?: string; key: string },
  state: MemoryStateFile | undefined,
  includeIds: boolean,
  options: MemoryStoreOptions,
): { entries: MemoryEntryRef[]; blocked: number; oversized: number } {
  const read = readBoundedSync(path, options.maxFileChars * 4)
  const rawEntries = parseEntries(read.text)
  let blocked = 0
  let oversized = read.truncated ? 1 : 0
  const safe: string[] = []
  for (const content of rawEntries) {
    if (isUnsafeMemoryText(content)) {
      blocked += 1
      continue
    }
    if (content.length > options.maxEntryChars) {
      oversized += 1
      continue
    }
    safe.push(content)
  }
  const refs = includeIds
    ? entryRefs(safe, state as MemoryStateFile, target, true)
    : entryRefs(safe, emptyState(), target, false)
  const capped = cappedEntries(refs, options)
  return { entries: capped.entries, blocked, oversized: oversized + capped.omitted }
}

function renderEntry(entry: MemoryEntryRef, includeIds: boolean): string {
  return includeIds ? `[${entry.id}] ${entry.content}` : entry.content
}

function compose(memoryContent: string, userContent: string, notice: string): string {
  const sections: string[] = []
  if (memoryContent !== '') sections.push(`${MEMORY_LABEL}:\n\n${memoryContent}`)
  if (userContent !== '') sections.push(`${USER_LABEL}:\n\n${userContent}`)
  if (sections.length === 0 && notice === '') return ''
  const parts = [NOTICE]
  if (notice !== '') parts.push(notice)
  if (sections.length > 0) parts.push(sections.join('\n\n'))
  return parts.join('\n\n')
}

function truncateToQuota(text: string, quota: number): string {
  if (text.length <= quota) return text
  if (quota <= FILE_TRUNCATION_MARKER.length) return text.slice(0, quota)
  return `${text.slice(0, quota - FILE_TRUNCATION_MARKER.length)}${FILE_TRUNCATION_MARKER}`
}

function capText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text
  if (maxChars <= TRUNCATION_MARKER.length) return text.slice(0, maxChars)
  return `${text.slice(0, maxChars - TRUNCATION_MARKER.length)}${TRUNCATION_MARKER}`
}

function readActivityDirectories(directory: string): string[] {
  try {
    return readdirSync(join(directory, ACTIVITIES_DIRECTORY), { withFileTypes: true })
      .filter(entry => entry.isDirectory() && UUID_PATTERN.test(entry.name))
      .map(entry => entry.name)
      .sort()
  } catch (error) {
    /* v8 ignore next -- unexpected directory-read failures propagate rather than becoming an empty activity list. */
    if (!isNodeError(error) || (error.code !== 'ENOENT' && error.code !== 'ENOTDIR')) throw error
    return []
  }
}

function readAcceptedFiles(options: MemoryStoreOptions): Array<{
  target: MemoryTarget
  scope: MemoryScope
  activityId?: string
  entries: string[]
}> {
  const files: Array<{ target: MemoryTarget; scope: MemoryScope; activityId?: string; entries: string[] }> = []
  for (const target of ['memory', 'user'] as const) {
    const raw = readFileIfPresent(join(options.directory, target === 'memory' ? MEMORY_FILE : USER_FILE))
    files.push({ target, scope: 'global', entries: parseEntries(raw ?? '') })
  }
  for (const activityId of readActivityDirectories(options.directory)) {
    const raw = readFileIfPresent(join(options.directory, ACTIVITIES_DIRECTORY, activityId, MEMORY_FILE))
    files.push({ target: 'memory', scope: 'activity', activityId, entries: parseEntries(raw ?? '') })
  }
  return files
}

function acceptedTotalChars(options: MemoryStoreOptions): number {
  return readAcceptedFiles(options).reduce((total, file) => total + canonicalText(file.entries).length, 0)
}

function checkTextSafety(text: string, label: string): void {
  if (isUnsafeMemoryText(text)) {
    throw memoryError('MEMORY_UNSAFE_CONTENT', `${label} contains blocked prompt-injection or control characters`)
  }
}

function validateProposalText(input: MemoryProposalInput): {
  content: string
  oldText?: string
  rationale: string
  evidence: string[]
} {
  const content = input.content.trim()
  const rationale = input.rationale.trim()
  if (input.sourceSessionId.trim() === '') {
    throw memoryError('MEMORY_INVALID_PROPOSAL', 'memory proposal requires a source Session id')
  }
  if (rationale === '' || rationale.length > RATIONALE_CHARS) {
    throw memoryError('MEMORY_INVALID_PROPOSAL', `memory proposal rationale must contain 1..${RATIONALE_CHARS} characters`)
  }
  checkTextSafety(rationale, 'memory proposal rationale')
  const evidence = input.evidence ?? []
  if (evidence.length > MAX_EVIDENCE_ITEMS) {
    throw memoryError('MEMORY_INVALID_PROPOSAL', `memory proposal accepts at most ${MAX_EVIDENCE_ITEMS} evidence references`)
  }
  const normalizedEvidence = evidence.map((item) => {
    const normalized = item.trim()
    if (normalized === '' || normalized.length > EVIDENCE_CHARS) {
      throw memoryError('MEMORY_INVALID_PROPOSAL', `memory proposal evidence must contain 1..${EVIDENCE_CHARS} characters`)
    }
    checkTextSafety(normalized, 'memory proposal evidence')
    return normalized
  })
  if (content === '') {
    if (input.action !== 'patch') {
      throw memoryError('MEMORY_INVALID_PROPOSAL', 'memory add and supersede proposals require non-empty content')
    }
  } else {
    checkTextSafety(content, 'memory proposal content')
    if (containsEntrySeparator(content)) {
      throw memoryError('MEMORY_INVALID_PROPOSAL', 'memory content cannot contain an entry-separator line')
    }
  }
  const oldText = input.oldText
  if (input.action === 'patch' && (oldText === undefined || oldText === '' || input.entryId === undefined)) {
    throw memoryError('MEMORY_INVALID_PROPOSAL', 'memory patch proposals require entry_id and non-empty old_text')
  }
  if (input.action === 'add' && (input.entryId !== undefined || oldText !== undefined)) {
    throw memoryError('MEMORY_INVALID_PROPOSAL', 'memory add proposals must omit entry_id and old_text')
  }
  if (input.action === 'supersede' && (input.entryId === undefined || oldText !== undefined)) {
    throw memoryError('MEMORY_INVALID_PROPOSAL', 'memory supersede proposals require entry_id and no old_text')
  }
  if (oldText !== undefined) checkTextSafety(oldText, 'memory proposal old_text')
  return {
    content,
    ...oldText === undefined ? {} : { oldText },
    rationale,
    evidence: normalizedEvidence,
  }
}

function resolveAction(
  input: MemoryProposalInput,
  content: string,
  oldText: string | undefined,
  rawEntries: readonly string[],
  refs: readonly MemoryEntryRef[],
): {
  entries: string[]
  newEntry: string
  entryId?: string
  expectedEntryHash?: string
  resultingEntryId: string
} {
  if (input.action === 'add') {
    if (rawEntries.includes(content)) {
      throw memoryError('MEMORY_INVALID_PROPOSAL', 'memory add proposal duplicates an existing entry')
    }
    return {
      entries: [...rawEntries, content],
      newEntry: content,
      resultingEntryId: randomEntryId(input.target),
    }
  }
  const entryId = input.entryId as string
  const index = refs.findIndex(entry => entry.id === entryId)
  if (index < 0) {
    throw memoryError('MEMORY_ENTRY_NOT_FOUND', `no current memory entry has id ${input.entryId}`)
  }
  const target = refs[index] as MemoryEntryRef
  const expectedEntryHash = sha256(target.content)
  if (input.action === 'patch') {
    const previousText = oldText as string
    const first = target.content.indexOf(previousText)
    if (first < 0 || target.content.indexOf(previousText, first + 1) >= 0) {
      throw memoryError('MEMORY_INVALID_PROPOSAL', 'memory patch old_text must occur exactly once in the target entry')
    }
    const nextContent = `${target.content.slice(0, first)}${content}${target.content.slice(first + previousText.length)}`.trim()
    if (nextContent === '') {
      throw memoryError('MEMORY_INVALID_PROPOSAL', 'memory patch cannot leave an empty entry')
    }
    return {
      entries: rawEntries.map((entry, entryIndex) => entryIndex === index ? nextContent : entry),
      newEntry: nextContent,
      entryId: target.id,
      expectedEntryHash,
      resultingEntryId: target.id,
    }
  }
  return {
    entries: rawEntries.map((entry, entryIndex) => entryIndex === index ? content : entry),
    newEntry: content,
    entryId: target.id,
    expectedEntryHash,
    resultingEntryId: randomEntryId(input.target),
  }
}

function randomEntryId(target: MemoryTarget): string {
  return `${target === 'memory' ? 'mem' : 'usr'}-${randomUUID()}`
}

function assertEntryCap(entry: string, options: MemoryStoreOptions): void {
  if (entry.length > options.maxEntryChars) {
    throw memoryError('MEMORY_CAP_EXCEEDED', `memory entry exceeds the ${options.maxEntryChars}-character cap`)
  }
}

function checkCaps(
  entries: readonly string[],
  options: MemoryStoreOptions,
  currentTargetChars: number,
): void {
  const nextFileChars = canonicalText(entries).length
  if (nextFileChars > options.maxFileChars) {
    throw memoryError('MEMORY_CAP_EXCEEDED', `memory file would exceed the ${options.maxFileChars}-character cap`)
  }
  const nextTotalChars = acceptedTotalChars(options) - currentTargetChars + nextFileChars
  if (nextTotalChars > options.maxTotalChars) {
    throw memoryError('MEMORY_CAP_EXCEEDED', `accepted memory would exceed the ${options.maxTotalChars}-character cap`)
  }
}

function makeOrigin(
  proposal: MemoryProposalRecord,
  acceptedAt: string,
  supersedes?: string,
): MemoryEntryOrigin {
  return {
    proposalId: proposal.proposalId,
    sourceSessionId: proposal.sourceSessionId,
    ...proposal.sourceEventSeq === undefined ? {} : { sourceEventSeq: proposal.sourceEventSeq },
    ...proposal.activityId === undefined ? {} : { activityId: proposal.activityId },
    action: proposal.action,
    acceptedAt,
    rationale: proposal.rationale,
    evidence: proposal.evidence,
    ...supersedes === undefined ? {} : { supersedes },
  }
}

function appendDecision(directory: string, decision: MemoryProposalDecisionRecord): Promise<void> {
  const text = readFileIfPresent(join(directory, PROPOSAL_FILE))
  return writeFileAtomic(
    join(directory, PROPOSAL_FILE),
    appendLine(text, JSON.stringify(decision)),
    { mode: 0o600, dirMode: 0o700 },
  )
}

/** Bounded store and proposal lifecycle for one memory directory. */
export class MemoryStore {
  /** Resolved deployment settings. */
  readonly options: MemoryStoreOptions

  /** Create a store over one memory directory. */
  constructor(options: MemoryStoreOptions) {
    this.options = options
  }

  /**
   * Render a frozen, bounded, threat-filtered memory snapshot.
   * @param input - optional stable-id and linked-Activity selection.
   * @returns the rendered prompt text and visible omission counts.
   */
  renderSnapshot(input: { includeIds?: boolean; linkedActivities?: readonly MemoryActivityRef[] } = {}): MemorySnapshot {
    const includeIds = input.includeIds === true
    const state = includeIds ? parseMemoryState(readFileIfPresent(join(this.options.directory, STATE_FILE))) : undefined
    const targets: Array<{ target: MemoryTarget; scope: MemoryScope; activityId?: string; key: string; path: string; label?: string }> = [
      { ...targetPath(this.options, 'memory', 'global', undefined), target: 'memory', scope: 'global' },
      { ...targetPath(this.options, 'user', 'global', undefined), target: 'user', scope: 'global' },
    ]
    for (const activity of input.linkedActivities ?? []) {
      if (!UUID_PATTERN.test(activity.id)) {
        throw memoryError('MEMORY_ACTIVITY_INVALID', 'superagent-memory: linked Activities require saved Activity UUIDs')
      }
      targets.push({
        ...targetPath(this.options, 'memory', 'activity', activity.id),
        target: 'memory',
        scope: 'activity',
        label: `Activity MEMORY.md (${activity.id}):`,
      })
    }
    let blocked = 0
    let oversized = 0
    const memorySections: string[] = []
    let userContent = ''
    for (const target of targets) {
      const read = readSnapshotFile(target.path, target, state, includeIds, this.options)
      blocked += read.blocked
      oversized += read.oversized
      if (read.entries.length === 0) continue
      const content = read.entries.map(entry => renderEntry(entry, includeIds)).join('\n\n')
      if (target.target === 'user') {
        userContent = content
      } else if (target.scope === 'global') {
        memorySections.push(content)
      } else {
        memorySections.push(`${target.label}\n\n${content}`)
      }
    }
    const memoryContent = memorySections.join('\n\n')
    const notice = [blockedNotice(blocked), sizeNotice(oversized)].filter(part => part !== '').join('\n\n')
    const hasMemory = memoryContent !== ''
    const hasUser = userContent !== ''
    const placeholder = '\u0000'
    const skeleton = compose(hasMemory ? placeholder : '', hasUser ? placeholder : '', notice)
    const overhead = skeleton.length - (hasMemory ? placeholder.length : 0) - (hasUser ? placeholder.length : 0)
    const contentBudget = Math.max(0, this.options.maxChars - overhead)
    if (contentBudget === 0) {
      const fallback = notice === '' ? NOTICE : `${NOTICE}\n\n${notice}`
      return { text: capText(fallback, this.options.maxChars), blocked, oversized }
    }
    let memoryQuota = 0
    let userQuota = 0
    if (hasMemory && hasUser) {
      memoryQuota = Math.floor(contentBudget * this.options.memoryShare)
      userQuota = contentBudget - memoryQuota
    } else if (hasMemory) {
      memoryQuota = contentBudget
    } else if (hasUser) {
      userQuota = contentBudget
    }
    const text = compose(
      truncateToQuota(memoryContent, memoryQuota),
      truncateToQuota(userContent, userQuota),
      notice,
    )
    return { text: capText(text, this.options.maxChars), blocked, oversized }
  }

  /**
   * Stage one proposal under the writer lock. The accepted files never change.
   * @param input - target, action, content, and origin fields.
   * @returns the immutable proposal record waiting for owner acceptance.
   */
  async propose(input: MemoryProposalInput): Promise<MemoryProposalRecord> {
    await mkdir(this.options.directory, { recursive: true, mode: 0o700 })
    return this.withLock(async () => this.stageProposal(input))
  }

  private async withLock<T>(operation: () => Promise<T>): Promise<T> {
    return withFileLock(join(this.options.directory, STATE_FILE), operation, { waitMs: 5000 })
  }

  private readingState(): MemoryStateFile {
    return parseMemoryState(readFileIfPresent(join(this.options.directory, STATE_FILE)))
  }

  private async stageProposal(input: MemoryProposalInput): Promise<MemoryProposalRecord> {
    const checked = validateProposalText(input)
    const targetInfo = targetPath(this.options, input.target, input.scope, input.activityId)
    const proposalState = readProposalStates(this.options.directory)
    if (proposalState.states.filter(state => state.decision === undefined).length >= this.options.maxPendingProposals) {
      throw memoryError('MEMORY_PROPOSAL_LIMIT', 'owner review must resolve pending memory proposals before more can be staged')
    }
    const rawText = readFileIfPresent(targetInfo.path) ?? ''
    const rawEntries = parseEntries(rawText)
    const refs = entryRefs(rawEntries, this.readingState(), { ...targetInfo, target: input.target, scope: input.scope }, true)
    const action = resolveAction(input, checked.content, checked.oldText, rawEntries, refs)
    assertEntryCap(action.newEntry, this.options)
    checkCaps(action.entries, this.options, canonicalText(rawEntries).length)
    const proposal: MemoryProposalRecord = {
      kind: 'proposal',
      version: 1,
      proposalId: randomUUID(),
      target: input.target,
      scope: input.scope,
      ...input.activityId === undefined ? {} : { activityId: input.activityId },
      action: input.action,
      content: checked.content,
      ...action.entryId === undefined ? {} : { entryId: action.entryId },
      ...checked.oldText === undefined ? {} : { oldText: checked.oldText },
      rationale: checked.rationale,
      evidence: checked.evidence,
      sourceSessionId: input.sourceSessionId,
      ...input.sourceEventSeq === undefined ? {} : { sourceEventSeq: input.sourceEventSeq },
      createdAt: new Date().toISOString(),
      expectedFileHash: sha256(rawText),
      ...action.expectedEntryHash === undefined ? {} : { expectedEntryHash: action.expectedEntryHash },
    }
    const text = readFileIfPresent(join(this.options.directory, PROPOSAL_FILE))
    await writeFileAtomic(
      join(this.options.directory, PROPOSAL_FILE),
      appendLine(text, JSON.stringify(proposal)),
      { mode: 0o600, dirMode: 0o700 },
    )
    return proposal
  }

  /**
   * Read every proposal without a decision, in staging order.
   * @returns pending proposal records.
   */
  pendingProposals(): MemoryProposalRecord[] {
    return readProposalStates(this.options.directory).states
      .filter(state => state.decision === undefined)
      .map(state => state.proposal)
  }

  /**
   * Read one proposal with its optional decision from the durable audit log.
   * @param proposalId - proposal identity to look up.
   * @returns the proposal state, or undefined when no proposal has that id.
   */
  proposal(proposalId: string): MemoryProposalState | undefined {
    return readProposalStates(this.options.directory).states
      .find(state => state.proposal.proposalId === proposalId)
  }

  /**
   * Apply a proposal only after the caller has obtained owner acceptance.
   * @param proposal - exact proposal record the owner reviewed.
   * @returns the resulting accepted entry identity.
   * @throws {HarnessError} when the proposal or accepted-file snapshot changed.
   */
  async accept(proposal: MemoryProposalRecord): Promise<MemoryAcceptance> {
    await mkdir(this.options.directory, { recursive: true, mode: 0o700 })
    return this.withLock(async () => this.applyProposal(proposal))
  }

  private async applyProposal(proposal: MemoryProposalRecord): Promise<MemoryAcceptance> {
    const proposalState = readProposalStates(this.options.directory)
    const stored = proposalState.states.find(state => state.proposal.proposalId === proposal.proposalId)
    if (stored === undefined) {
      throw memoryError('MEMORY_PROPOSAL_NOT_FOUND', `no memory proposal has id ${proposal.proposalId}`)
    }
    if (stored.decision !== undefined) {
      throw memoryError('MEMORY_PROPOSAL_ALREADY_DECIDED', `memory proposal ${proposal.proposalId} already has a decision`)
    }
    const digest = memoryProposalDigest(proposal)
    if (memoryProposalDigest(stored.proposal) !== digest) {
      await this.recordConflict(proposal, 'the stored proposal differs from the owner-reviewed proposal')
    }
    const targetInfo = targetPath(this.options, proposal.target, proposal.scope, proposal.activityId)
    const targetBefore = readFileIfPresent(targetInfo.path)
    const rawText = targetBefore ?? ''
    if (sha256(rawText) !== proposal.expectedFileHash) {
      await this.recordConflict(proposal, 'the target memory file changed after the proposal was staged')
    }
    const rawEntries = parseEntries(rawText)
    const state = this.readingState()
    const refs = entryRefs(rawEntries, state, { ...targetInfo, target: proposal.target, scope: proposal.scope }, true)
    const action = resolveAction(proposal, proposal.content, proposal.oldText, rawEntries, refs)
    assertEntryCap(action.newEntry, this.options)
    checkCaps(action.entries, this.options, canonicalText(rawEntries).length)
    const resultingId = action.resultingEntryId
    const acceptedAt = new Date().toISOString()
    const oldTarget = refs.find(entry => entry.id === proposal.entryId)
    const nextEntries = proposal.action === 'supersede' && proposal.entryId !== undefined
      ? Object.fromEntries(Object.entries(state.entries).filter(([id]) => id !== proposal.entryId))
      : { ...state.entries }
    const nextState: MemoryStateFile = { version: 1, entries: nextEntries }
    if (proposal.action === 'patch' && action.entryId !== undefined) {
      nextState.entries[action.entryId] = {
        id: action.entryId,
        target: proposal.target,
        scope: proposal.scope,
        ...proposal.activityId === undefined ? {} : { activityId: proposal.activityId },
        contentHash: sha256(action.newEntry),
        origin: makeOrigin(proposal, acceptedAt),
      }
    } else {
      nextState.entries[resultingId] = {
        id: resultingId,
        target: proposal.target,
        scope: proposal.scope,
        ...proposal.activityId === undefined ? {} : { activityId: proposal.activityId },
        contentHash: sha256(proposal.content),
        origin: makeOrigin(proposal, acceptedAt, proposal.entryId),
      }
    }
    let archiveRecord: {
      kind: 'archived'
      version: 1
      proposalId: string
      entryId: string
      content: string
      contentHash: string
      origin: MemoryEntryOrigin | undefined
      archivedAt: string
      reason: 'patch' | 'supersede'
      supersededBy: string | undefined
    } | undefined
    if (proposal.action !== 'add') {
      const archivedTarget = oldTarget as MemoryEntryRef
      archiveRecord = {
        kind: 'archived',
        version: 1,
        proposalId: proposal.proposalId,
        entryId: archivedTarget.id,
        content: archivedTarget.content,
        contentHash: sha256(archivedTarget.content),
        origin: archivedTarget.origin,
        archivedAt: acceptedAt,
        reason: proposal.action,
        supersededBy: proposal.action === 'supersede' ? resultingId : undefined,
      }
    }
    const decision: MemoryProposalDecisionRecord = {
      kind: 'decision',
      version: 1,
      proposalId: proposal.proposalId,
      decision: 'accepted',
      decidedAt: acceptedAt,
      proposalDigest: digest,
      resultingEntryId: resultingId,
    }
    const paths = {
      target: targetInfo.path,
      state: join(this.options.directory, STATE_FILE),
      archive: join(this.options.directory, ARCHIVE_FILE),
      proposals: join(this.options.directory, PROPOSAL_FILE),
    }
    const oldState = readFileIfPresent(paths.state)
    const oldArchive = readFileIfPresent(paths.archive)
    const oldProposals = readFileIfPresent(paths.proposals)
    const writes: Array<{ path: string; before: string | undefined; after: string }> = [
      { path: paths.target, before: targetBefore, after: canonicalText(action.entries) },
      { path: paths.state, before: oldState, after: serializeState(nextState) },
      ...archiveRecord === undefined
        ? []
        : [{ path: paths.archive, before: oldArchive, after: appendLine(oldArchive, JSON.stringify(archiveRecord)) }],
      { path: paths.proposals, before: oldProposals, after: appendLine(oldProposals, JSON.stringify(decision)) },
    ]
    const committed: Array<{ path: string; before: string | undefined }> = []
    try {
      for (const write of writes) {
        await writeFileAtomic(write.path, write.after, { mode: 0o600, dirMode: 0o700 })
        committed.push({ path: write.path, before: write.before })
      }
    } catch (error) {
      for (const write of committed.reverse()) {
        try {
          if (write.before === undefined) await rm(write.path, { force: true })
          else await writeFileAtomic(write.path, write.before, { mode: 0o600, dirMode: 0o700 })
        } catch (rollbackError) {
          throw memoryError(
            'MEMORY_COMMIT_FAILED',
            `memory commit failed and rollback of ${write.path} also failed; inspect the memory store before retrying`,
            rollbackError,
          )
        }
      }
      throw memoryError('MEMORY_COMMIT_FAILED', 'memory commit failed; accepted memory was rolled back', error)
    }
    return {
      entryId: resultingId,
      target: proposal.target,
      scope: proposal.scope,
      ...proposal.activityId === undefined ? {} : { activityId: proposal.activityId },
    }
  }

  private async recordConflict(proposal: MemoryProposalRecord, reason: string): Promise<never> {
    const decision: MemoryProposalDecisionRecord = {
      kind: 'decision',
      version: 1,
      proposalId: proposal.proposalId,
      decision: 'conflict',
      decidedAt: new Date().toISOString(),
      reason,
      proposalDigest: memoryProposalDigest(proposal),
    }
    await appendDecision(this.options.directory, decision)
    throw memoryError('MEMORY_FILE_CONFLICT', `memory proposal ${proposal.proposalId} was not accepted: ${reason}`)
  }

  /**
   * Record a proposal outcome other than acceptance.
   * @param proposal - exact proposal record the owner reviewed.
   * @param decision - rejected or refused disposition.
   * @param options - optional approval outcome and visible reason.
   * @returns the durable decision record.
   */
  async recordDecision(
    proposal: MemoryProposalRecord,
    decision: Exclude<MemoryProposalDecision, 'accepted' | 'conflict'>,
    options: { outcome?: string; reason?: string } = {},
  ): Promise<MemoryProposalDecisionRecord> {
    await mkdir(this.options.directory, { recursive: true, mode: 0o700 })
    return this.withLock(async () => {
      const stored = readProposalStates(this.options.directory).states
        .find(state => state.proposal.proposalId === proposal.proposalId)
      if (stored === undefined) {
        throw memoryError('MEMORY_PROPOSAL_NOT_FOUND', `no memory proposal has id ${proposal.proposalId}`)
      }
      if (stored.decision !== undefined) {
        throw memoryError('MEMORY_PROPOSAL_ALREADY_DECIDED', `memory proposal ${proposal.proposalId} already has a decision`)
      }
      const record: MemoryProposalDecisionRecord = {
        kind: 'decision',
        version: 1,
        proposalId: proposal.proposalId,
        decision,
        decidedAt: new Date().toISOString(),
        ...options.outcome === undefined ? {} : { outcome: options.outcome },
        ...options.reason === undefined ? {} : { reason: options.reason },
      }
      const text = readFileIfPresent(join(this.options.directory, PROPOSAL_FILE))
      await writeFileAtomic(
        join(this.options.directory, PROPOSAL_FILE),
        appendLine(text, JSON.stringify(record)),
        { mode: 0o600, dirMode: 0o700 },
      )
      return record
    })
  }
}
