/** Durable owner-approved management of agent-authored skills in one isolated DSH root. */
import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, readFile, readdir, rename, rm, unlink } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, relative, sep } from 'node:path'
import { withFileLock, writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { HarnessError } from '@deepseek-ai/dsh-llm'
import { isSkillName } from '@deepseek-ai/dsh-skill'
import { parse as parseYaml } from 'yaml'
import { formatSkillScanFindings, scanSkillContent } from './security.ts'

/** Provider name used by the isolated managed-skill root. */
export const SKILL_PROVIDER_NAME = 'agent-skills'
/** Higher numeric rank than project, user, and bundled providers, so managed skills never shadow them. */
export const AGENT_SKILL_RANK = 700
/** Hidden directory inside the managed root holding state, proposals, and archived skills. */
export const SKILL_STATE_DIRECTORY = '.superagent-state'
/** File storing the accepted skill ledger and proposal decisions. */
export const SKILL_STATE_FILE = 'state.json'
/** Directory holding archived skill trees after removal. */
export const SKILL_ARCHIVE_DIRECTORY = 'archive'
/** Default per-file and proposal bounds. */
/** Default maximum SKILL.md length in characters. */
export const DEFAULT_MAX_SKILL_CHARS = 100_000
/** Maximum accepted maxSkillChars setting. */
export const MAX_SKILL_CHARS_LIMIT = 200_000
/** Default maximum supporting-file length in characters. */
export const DEFAULT_MAX_SUPPORTING_FILE_CHARS = 1_048_576
/** Maximum accepted maxSupportingFileChars setting. */
export const MAX_SUPPORTING_FILE_CHARS_LIMIT = 2_000_000
/** Default maximum unresolved proposal count. */
export const DEFAULT_MAX_PENDING_PROPOSALS = 64
/** Maximum accepted maxPendingProposals setting. */
export const MAX_PENDING_PROPOSALS_LIMIT = 256
/** Maximum accepted skill name length. */
export const MAX_NAME_LENGTH = 64
/** Maximum accepted SKILL.md description length. */
export const MAX_DESCRIPTION_LENGTH = 1024
const MAX_RATIONALE_CHARS = 2000
const MAX_EVIDENCE_ITEMS = 8
const MAX_EVIDENCE_CHARS = 500
const SUPPORTING_DIRECTORIES = new Set(['references', 'templates', 'scripts', 'assets'])

/** Actions accepted by the managed-skill authoring tool. */
export type SkillAction = 'create' | 'patch' | 'write_file' | 'remove_file' | 'remove' | 'deprecate'
/** Lifecycle state of one managed skill. */
export type ManagedSkillStatus = 'active' | 'deprecated' | 'removed'
/** Disposition of one staged proposal. */
export type SkillProposalStatus = 'pending' | 'accepted' | 'rejected' | 'refused' | 'conflict'

/** Unresolved deployment settings for the authoring store. */
export interface SkillAuthoringConfig {
  /** Absolute managed skill root. Defaults to `$DSH_HOME/agent-skills`. */
  directory?: string
  /** Maximum characters in one SKILL.md. Defaults to 100000. */
  maxSkillChars?: number
  /** Maximum characters in one supporting file. Defaults to 1048576. */
  maxSupportingFileChars?: number
  /** Maximum unresolved proposals retained in state. Defaults to 64. */
  maxPendingProposals?: number
  /** Whether the provider watches its root for direct filesystem changes. Defaults to true. */
  watch?: boolean
}

/** Validated settings for the authoring store and provider. */
export interface SkillAuthoringOptions {
  readonly directory: string
  readonly maxSkillChars: number
  readonly maxSupportingFileChars: number
  readonly maxPendingProposals: number
  readonly watch: boolean
}

/** Input used to stage one skill mutation proposal. */
export interface SkillProposalInput {
  readonly action: SkillAction
  readonly name: string
  readonly rationale: string
  readonly evidence?: readonly string[] | undefined
  readonly sourceSessionId: string
  readonly activityIds?: readonly string[] | undefined
  readonly filePath?: string | undefined
  readonly content?: string | undefined
  readonly fileContent?: string | undefined
  readonly oldText?: string | undefined
  readonly newText?: string | undefined
  readonly replaceAll?: boolean | undefined
}

/** Stable identity-bearing fields of one staged proposal. */
export interface SkillProposalSubmission {
  readonly version: 1
  readonly proposalId: string
  readonly action: SkillAction
  readonly name: string
  readonly rationale: string
  readonly evidence: readonly string[]
  readonly sourceSessionId: string
  readonly activityIds: readonly string[]
  readonly createdAt: string
  readonly digest: string
  readonly filePath?: string
  readonly content?: string
  readonly oldText?: string
  readonly newText?: string
  readonly replaceAll?: boolean
  readonly expectedFileHash?: string
  readonly expectedTreeHash?: string
}

/** Durable proposal record including its owner decision. */
export interface SkillProposalRecord extends Omit<SkillProposalSubmission, 'digest'> {
  readonly digest: string
  readonly status: SkillProposalStatus
  readonly decidedAt?: string
  readonly decisionReason?: string
  readonly result?: string
}

/** One accepted change in a managed skill's history. */
export interface SkillHistoryEntry {
  readonly action: SkillAction
  readonly proposalId: string
  readonly at: string
  readonly sessionId: string
  readonly activityIds: readonly string[]
  readonly rationale: string
  readonly evidence: readonly string[]
  readonly filePath?: string
  readonly contentHash?: string
  readonly archivePath?: string
}

/** Durable lifecycle, usage, and origin record for one managed skill. */
export interface ManagedSkillRecord {
  readonly name: string
  readonly status: ManagedSkillStatus
  readonly createdAt: string
  readonly updatedAt: string
  readonly createdByProposalId: string
  readonly createdBySessionId: string
  readonly createdByActivityIds: readonly string[]
  readonly lastProposalId: string
  readonly lastSessionId: string
  readonly lastActivityIds: readonly string[]
  readonly usageCount: number
  readonly lastUsedAt?: string
  readonly lastUsedSessionId?: string
  readonly archivePath?: string
  readonly history: readonly SkillHistoryEntry[]
}

/** Durable store contents. */
export interface SkillAuthoringState {
  readonly version: 1
  readonly skills: Record<string, ManagedSkillRecord>
  readonly proposals: Record<string, SkillProposalRecord>
}

/** Read-only snapshot used by the curation tool. */
export interface SkillAuthoringSnapshot {
  readonly skills: Readonly<Record<string, ManagedSkillRecord>>
  readonly proposals: Readonly<Record<string, SkillProposalRecord>>
}

/** Result of one accepted proposal. */
export interface SkillAcceptance {
  readonly name: string
  readonly action: SkillAction
  readonly status: ManagedSkillStatus
  readonly filePath?: string
  readonly archivePath?: string
}

type SkillErrorCode = string
type FileSnapshot = { path: string; text: string | undefined; hash: string | undefined }

/**
 * Create a structured skill-authoring failure.
 * @param code - stable failure class.
 * @param message - actionable owner- or agent-facing description.
 * @param cause - optional underlying failure.
 * @returns a typed HarnessError carrying the code.
 */
export function skillAuthoringError(code: SkillErrorCode, message: string, cause?: unknown): HarnessError {
  return new HarnessError(message, code, cause === undefined ? undefined : { cause })
}

function defaultDirectory(): string {
  const home = process.env.DSH_HOME !== undefined && process.env.DSH_HOME.trim() !== ''
    ? process.env.DSH_HOME
    : join(homedir(), '.dsh')
  return join(home, 'agent-skills')
}

function integerOption(name: string, value: number, min: number, max: number): number {
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw skillAuthoringError('SKILL_INVALID_OPTIONS', `tool-skill-authoring: ${name} must be an integer from ${min} to ${max}`)
  }
  return value
}

