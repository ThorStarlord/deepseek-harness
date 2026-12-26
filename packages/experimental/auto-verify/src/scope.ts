import { access } from 'node:fs/promises'
import { dirname, isAbsolute, relative, resolve } from 'node:path'
import type { SessionId } from '@deepseek-ai/dsh-session'

const CODE_EXTENSIONS = new Set(['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'])

const EDIT_TOOL_NAMES = new Set([
  'write_to_file',
  'replace_file_content',
  'multi_replace_file_content',
  'edit_file',
  'write_file',
  'write',
  'edit',
  'patch',
  'apply_patch',
])

/**
 * Return `true` when `toolName` is a file-editing tool whose outputs should trigger verification.
 * @param toolName - executed tool name.
 * @returns `true` if the tool edits workspace files.
 */
export function isEditToolName(toolName: string): boolean {
  return EDIT_TOOL_NAMES.has(toolName)
}

/**
 * Return `true` when `filePath` has a TypeScript or JavaScript source extension.
 * @param filePath - candidate file path.
 * @returns `true` if the file should trigger typecheck/lint verification.
 */
export function isCodeFile(filePath: string): boolean {
  const dot = filePath.lastIndexOf('.')
  if (dot < 0) return false
  return CODE_EXTENSIONS.has(filePath.slice(dot).toLowerCase())
}

/**
 * Extract candidate file paths from a tool's arguments object.
 * @param args - raw tool arguments.
 * @returns non-empty path strings found in common path fields or `apply_patch` headers.
 */
export function extractEditedPaths(args: unknown): string[] {
  if (typeof args !== 'object' || args === null) return []
  const record = args as Record<string, unknown>
  const paths: string[] = []
  const seen = new Set<string>()
  const add = (value: string): void => {
    const trimmed = value.trim()
    if (trimmed.length === 0 || seen.has(trimmed)) return
    seen.add(trimmed)
    paths.push(trimmed)
  }
  for (const key of ['path', 'filePath', 'file_path', 'targetFile', 'TargetFile', 'AbsolutePath', 'file']) {
    const val = record[key]
    if (typeof val === 'string') add(val)
  }
  const patch = record['input']
  if (typeof patch === 'string') {
    for (const line of patch.split(/\r?\n/)) {
      const match = /^\*\*\* (?:Add File|Update File|Delete File|Move to): (.+)$/.exec(line)
      if (match?.[1] !== undefined) add(match[1])
    }
  }
  return paths
}

async function exists(filePath: string): Promise<boolean> {
  try {
    await access(filePath)
    return true
  } catch {
    return false
  }
}

/**
 * Walk upward from an edited file to find the nearest owning workspace package
 * directory containing both `package.json` and `tsconfig.json`.
 * @param workspaceRoot - absolute workspace root.
 * @param filePath - absolute or workspace-relative edited file path.
 * @returns workspace-relative package directory (POSIX separators), or `undefined` if outside workspace or no package found.
 */
export async function resolveOwningPackage(
  workspaceRoot: string,
  filePath: string,
): Promise<string | undefined> {
  const root = resolve(workspaceRoot)
  const absFile = isAbsolute(filePath) ? resolve(filePath) : resolve(root, filePath)
  const relFromRoot = relative(root, absFile)
  if (relFromRoot === '' || relFromRoot.startsWith('..') || isAbsolute(relFromRoot)) {
    return undefined
  }

  let current = dirname(absFile)
  while (current.length >= root.length) {
    const rel = relative(root, current)
    if (rel.startsWith('..') || isAbsolute(rel)) break
    if (rel !== '' && await exists(resolve(current, 'package.json')) && await exists(resolve(current, 'tsconfig.json'))) {
      return rel.replace(/\\/g, '/')
    }
    const parent = dirname(current)
    if (parent === current) break
    current = parent
  }
  return undefined
}

/**
 * Resolve an edited root-level script file for fast per-file verification.
 * These files have no owning package manifest but are covered by the root
 * workspace's type-aware oxlint configuration.
 * @param workspaceRoot - absolute workspace root.
 * @param filePath - absolute or workspace-relative edited file path.
 * @returns normalized workspace-relative script path, or `undefined` when the file is not a root script.
 */
export async function resolveStandaloneScriptFile(
  workspaceRoot: string,
  filePath: string,
): Promise<string | undefined> {
  const root = resolve(workspaceRoot)
  const absFile = isAbsolute(filePath) ? resolve(filePath) : resolve(root, filePath)
  const rel = relative(root, absFile)
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) return undefined

  const normalized = rel.replace(/\\/g, '/')
  const target = resolveExecutionRoot(root, normalized)
  if (!target.packageDir.startsWith('scripts/') || !target.packageDir.endsWith('.ts')) return undefined
  if (!(await exists(resolve(target.cwd, 'package.json'))) || !(await exists(resolve(target.cwd, 'tsconfig.json')))) {
    return undefined
  }
  return normalized
}