/**
 * Resolve and validate deployment authoring settings.
 * @param config - unresolved plugin settings.
 * @returns validated absolute settings.
 */
export function resolveSkillAuthoringOptions(config: SkillAuthoringConfig = {}): SkillAuthoringOptions {
  const rawDirectory = config.directory ?? defaultDirectory()
  if (!isAbsolute(rawDirectory)) {
    throw skillAuthoringError('SKILL_INVALID_OPTIONS', 'tool-skill-authoring: directory must be an absolute path')
  }
  return {
    directory: rawDirectory,
    maxSkillChars: integerOption(
      'maxSkillChars',
      config.maxSkillChars ?? DEFAULT_MAX_SKILL_CHARS,
      1,
      MAX_SKILL_CHARS_LIMIT,
    ),
    maxSupportingFileChars: integerOption(
      'maxSupportingFileChars',
      config.maxSupportingFileChars ?? DEFAULT_MAX_SUPPORTING_FILE_CHARS,
      1,
      MAX_SUPPORTING_FILE_CHARS_LIMIT,
    ),
    maxPendingProposals: integerOption(
      'maxPendingProposals',
      config.maxPendingProposals ?? DEFAULT_MAX_PENDING_PROPOSALS,
      1,
      MAX_PENDING_PROPOSALS_LIMIT,
    ),
    watch: config.watch !== false,
  }
}

function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(item => typeof item === 'string')
}

function isAction(value: unknown): value is SkillAction {
  return value === 'create' || value === 'patch' || value === 'write_file'
    || value === 'remove_file' || value === 'remove' || value === 'deprecate'
}

function isManagedStatus(value: unknown): value is ManagedSkillStatus {
  return value === 'active' || value === 'deprecated' || value === 'removed'
}

function isProposalStatus(value: unknown): value is SkillProposalStatus {
  return value === 'pending' || value === 'accepted' || value === 'rejected' || value === 'refused' || value === 'conflict'
}

function corrupt(message: string, cause?: unknown): HarnessError {
  return skillAuthoringError('SKILL_STORE_CORRUPT', `managed skill state is invalid: ${message}`, cause)
}

function optionalString(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key]
  if (value === undefined) return undefined
  if (typeof value !== 'string') throw corrupt(`${key} must be a string`)
  return value
}

function requiredString(record: Record<string, unknown>, key: string): string {
  const value = record[key]
  if (typeof value !== 'string' || value.length === 0) throw corrupt(`${key} must be a non-empty string`)
  return value
}

function optionalBoolean(record: Record<string, unknown>, key: string): boolean | undefined {
  const value = record[key]
  if (value === undefined) return undefined
  if (typeof value !== 'boolean') throw corrupt(`${key} must be a boolean`)
  return value
}

function parseHistory(value: unknown, name: string): SkillHistoryEntry[] {
  if (!Array.isArray(value)) throw corrupt(`${name}: history must be an array`)
  return value.map((item, index) => {
    if (!isRecord(item)) throw corrupt(`${name}: history[${index}] must be an object`)
    const action = item.action
    if (!isAction(action)) throw corrupt(`${name}: history[${index}].action is invalid`)
    if (!isStringArray(item.activityIds) || !isStringArray(item.evidence)) {
      throw corrupt(`${name}: history[${index}] activityIds and evidence must be string arrays`)
    }
    const filePath = optionalString(item, 'filePath')
    const contentHash = optionalString(item, 'contentHash')
    const archivePath = optionalString(item, 'archivePath')
    return {
      action,
      proposalId: requiredString(item, 'proposalId'),
      at: requiredString(item, 'at'),
      sessionId: requiredString(item, 'sessionId'),
      activityIds: item.activityIds,
      rationale: requiredString(item, 'rationale'),
      evidence: item.evidence,
      ...filePath === undefined ? {} : { filePath },
      ...contentHash === undefined ? {} : { contentHash },
      ...archivePath === undefined ? {} : { archivePath },
    }
  })
}

function parseSkillRecord(key: string, value: unknown): ManagedSkillRecord {
  if (!isRecord(value)) throw corrupt(`${key}: skill record must be an object`)
  if (requiredString(value, 'name') !== key) throw corrupt(`${key}: name must match its key`)
  const status = value.status
  if (!isManagedStatus(status)) throw corrupt(`${key}: status is invalid`)
  if (!isStringArray(value.createdByActivityIds) || !isStringArray(value.lastActivityIds)) {
    throw corrupt(`${key}: Activity origin must be string arrays`)
  }
  if (!Number.isSafeInteger(value.usageCount) || (value.usageCount as number) < 0) {
    throw corrupt(`${key}: usageCount must be a non-negative integer`)
  }
  const lastUsedAt = optionalString(value, 'lastUsedAt')
  const lastUsedSessionId = optionalString(value, 'lastUsedSessionId')
  const archivePath = optionalString(value, 'archivePath')
  return {
    name: key,
    status,
    createdAt: requiredString(value, 'createdAt'),
    updatedAt: requiredString(value, 'updatedAt'),
    createdByProposalId: requiredString(value, 'createdByProposalId'),
    createdBySessionId: requiredString(value, 'createdBySessionId'),
    createdByActivityIds: value.createdByActivityIds,
    lastProposalId: requiredString(value, 'lastProposalId'),
    lastSessionId: requiredString(value, 'lastSessionId'),
    lastActivityIds: value.lastActivityIds,
    usageCount: value.usageCount as number,
    ...lastUsedAt === undefined ? {} : { lastUsedAt },
    ...lastUsedSessionId === undefined ? {} : { lastUsedSessionId },
    ...archivePath === undefined ? {} : { archivePath },
    history: parseHistory(value.history, key),
  }
}

function parseProposalRecord(key: string, value: unknown): SkillProposalRecord {
  if (!isRecord(value)) throw corrupt(`${key}: proposal record must be an object`)
  if (value.version !== 1) throw corrupt(`${key}: unsupported proposal version`)
  if (requiredString(value, 'proposalId') !== key) throw corrupt(`${key}: proposalId must match its key`)
  const action = value.action
  if (!isAction(action)) throw corrupt(`${key}: action is invalid`)
  const status = value.status
  if (!isProposalStatus(status)) throw corrupt(`${key}: status is invalid`)
  if (!isStringArray(value.evidence) || !isStringArray(value.activityIds)) {
    throw corrupt(`${key}: evidence and activityIds must be string arrays`)
  }
  const filePath = optionalString(value, 'filePath')
  const content = optionalString(value, 'content')
  const oldText = optionalString(value, 'oldText')
  const newText = optionalString(value, 'newText')
  const expectedFileHash = optionalString(value, 'expectedFileHash')
  const expectedTreeHash = optionalString(value, 'expectedTreeHash')
  const replaceAll = optionalBoolean(value, 'replaceAll')
  const decidedAt = optionalString(value, 'decidedAt')
  const decisionReason = optionalString(value, 'decisionReason')
  const result = optionalString(value, 'result')
  return {
    version: 1,
    proposalId: key,
    action,
    name: requiredString(value, 'name'),
    rationale: requiredString(value, 'rationale'),
    evidence: value.evidence,
    sourceSessionId: requiredString(value, 'sourceSessionId'),
    activityIds: value.activityIds,
    createdAt: requiredString(value, 'createdAt'),
    digest: requiredString(value, 'digest'),
    status,
    ...filePath === undefined ? {} : { filePath },
    ...content === undefined ? {} : { content },
    ...oldText === undefined ? {} : { oldText },
    ...newText === undefined ? {} : { newText },
    ...replaceAll === undefined ? {} : { replaceAll },
    ...expectedFileHash === undefined ? {} : { expectedFileHash },
    ...expectedTreeHash === undefined ? {} : { expectedTreeHash },
    ...decidedAt === undefined ? {} : { decidedAt },
    ...decisionReason === undefined ? {} : { decisionReason },
    ...result === undefined ? {} : { result },
  }
}

function emptyState(): SkillAuthoringState {
  return { version: 1, skills: {}, proposals: {} }
}

function parseState(text: string | undefined): SkillAuthoringState {
  if (text === undefined || text.trim() === '') return emptyState()
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch (error) {
    throw corrupt('state file is not valid JSON', error)
  }
  if (!isRecord(raw) || raw.version !== 1 || !isRecord(raw.skills) || !isRecord(raw.proposals)) {
    throw corrupt('root must contain version 1, skills, and proposals')
  }
  const skills: Record<string, ManagedSkillRecord> = {}
  for (const [name, value] of Object.entries(raw.skills)) skills[name] = parseSkillRecord(name, value)
  const proposals: Record<string, SkillProposalRecord> = {}
  for (const [id, value] of Object.entries(raw.proposals)) proposals[id] = parseProposalRecord(id, value)
  return { version: 1, skills, proposals }
}

function serializeState(state: SkillAuthoringState): string {
  return `${JSON.stringify(state)}\n`
}

async function readTextIfPresent(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, 'utf8')
  } catch (error) {
    if (error !== null && typeof error === 'object' && 'code' in error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) {
      return undefined
    }
    throw error
  }
}

async function exists(path: string): Promise<boolean> {
  try {
    await lstat(path)
    return true
  } catch (error) {
    /* v8 ignore start -- non-absent lstat failures need host permissions the tests cannot revoke on every supported host. */
    if (error !== null && typeof error === 'object' && 'code' in error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) {
      return false
    }
    throw error
    /* v8 ignore stop */
  }
}

function frontmatter(content: string): { data: Record<string, unknown>; body: string } {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/u.exec(content)
  if (match === null) {
    throw skillAuthoringError('SKILL_INVALID_DOCUMENT', 'SKILL.md must start with closed YAML frontmatter')
  }
  let data: unknown
  try {
    data = parseYaml(match[1] as string)
  } catch (error) {
    throw skillAuthoringError('SKILL_INVALID_DOCUMENT', 'SKILL.md frontmatter is not valid YAML', error)
  }
  if (!isRecord(data)) {
    throw skillAuthoringError('SKILL_INVALID_DOCUMENT', 'SKILL.md frontmatter must be a YAML mapping')
  }
  return { data, body: match[2] as string }
}

function validateDocument(content: string, expectedName: string, options: SkillAuthoringOptions): string {
  if (content.length > options.maxSkillChars) {
    throw skillAuthoringError(
      'SKILL_TOO_LARGE',
      `SKILL.md is ${content.length} characters; the limit is ${options.maxSkillChars}`,
    )
  }
  const parsed = frontmatter(content)
  const name = parsed.data.name
  if (typeof name !== 'string' || !isSkillName(name)) {
    throw skillAuthoringError('SKILL_INVALID_DOCUMENT', 'SKILL.md frontmatter must declare a valid lowercase skill name')
  }
  if (name !== expectedName) {
    throw skillAuthoringError('SKILL_INVALID_DOCUMENT', `SKILL.md frontmatter name must be "${expectedName}"`)
  }
  const description = parsed.data.description
  if (typeof description !== 'string' || description.trim() === '') {
    throw skillAuthoringError('SKILL_INVALID_DOCUMENT', 'SKILL.md frontmatter must declare a non-empty description')
  }
  if (description.length > MAX_DESCRIPTION_LENGTH) {
    throw skillAuthoringError(
      'SKILL_INVALID_DOCUMENT',
      `SKILL.md description is ${description.length} characters; the limit is ${MAX_DESCRIPTION_LENGTH}`,
    )
  }
  if (parsed.body.trim() === '') {
    throw skillAuthoringError('SKILL_INVALID_DOCUMENT', 'SKILL.md must contain instructions after its frontmatter')
  }
  const findings = scanSkillContent(content)
  if (findings.length > 0) {
    throw skillAuthoringError(
      'SKILL_UNSAFE_CONTENT',
      `SKILL.md blocked by the skill threat scan: ${formatSkillScanFindings('SKILL.md', findings)}`,
    )
  }
  return description
}