const WORKTREE_PREFIX_RE = /^((?:\.agents\/)?\.?worktrees\/[^/]+)\/(.+)$/

/**
 * Resolve the effective subprocess `cwd` and relative `packageDir` for a package.
 * When `packageDir` lives inside a nested git worktree (e.g. `.worktrees/<name>/...`),
 * returns that worktree's root as `cwd` and the worktree-relative package path so
 * tools like `oxlint` do not treat the worktree's root config as a nested config.
 * @param workspaceRoot - absolute workspace directory.
 * @param packageDir - workspace-relative package directory (POSIX separators).
 * @returns effective `cwd` and `packageDir` for running checks.
 */
export function resolveExecutionRoot(
  workspaceRoot: string,
  packageDir: string,
): { cwd: string; packageDir: string } {
  const normalized = packageDir.replace(/\\/g, '/')
  const match = WORKTREE_PREFIX_RE.exec(normalized)
  if (!match?.[1] || !match[2]) {
    return { cwd: resolve(workspaceRoot), packageDir: normalized }
  }
  return {
    cwd: resolve(workspaceRoot, match[1]),
    packageDir: match[2],
  }
}

/**
 * Truncate diagnostic output to `maxChars` while preserving the start of the log.
 * @param text - raw combined stdout/stderr text.
 * @param maxChars - maximum characters to retain.
 * @returns trimmed diagnostic text.
 */
export function truncateOutput(text: string, maxChars: number): string {
  const trimmed = text.trim()
  if (trimmed.length <= maxChars) return trimmed
  const head = trimmed.slice(0, Math.max(0, maxChars - 32))
  return `${head}\n... [truncated ${trimmed.length - head.length} chars]`
}

/**
 * Tracks edited file paths and automatic self-healing retry counts per session/turn.
 */
export class TurnVerifyTracker {
  readonly #editedBySession = new Map<SessionId, Set<string>>()
  readonly #retriesByTurn = new Map<string, number>()

  /**
   * Record edited file paths for a session.
   * @param sessionId - session identifier.
   * @param paths - edited file paths.
   */
  recordEdits(sessionId: SessionId, paths: readonly string[]): void {
    let set = this.#editedBySession.get(sessionId)
    if (!set) {
      set = new Set()
      this.#editedBySession.set(sessionId, set)
    }
    for (const p of paths) {
      if (isCodeFile(p)) set.add(p)
    }
  }

  /**
   * Snapshot and clear the pending edited code files for a session.
   * @param sessionId - session identifier.
   * @returns unique edited code file paths since the last drain.
   */
  drainEdits(sessionId: SessionId): string[] {
    const set = this.#editedBySession.get(sessionId)
    if (!set || set.size === 0) return []
    const files = [...set]
    set.clear()
    return files
  }

  /**
   * Peek at currently tracked edited code files without clearing them.
   * @param sessionId - session identifier.
   * @returns unique edited code file paths.
   */
  peekEdits(sessionId: SessionId): string[] {
    const set = this.#editedBySession.get(sessionId)
    return set ? [...set] : []
  }

  /**
   * Return how many auto-verify retry injections have been used for `(sessionId, turn)`.
   * @param sessionId - session identifier.
   * @param turn - turn number.
   * @returns retry count used so far.
   */
  retriesUsed(sessionId: SessionId, turn: number): number {
    return this.#retriesByTurn.get(`${sessionId}:${turn}`) ?? 0
  }

  /**
   * Increment and return the retry count for `(sessionId, turn)`.
   * @param sessionId - session identifier.
   * @param turn - turn number.
   * @returns updated retry count.
   */
  incrementRetry(sessionId: SessionId, turn: number): number {
    const key = `${sessionId}:${turn}`
    const next = (this.#retriesByTurn.get(key) ?? 0) + 1
    this.#retriesByTurn.set(key, next)
    return next
  }

  /**
   * Evict all tracked state for a disposed session.
   * @param sessionId - session identifier.
   */
  clearSession(sessionId: SessionId): void {
    this.#editedBySession.delete(sessionId)
    const prefix = `${sessionId}:`
    for (const key of this.#retriesByTurn.keys()) {
      if (key.startsWith(prefix)) this.#retriesByTurn.delete(key)
    }
  }
}