function validateSupportingContent(content: string, filePath: string, options: SkillAuthoringOptions): void {
  if (content.length > options.maxSupportingFileChars) {
    throw skillAuthoringError(
      'SKILL_TOO_LARGE',
      `${filePath} is ${content.length} characters; the limit is ${options.maxSupportingFileChars}`,
    )
  }
  const findings = scanSkillContent(content)
  if (findings.length > 0) {
    throw skillAuthoringError(
      'SKILL_UNSAFE_CONTENT',
      `${filePath} blocked by the skill threat scan: ${formatSkillScanFindings(filePath, findings)}`,
    )
  }
}

function validateName(name: string): void {
  if (name.length > MAX_NAME_LENGTH || !isSkillName(name)) {
    throw skillAuthoringError(
      'SKILL_INVALID_NAME',
      `skill name must be lowercase kebab-case, start with a letter or digit, and be at most ${MAX_NAME_LENGTH} characters`,
    )
  }
}

function validateRelativeFile(filePath: string, allowSkillDocument: boolean): string {
  if (filePath === '' || filePath.includes('\\') || isAbsolute(filePath)) {
    throw skillAuthoringError('SKILL_INVALID_FILE_PATH', 'skill file path must be a relative forward-slash path')
  }
  const segments = filePath.split('/')
  if (segments.some(segment => segment === '' || segment === '.' || segment === '..')) {
    throw skillAuthoringError('SKILL_INVALID_FILE_PATH', 'skill file path must not contain empty, dot, or parent segments')
  }
  if (segments.length === 1 && segments[0] === 'SKILL.md') {
    if (!allowSkillDocument) {
      throw skillAuthoringError('SKILL_INVALID_FILE_PATH', 'SKILL.md is managed through create, patch, and remove, not file actions')
    }
    return filePath
  }
  if (segments.length < 2 || !SUPPORTING_DIRECTORIES.has(segments[0] as string)) {
    throw skillAuthoringError(
      'SKILL_INVALID_FILE_PATH',
      'supporting files must live under references/, templates/, scripts/, or assets/',
    )
  }
  return filePath
}

function validateRationale(rationale: string): string {
  const trimmed = rationale.trim()
  if (trimmed === '') throw skillAuthoringError('SKILL_INVALID_PROPOSAL', 'rationale is required')
  if (trimmed.length > MAX_RATIONALE_CHARS) {
    throw skillAuthoringError('SKILL_INVALID_PROPOSAL', `rationale exceeds ${MAX_RATIONALE_CHARS} characters`)
  }
  return trimmed
}

function validateEvidence(evidence: readonly string[] | undefined): string[] {
  const values = evidence ?? []
  if (values.length > MAX_EVIDENCE_ITEMS) {
    throw skillAuthoringError('SKILL_INVALID_PROPOSAL', `evidence may contain at most ${MAX_EVIDENCE_ITEMS} items`)
  }
  return values.map((value) => {
    const trimmed = value.trim()
    if (trimmed === '') throw skillAuthoringError('SKILL_INVALID_PROPOSAL', 'evidence items must not be empty')
    if (trimmed.length > MAX_EVIDENCE_CHARS) {
      throw skillAuthoringError('SKILL_INVALID_PROPOSAL', `evidence items may not exceed ${MAX_EVIDENCE_CHARS} characters`)
    }
    return trimmed
  })
}

function validateSource(sourceSessionId: string, activityIds: readonly string[]): { sourceSessionId: string; activityIds: string[] } {
  if (sourceSessionId.trim() === '') {
    throw skillAuthoringError('SKILL_INVALID_PROPOSAL', 'source Session id is required')
  }
  const normalized = [...new Set(activityIds.map(id => id.trim()).filter(id => id !== ''))]
  return { sourceSessionId, activityIds: normalized }
}

function skillDirectory(options: SkillAuthoringOptions, name: string): string {
  return join(options.directory, name)
}

async function pathKind(path: string): Promise<'file' | 'directory' | 'symlink' | 'other' | undefined> {
  let info
  try {
    info = await lstat(path)
  } catch (error) {
    /* v8 ignore start -- non-absent lstat failures need host permissions the tests cannot revoke on every supported host. */
    if (error !== null && typeof error === 'object' && 'code' in error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) {
      return undefined
    }
    throw error
    /* v8 ignore stop */
  }
  if (info.isSymbolicLink()) return 'symlink'
  if (info.isDirectory()) return 'directory'
  /* v8 ignore start -- special directory entries are platform-specific. */
  if (info.isFile()) return 'file'
  return 'other'
  /* v8 ignore stop */
}

async function assertSafeTargetPath(root: string, target: string): Promise<void> {
  const path = relative(root, target)
  if (path === '' || path.startsWith('..') || isAbsolute(path)) {
    throw skillAuthoringError('SKILL_UNSAFE_PATH', 'managed skill target escaped the isolated skill root')
  }
  let current = root
  const segments = path.split(sep)
  for (let index = 0; index < segments.length; index += 1) {
    current = join(current, segments[index] as string)
    const kind = await pathKind(current)
    if (kind === undefined) return
    if (kind === 'symlink') {
      throw skillAuthoringError('SKILL_UNSAFE_PATH', `managed skill path contains a symbolic link at ${segments.slice(0, index + 1).join('/')}`)
    }
    if (index < segments.length - 1 && kind !== 'directory') {
      throw skillAuthoringError('SKILL_UNSAFE_PATH', 'managed skill path parent must be a directory')
    }
  }
}

async function treeEntries(root: string, relative = ''): Promise<Array<{ path: string; hash: string }>> {
  const directory = relative === '' ? root : join(root, relative)
  const entries = await readdir(directory, { withFileTypes: true })
  const result: Array<{ path: string; hash: string }> = []
  for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
    const child = relative === '' ? entry.name : `${relative}/${entry.name}`
    if (entry.isSymbolicLink()) {
      throw skillAuthoringError('SKILL_UNSAFE_PATH', `managed skill tree contains a symbolic link at ${child}`)
    }
    if (entry.isDirectory()) {
      result.push(...await treeEntries(root, child))
      continue
    }
    /* v8 ignore else -- special directory entries are platform-specific. */
    if (entry.isFile()) {
      result.push({ path: child, hash: sha256(await readFile(join(root, child), 'utf8')) })
    } else {
      /* v8 ignore next -- special directory entries are platform-specific. */
      throw skillAuthoringError('SKILL_UNSAFE_PATH', `managed skill tree contains an unsupported entry at ${child}`)
    }
  }
  return result
}

async function treeFingerprint(root: string): Promise<string> {
  return sha256(JSON.stringify(await treeEntries(root)))
}

async function requireDirectory(path: string): Promise<void> {
  const kind = await pathKind(path)
  if (kind !== 'directory') {
    throw skillAuthoringError('SKILL_UNSAFE_PATH', 'managed skill path must be a real directory, not a symlink or file')
  }
}

function fileHash(text: string | undefined): string | undefined {
  return text === undefined ? undefined : sha256(text)
}

async function snapshotFile(path: string, filePath: string): Promise<FileSnapshot> {
  const kind = await pathKind(path)
  /* v8 ignore start -- assertSafeTargetPath rejects symbolic links before this guard; special files are platform-specific. */
  if (kind === 'symlink' || kind === 'other') {
    throw skillAuthoringError('SKILL_UNSAFE_PATH', `managed skill file ${filePath} is not a regular file`)
  }
  /* v8 ignore stop */
  if (kind === 'directory') {
    throw skillAuthoringError('SKILL_UNSAFE_PATH', `managed skill file ${filePath} is a directory`)
  }
  const text = kind === 'file' ? await readFile(path, 'utf8') : undefined
  return { path, text, hash: fileHash(text) }
}

function proposalDigestFields(record: SkillProposalSubmission | SkillProposalRecord | Omit<SkillProposalSubmission, 'digest'>): string {
  const excluded = new Set(['digest', 'status', 'decidedAt', 'decisionReason', 'result'])
  const ordered = Object.entries(record)
    .filter(([key]) => !excluded.has(key))
    .sort(([left], [right]) => left.localeCompare(right))
  return sha256(JSON.stringify(Object.fromEntries(ordered)))
}

/**
 * Compute the stable digest of a proposal's owner-reviewed identity and payload.
 * @param record - proposal submission or stored proposal record.
 * @returns SHA-256 digest over all fields except the digest and decision fields.
 */
export function skillProposalDigest(record: SkillProposalSubmission | SkillProposalRecord | Omit<SkillProposalSubmission, 'digest'>): string {
  return proposalDigestFields(record)
}

function historyEntry(proposal: SkillProposalRecord, acceptedAt: string, contentHash?: string, archivePath?: string): SkillHistoryEntry {
  return {
    action: proposal.action,
    proposalId: proposal.proposalId,
    at: acceptedAt,
    sessionId: proposal.sourceSessionId,
    activityIds: proposal.activityIds,
    rationale: proposal.rationale,
    evidence: proposal.evidence,
    ...proposal.filePath === undefined ? {} : { filePath: proposal.filePath },
    ...contentHash === undefined ? {} : { contentHash },
    ...archivePath === undefined ? {} : { archivePath },
  }
}

/** Durable store for isolated agent-managed skills, proposals, usage, and origin. */
export class SkillStore {
  private readonly options: SkillAuthoringOptions
  private readonly stateDirectory: string
  private readonly statePath: string
  private readonly onChange: (() => void) | undefined

  /**
   * @param options - validated isolated root and bounds.
   * @param onChange - notification called after a successful accepted mutation.
   */
  constructor(options: SkillAuthoringOptions, onChange?: () => void) {
    this.options = options
    this.stateDirectory = join(options.directory, SKILL_STATE_DIRECTORY)
    this.statePath = join(this.stateDirectory, SKILL_STATE_FILE)
    this.onChange = onChange
  }

  /**
   * Read the current lifecycle and proposal snapshot without changing files.
   * @returns durable skills and proposals.
   */
  async snapshot(): Promise<SkillAuthoringSnapshot> {
    const state = await this.readState()
    return { skills: state.skills, proposals: state.proposals }
  }

  /**
   * List active and deprecated managed skill names that the provider must hide.
   * @returns non-active managed names.
   */
  async hiddenNames(): Promise<Set<string>> {
    const state = await this.readState()
    return new Set(Object.values(state.skills)
      .filter(skill => skill.status !== 'active')
      .map(skill => skill.name))
  }

  /**
   * Stage one proposal under the state lock. No accepted skill file changes.
   * @param input - action, target, proposed content, rationale, and origin.
   * @returns the immutable owner-review proposal record.
   */
  async propose(input: SkillProposalInput): Promise<SkillProposalRecord> {
    validateName(input.name)
    const rationale = validateRationale(input.rationale)
    const evidence = validateEvidence(input.evidence)
    const source = validateSource(input.sourceSessionId, input.activityIds ?? [])
    await mkdir(this.stateDirectory, { recursive: true, mode: 0o700 })
    return this.withLock(async () => {
      const state = await this.readState()
      if (Object.values(state.proposals).filter(proposal => proposal.status === 'pending').length >= this.options.maxPendingProposals) {
        throw skillAuthoringError('SKILL_PROPOSAL_LIMIT', 'resolve pending skill proposals before staging more')
      }
      const submission = await this.submissionFor(state, input, rationale, evidence, source)
      const record: SkillProposalRecord = { ...submission, status: 'pending' }
      state.proposals[record.proposalId] = record
      await this.writeState(state)
      return record
    })
  }

  /**
   * Read every proposal still awaiting an owner decision.
   * @returns pending skill proposal records in state order.
   */
  async pendingProposals(): Promise<SkillProposalRecord[]> {
    const state = await this.readState()
    return Object.values(state.proposals).filter(proposal => proposal.status === 'pending')
  }

  /**
   * Read one proposal with its status and optional decision.
   * @param proposalId - proposal identity to look up.
   * @returns the proposal record, or undefined when no proposal has that id.
   */
  async proposal(proposalId: string): Promise<SkillProposalRecord | undefined> {
    return (await this.readState()).proposals[proposalId]
  }

  private async submissionFor(
    state: SkillAuthoringState,
    input: SkillProposalInput,
    rationale: string,
    evidence: readonly string[],
    source: { sourceSessionId: string; activityIds: string[] },
  ): Promise<SkillProposalSubmission> {
    const proposalId = randomUUID()
    const createdAt = new Date().toISOString()
    const base = {
      version: 1 as const,
      proposalId,
      action: input.action,
      name: input.name,
      rationale,
      evidence,
      sourceSessionId: source.sourceSessionId,
      activityIds: source.activityIds,
      createdAt,
    }
    const skill = state.skills[input.name]
    const skillDir = skillDirectory(this.options, input.name)
    const rejectRemoved = (message: string) => skillAuthoringError('SKILL_STATE_CONFLICT', message)

    if (input.action === 'create') {
      if (
        input.fileContent !== undefined
        || input.oldText !== undefined
        || input.newText !== undefined
        || input.filePath !== undefined
        || input.replaceAll !== undefined
      ) {
        throw skillAuthoringError('SKILL_INVALID_PROPOSAL', 'create accepts only content, name, rationale, and evidence')
      }
      if (input.content === undefined) throw skillAuthoringError('SKILL_INVALID_PROPOSAL', 'create requires content')
      if (skill !== undefined && skill.status !== 'removed') throw rejectRemoved(`skill "${input.name}" already exists`)
      if (await exists(skillDir)) throw rejectRemoved(`skill directory "${input.name}" already exists`)
      await assertSafeTargetPath(this.options.directory, join(skillDir, 'SKILL.md'))
      validateDocument(input.content, input.name, this.options)
      const submission: Omit<SkillProposalSubmission, 'digest'> = {
        ...base,
        filePath: 'SKILL.md',
        content: input.content,
      }
      return { ...submission, digest: skillProposalDigest(submission) }
    }

    if (skill === undefined) throw rejectRemoved(`skill "${input.name}" is not managed by this store`)
    if (skill.status === 'removed') throw rejectRemoved(`skill "${input.name}" was removed`)
    if (input.action === 'remove') {
      if (
        input.filePath !== undefined
        || input.content !== undefined
        || input.fileContent !== undefined
        || input.oldText !== undefined
        || input.newText !== undefined
      ) {
        throw skillAuthoringError('SKILL_INVALID_PROPOSAL', 'remove accepts only name, rationale, and evidence')
      }
      await requireDirectory(skillDir)
      const submission: Omit<SkillProposalSubmission, 'digest'> = {
        ...base,
        expectedTreeHash: await treeFingerprint(skillDir),
      }
      return { ...submission, digest: skillProposalDigest(submission) }
    }
    if (input.action === 'deprecate') {
      if (
        input.filePath !== undefined
        || input.content !== undefined
        || input.fileContent !== undefined
        || input.oldText !== undefined
        || input.newText !== undefined
      ) {
        throw skillAuthoringError('SKILL_INVALID_PROPOSAL', 'deprecate accepts only name, rationale, and evidence')
      }
      if (skill.status !== 'active') throw rejectRemoved(`skill "${input.name}" is not active`)
      await requireDirectory(skillDir)
      const submission: Omit<SkillProposalSubmission, 'digest'> = { ...base }
      return { ...submission, digest: skillProposalDigest(submission) }
    }
    if (skill.status !== 'active') throw rejectRemoved(`skill "${input.name}" is not active`)
    if (input.action === 'write_file' || input.action === 'remove_file') {
      if (input.filePath === undefined) throw skillAuthoringError('SKILL_INVALID_PROPOSAL', `${input.action} requires file_path`)
      const filePath = validateRelativeFile(input.filePath, false)
      await requireDirectory(skillDir)
      await assertSafeTargetPath(this.options.directory, join(skillDir, filePath))
      const snapshot = await snapshotFile(join(skillDir, filePath), filePath)
      if (input.action === 'remove_file') {
        if (
          input.content !== undefined
          || input.fileContent !== undefined
          || input.oldText !== undefined
          || input.newText !== undefined
          || input.replaceAll !== undefined
        ) {
          throw skillAuthoringError('SKILL_INVALID_PROPOSAL', 'remove_file accepts only file_path, name, rationale, and evidence')
        }
        if (snapshot.text === undefined) throw skillAuthoringError('SKILL_FILE_NOT_FOUND', `supporting file ${filePath} does not exist`)
        const submission: Omit<SkillProposalSubmission, 'digest'> = {
          ...base,
          filePath,
          expectedFileHash: snapshot.hash as string,
        }
        return { ...submission, digest: skillProposalDigest(submission) }
      }
      if (input.fileContent === undefined) throw skillAuthoringError('SKILL_INVALID_PROPOSAL', 'write_file requires file_content')
      if (input.content !== undefined || input.oldText !== undefined || input.newText !== undefined || input.replaceAll !== undefined) {
        throw skillAuthoringError('SKILL_INVALID_PROPOSAL', 'write_file accepts only file_path, file_content, name, rationale, and evidence')
      }
      validateSupportingContent(input.fileContent, filePath, this.options)
      const submission: Omit<SkillProposalSubmission, 'digest'> = {
        ...base,
        filePath,
        content: input.fileContent,
        ...snapshot.hash === undefined ? {} : { expectedFileHash: snapshot.hash },
      }
      return { ...submission, digest: skillProposalDigest(submission) }
    }

    const action: string = input.action
    if (action !== 'patch') throw skillAuthoringError('SKILL_INVALID_PROPOSAL', `unsupported action ${action}`)
    if (input.fileContent !== undefined) {
      throw skillAuthoringError('SKILL_INVALID_PROPOSAL', 'patch accepts content or old_text/new_text, not file_content')
    }
    const filePath = validateRelativeFile(input.filePath ?? 'SKILL.md', true)
    await requireDirectory(skillDir)
    await assertSafeTargetPath(this.options.directory, join(skillDir, filePath))
    const snapshot = await snapshotFile(join(skillDir, filePath), filePath)
    if (snapshot.text === undefined) throw skillAuthoringError('SKILL_FILE_NOT_FOUND', `skill file ${filePath} does not exist`)
    if (input.content !== undefined && (input.oldText !== undefined || input.newText !== undefined || input.replaceAll !== undefined)) {
      throw skillAuthoringError('SKILL_INVALID_PROPOSAL', 'patch accepts either content or old_text/new_text, not both')
    }
    let content: string
    if (input.content !== undefined) {
      if (filePath !== 'SKILL.md') throw skillAuthoringError('SKILL_INVALID_PROPOSAL', 'full-rewrite patch is supported only for SKILL.md')
      content = input.content
    } else {
      if (input.oldText === undefined || input.oldText === '') throw skillAuthoringError('SKILL_INVALID_PROPOSAL', 'patch requires a non-empty old_text')
      if (input.newText === undefined) throw skillAuthoringError('SKILL_INVALID_PROPOSAL', 'patch requires new_text')
      const occurrences = snapshot.text.split(input.oldText).length - 1
      if (occurrences === 0) throw skillAuthoringError('SKILL_INVALID_PROPOSAL', 'patch old_text was not found in the target file')
      if (!input.replaceAll && occurrences > 1) {
        throw skillAuthoringError('SKILL_INVALID_PROPOSAL', 'patch old_text occurs more than once; provide more context or set replace_all')
      }
      content = input.replaceAll
        ? snapshot.text.split(input.oldText).join(input.newText)
        : snapshot.text.replace(input.oldText, input.newText)
    }
    if (filePath === 'SKILL.md') validateDocument(content, input.name, this.options)
    else validateSupportingContent(content, filePath, this.options)
    const submission: Omit<SkillProposalSubmission, 'digest'> = {
      ...base,
      filePath,
      content,
      expectedFileHash: snapshot.hash as string,
      ...input.oldText === undefined ? {} : { oldText: input.oldText },
      ...input.newText === undefined ? {} : { newText: input.newText },
      ...input.replaceAll === true ? { replaceAll: true } : {},
    }
    return { ...submission, digest: skillProposalDigest(submission) }
  }

  /**
   * Apply one owner-approved proposal after revalidating its digest and target state.
   * @param proposal - exact proposal the owner reviewed.
   * @returns the resulting skill status and relevant target.
   */
  async accept(proposal: SkillProposalRecord): Promise<SkillAcceptance> {
    await mkdir(this.stateDirectory, { recursive: true, mode: 0o700 })
    return this.withLock(async () => this.applyProposal(proposal))
  }

  private async applyProposal(proposal: SkillProposalRecord): Promise<SkillAcceptance> {
    const state = await this.readState()
    const stored = state.proposals[proposal.proposalId]
    if (stored === undefined) {
      throw skillAuthoringError('SKILL_PROPOSAL_NOT_FOUND', `no skill proposal has id ${proposal.proposalId}`)
    }
    if (stored.status !== 'pending') {
      throw skillAuthoringError('SKILL_PROPOSAL_ALREADY_DECIDED', `skill proposal ${proposal.proposalId} already has a decision`)
    }
    if (stored.digest !== proposal.digest || skillProposalDigest(stored) !== stored.digest) {
      await this.recordConflict(state, stored, 'the stored proposal differs from the owner-reviewed proposal')
    }
    const skill = state.skills[stored.name]
    const skillDir = skillDirectory(this.options, stored.name)
    const acceptedAt = new Date().toISOString()
    if (stored.action === 'create') {
      if (skill !== undefined && skill.status !== 'removed') {
        await this.recordConflict(state, stored, 'another active skill uses this name')
      }
      if (await exists(skillDir)) await this.recordConflict(state, stored, 'the skill directory appeared after staging')
      await assertSafeTargetPath(this.options.directory, join(skillDir, 'SKILL.md'))
    } else if (stored.action === 'remove') {
      if (skill === undefined || skill.status === 'removed') await this.recordConflict(state, stored, 'the skill is no longer managed')
      await requireDirectory(skillDir)
      if (await treeFingerprint(skillDir) !== stored.expectedTreeHash) {
        await this.recordConflict(state, stored, 'the managed skill tree changed after staging')
      }
    } else if (stored.action === 'deprecate') {
      if (skill === undefined || skill.status !== 'active') await this.recordConflict(state, stored, 'the skill is no longer active')
      await requireDirectory(skillDir)
    } else {
      if (skill === undefined || skill.status !== 'active') await this.recordConflict(state, stored, 'the skill is no longer active')
      const filePath = stored.filePath
      if (filePath === undefined) return await this.recordConflict(state, stored, 'the proposal has no target file')
      const target = join(skillDir, filePath)
      await assertSafeTargetPath(this.options.directory, target)
      const snapshot = await snapshotFile(target, filePath)
      if (stored.content === undefined) {
        if (stored.action !== 'remove_file') return await this.recordConflict(state, stored, 'the proposal has no content')
        if (snapshot.hash !== stored.expectedFileHash) {
          return await this.recordConflict(state, stored, 'the supporting file changed after staging')
        }
      } else if (snapshot.hash !== stored.expectedFileHash) {
        return await this.recordConflict(state, stored, 'the target file changed after staging')
      }
      if (stored.content !== undefined) {
        if (stored.action === 'patch' && filePath === 'SKILL.md') validateDocument(stored.content, stored.name, this.options)
        else validateSupportingContent(stored.content, filePath, this.options)
      }
    }

    const next = structuredClone(state)
    let archivePath: string | undefined
    let rollback: (() => Promise<void>) | undefined
    let contentHash: string | undefined
    if (stored.action === 'create') {
      const content = stored.content
      if (content === undefined) return await this.recordConflict(state, stored, 'the proposal has no content')
      await mkdir(this.options.directory, { recursive: true, mode: 0o700 })
      await mkdir(skillDir, { mode: 0o700 })
      const target = join(skillDir, 'SKILL.md')
      try {
        await writeFileAtomic(target, content, { mode: 0o600, dirMode: 0o700 })
      } catch (error) {
        await rm(skillDir, { recursive: true, force: true })
        throw skillAuthoringError('SKILL_COMMIT_FAILED', 'skill creation could not write SKILL.md', error)
      }
      contentHash = sha256(content)
      rollback = async () => { await rm(skillDir, { recursive: true, force: true }) }
    } else if (stored.action === 'patch' || stored.action === 'write_file') {
      const content = stored.content as string
      const filePath = stored.filePath as string
      const target = join(skillDir, filePath)
      const snapshot = await snapshotFile(target, filePath)
      await mkdir(dirname(target), { recursive: true, mode: 0o700 })
      await writeFileAtomic(target, content, { mode: 0o600, dirMode: 0o700 })
      contentHash = sha256(content)
      rollback = async () => {
        if (snapshot.text === undefined) await rm(target, { force: true })
        else await writeFileAtomic(target, snapshot.text, { mode: 0o600, dirMode: 0o700 })
      }
    } else if (stored.action === 'remove_file') {
      const filePath = stored.filePath as string
      const target = join(skillDir, filePath)
      const snapshot = await snapshotFile(target, filePath)
      const previous = snapshot.text as string
      await unlink(target)
      contentHash = snapshot.hash
      rollback = async () => { await writeFileAtomic(target, previous, { mode: 0o600, dirMode: 0o700 }) }
    } else if (stored.action === 'remove') {
      const archiveDir = join(this.stateDirectory, SKILL_ARCHIVE_DIRECTORY)
      await mkdir(archiveDir, { recursive: true, mode: 0o700 })
      archivePath = join(archiveDir, `${stored.name}-${Date.now()}-${randomUUID().slice(0, 8)}`)
      await rename(skillDir, archivePath)
      rollback = async () => { await rename(archivePath as string, skillDir) }
    }

    const nextSkill = this.nextSkill(next, stored, acceptedAt, archivePath, contentHash)
    next.proposals[stored.proposalId] = {
      ...stored,
      status: 'accepted',
      decidedAt: acceptedAt,
      ...stored.filePath === undefined ? {} : { result: stored.filePath },
    }
    try {
      await this.writeState(next)
    } catch (error) {
      try {
        await rollback?.()
      } catch (rollbackError) {
        throw skillAuthoringError(
          'SKILL_COMMIT_FAILED',
          'skill commit failed and its filesystem rollback also failed; inspect the managed root before retrying',
          rollbackError,
        )
      }
      throw skillAuthoringError('SKILL_COMMIT_FAILED', 'skill commit failed; the managed skill tree was rolled back', error)
    }
    this.onChange?.()
    return {
      name: stored.name,
      action: stored.action,
      status: nextSkill.status,
      ...stored.filePath === undefined ? {} : { filePath: stored.filePath },
      ...archivePath === undefined ? {} : { archivePath },
    }
  }

  private nextSkill(
    state: SkillAuthoringState,
    proposal: SkillProposalRecord,
    acceptedAt: string,
    archivePath: string | undefined,
    contentHash: string | undefined,
  ): ManagedSkillRecord {
    const existing = state.skills[proposal.name]
    const base = existing === undefined || (proposal.action === 'create' && existing.status === 'removed')
      ? {
        name: proposal.name,
        status: 'active' as const,
        createdAt: acceptedAt,
        updatedAt: acceptedAt,
        createdByProposalId: proposal.proposalId,
        createdBySessionId: proposal.sourceSessionId,
        createdByActivityIds: proposal.activityIds,
        lastProposalId: proposal.proposalId,
        lastSessionId: proposal.sourceSessionId,
        lastActivityIds: proposal.activityIds,
        usageCount: 0,
        history: [] as SkillHistoryEntry[],
      }
      : {
        ...existing,
        updatedAt: acceptedAt,
        lastProposalId: proposal.proposalId,
        lastSessionId: proposal.sourceSessionId,
        lastActivityIds: proposal.activityIds,
        history: [...existing.history],
      }
    const next: ManagedSkillRecord = {
      ...base,
      ...proposal.action === 'deprecate' ? { status: 'deprecated' as const } : {},
      ...proposal.action === 'remove' ? { status: 'removed' as const } : {},
      ...proposal.action === 'create' ? { status: 'active' as const } : {},
      ...archivePath === undefined ? {} : { archivePath },
      history: [...base.history, historyEntry(proposal, acceptedAt, contentHash, archivePath)],
    }
    state.skills[proposal.name] = next
    return next
  }

  /**
   * Record a non-acceptance disposition for a staged proposal.
   * @param proposal - exact proposal reviewed by the owner.
   * @param decision - rejected or refused.
   * @param options - optional reason for the audit record.
   */
  async recordDecision(
    proposal: SkillProposalRecord,
    decision: 'rejected' | 'refused',
    options: { reason?: string } = {},
  ): Promise<void> {
    await mkdir(this.stateDirectory, { recursive: true, mode: 0o700 })
    await this.withLock(async () => {
      const state = await this.readState()
      const stored = state.proposals[proposal.proposalId]
      if (stored === undefined) throw skillAuthoringError('SKILL_PROPOSAL_NOT_FOUND', `no skill proposal has id ${proposal.proposalId}`)
      if (stored.status !== 'pending') {
        throw skillAuthoringError('SKILL_PROPOSAL_ALREADY_DECIDED', `skill proposal ${proposal.proposalId} already has a decision`)
      }
      state.proposals[proposal.proposalId] = {
        ...stored,
        status: decision,
        decidedAt: new Date().toISOString(),
        ...options.reason === undefined ? {} : { decisionReason: options.reason },
      }
      await this.writeState(state)
    })
  }

  /**
   * Increment usage for one active managed skill.
   * @param name - skill name loaded by the model or a user gesture.
   * @param sessionId - Session that loaded the skill.
   */
  async recordUsage(name: string, sessionId: string): Promise<void> {
    await mkdir(this.stateDirectory, { recursive: true, mode: 0o700 })
    await this.withLock(async () => {
      const state = await this.readState()
      const skill = state.skills[name]
      if (skill === undefined || skill.status !== 'active') return
      state.skills[name] = {
        ...skill,
        usageCount: skill.usageCount + 1,
        lastUsedAt: new Date().toISOString(),
        lastUsedSessionId: sessionId,
      }
      await this.writeState(state)
    })
  }

  private async recordConflict(state: SkillAuthoringState, proposal: SkillProposalRecord, reason: string): Promise<never> {
    state.proposals[proposal.proposalId] = {
      ...proposal,
      status: 'conflict',
      decidedAt: new Date().toISOString(),
      decisionReason: reason,
    }
    await this.writeState(state)
    throw skillAuthoringError('SKILL_FILE_CONFLICT', `skill proposal ${proposal.proposalId} was not accepted: ${reason}`)
  }

  private async readState(): Promise<SkillAuthoringState> {
    return parseState(await readTextIfPresent(this.statePath))
  }

  private async writeState(state: SkillAuthoringState): Promise<void> {
    await mkdir(this.stateDirectory, { recursive: true, mode: 0o700 })
    await writeFileAtomic(this.statePath, serializeState(state), { mode: 0o600, dirMode: 0o700 })
  }

  private async withLock<T>(operation: () => Promise<T>): Promise<T> {
    return withFileLock(this.statePath, operation, { waitMs: 5000 })
  }
}
