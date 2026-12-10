/** Host-side comparison of a bounded, complete dirty-worktree snapshot. */
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat, readlink, realpath } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, sep } from 'node:path'
import { promisify } from 'node:util'

const run = promisify(execFile)

/** Maximum complete dirty paths one capture retains; a larger set is refused, never truncated. */
export const MAX_REPOSITORY_EVIDENCE_PATHS = 50_000
/** Maximum serialized capture size; a larger capture is refused, never truncated. */
export const MAX_REPOSITORY_EVIDENCE_BYTES = 16 * 1024 * 1024

/** Complete host-captured state of one repository working tree. */
export interface RepositoryEvidence {
  /** Exact committed HEAD the capture belongs to. */
  readonly head: string
  /** Repository-relative visible dirty paths with a stable per-path fingerprint. */
  readonly entries: readonly {
    /** Path relative to the Git root, slash-separated. */
    readonly path: string
    /** Fingerprint over index entries, content, executable mode, or symlink target. */
    readonly fingerprint: string
  }[]
}

/** True when Git's relative path has one unambiguous representation in baseline evidence.
 *
 * A backslash, parent component, control of the Git metadata directory, absolute form, lossy
 * decode marker, or an oversized name cannot be compared reliably across worktree states.
 * @param path - Slash-separated path as Git reports it.
 * @returns Whether the path is representable.
 */
export function isRepresentableRepositoryPath(path: string): boolean {
  if (path.length === 0 || path.length > 4096 || isAbsolute(path) || path.includes('\ufffd')) return false
  if (path.split('/').some(part => part === '.' || part === '..' || part === '.git')) return false
  return !path.includes('\\')
}

/** Refuse a capture outside the complete-capture bounds instead of truncating it.
 * @param pathCount - Number of dirty paths in the capture.
 * @param byteLength - Serialized capture size in bytes.
 */
export function assertCaptureWithinBounds(pathCount: number, byteLength: number): void {
  if (pathCount > MAX_REPOSITORY_EVIDENCE_PATHS) {
    throw new Error('Repository baseline exceeds the complete-capture path limit.')
  }
  if (byteLength > MAX_REPOSITORY_EVIDENCE_BYTES) {
    throw new Error('Repository baseline exceeds the complete-capture byte limit.')
  }
}

async function git(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await run('git', ['-C', cwd, '-c', 'core.fsmonitor=false', '-c', 'submodule.recurse=false', ...args], {
    encoding: 'utf8', maxBuffer: 10 * 1024 * 1024, windowsHide: true,
    env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' },
  })
  return stdout
}

function nulList(value: string): string[] {
  return value.split('\0').filter(Boolean)
}

function safePath(path: string): void {
  /* v8 ignore next 3 -- the exported predicate's tests pin every rejection rule; a real checkout cannot yield a rejected path here. */
  if (!isRepresentableRepositoryPath(path)) {
    throw new Error('Repository contains a path that cannot be represented safely in baseline evidence.')
  }
}

async function head(cwd: string): Promise<string> {
  const revision = (await git(cwd, ['rev-parse', '--verify', 'HEAD'])).trim()
  /* v8 ignore next -- Git prints a validated object id or fails; a third revision format is not producible. */
  if (!/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/u.test(revision)) throw new Error('Repository HEAD is unavailable.')
  return revision
}

async function rejectRepositoryExecutableFilters(cwd: string): Promise<void> {
  // Host-side Git inspection is not a sandbox. Refuse repo-scoped executable filters
  // rather than letting diff invoke a clean/process filter from the target's config.
  for (const scope of ['--local', '--worktree']) {
    try {
      // `--get-regexp` exits 1 when nothing matches, which is the ordinary case below.
      await git(cwd, ['config', scope, '--name-only', '--get-regexp', '^filter\\..*\\.(clean|process|smudge)$'])
    } catch (error: unknown) {
      /* v8 ignore start -- a no-match exit is exercised by every capture; an unreadable configuration fails loud. */
      if (error instanceof Error && 'code' in error && error.code === 1) continue
      throw error
      /* v8 ignore stop */
    }
    throw new Error('Repository-scoped executable Git filters make host evidence unavailable.')
  }
}

async function dirtyPaths(cwd: string): Promise<string[]> {
  const flags = ['--name-only', '-z', '--no-renames', '--no-ext-diff', '--no-textconv']
  const staged = await git(cwd, ['diff', '--cached', ...flags, 'HEAD', '--'])
  const unstaged = await git(cwd, ['diff', ...flags, '--'])
  const untracked = await git(cwd, ['ls-files', '--others', '--exclude-standard', '-z'])
  const paths = [...new Set([...nulList(staged), ...nulList(unstaged), ...nulList(untracked)])].sort()
  assertCaptureWithinBounds(paths.length, 0)
  for (const path of paths) safePath(path)
  return paths
}

async function indexEntries(cwd: string, paths: Set<string>): Promise<Map<string, string[]>> {
  const values = new Map<string, string[]>()
  for (const entry of nulList(await git(cwd, ['ls-files', '--stage', '-z']))) {
    const tab = entry.indexOf('\t')
    /* v8 ignore next -- a malformed index is a corrupt repository, not a worktree state this comparison observes. */
    if (tab < 0) throw new Error('Git index entry is malformed.')
    const path = entry.slice(tab + 1)
    if (!paths.has(path)) continue
    const list = values.get(path) ?? []
    list.push(entry.slice(0, tab))
    values.set(path, list)
  }
  return values
}

/** True when the worktree entry is absent, including a parent component that is a file.
 * @param error - Failure from reading the entry.
 * @returns Whether the entry is absent rather than unreadable.
 */
export function isMissingWorktreeEntry(error: unknown): boolean {
  return error instanceof Error && 'code' in error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')
}

async function worktreeFingerprint(root: string, path: string): Promise<string> {
  const file = join(root, path)
  let info
  try {
    info = await lstat(file)
  } catch (error: unknown) {
    /* v8 ignore start -- absence is pinned by the exported predicate's tests; an unexpected filesystem failure fails loud. */
    if (isMissingWorktreeEntry(error)) return 'absent'
    throw error
    /* v8 ignore stop */
  }
  const parent = await realpath(dirname(file))
  const outside = relative(root, parent)
  /* v8 ignore next 3 -- Git does not list paths through a directory link, so a listing cannot resolve outside its root. */
  if (isAbsolute(outside) || outside === '..' || outside.startsWith(`..${sep}`)) {
    throw new Error('Repository path resolves outside the captured root.')
  }
  if (info.isSymbolicLink()) {
    return `link:${createHash('sha256').update(await readlink(file, { encoding: 'buffer' })).digest('hex')}`
  }
  /* v8 ignore next -- Git lists regular files, symlinks, and submodules; another filesystem type cannot be a dirty path here. */
  if (!info.isFile()) throw new Error('Repository baseline contains a non-regular entry; complete verification is unavailable.')
  const digest = createHash('sha256')
  for await (const chunk of createReadStream(file) as AsyncIterable<Buffer>) digest.update(chunk)
  const end = await lstat(file)
  const stable = end.isFile() && end.ino === info.ino && end.size === info.size
    && end.mtimeMs === info.mtimeMs && end.ctimeMs === info.ctimeMs && end.mode === info.mode
  /* v8 ignore next -- a concurrent writer during the read is a race this capture refuses rather than a state a test can schedule. */
  if (!stable) throw new Error('Repository file changed while fingerprinting; retry when the worktree is stable.')
  return `file:${info.mode & 0o111}:${digest.digest('hex')}`
}

/** Refuse a capture whose repository moved while it was being read.
 * @param first - HEAD and sorted dirty paths observed before fingerprinting.
 * @param last - HEAD and sorted dirty paths observed after fingerprinting.
 */
export function assertCaptureStable(
  first: { readonly head: string; readonly paths: readonly string[] },
  last: { readonly head: string; readonly paths: readonly string[] },
): void {
  if (first.head !== last.head || JSON.stringify(first.paths) !== JSON.stringify(last.paths)) {
    throw new Error('Repository changed during baseline capture; retry when the worktree is stable.')
  }
}

/** Capture every visible dirty path, including separate index and worktree fingerprints.
 * @param cwd - Registered local repository root.
 * @returns Complete snapshot; errors are never interpreted as a clean tree.
 */
export async function captureRepositoryEvidence(cwd: string): Promise<RepositoryEvidence> {
  const root = await realpath(cwd)
  const gitRoot = await realpath((await git(root, ['rev-parse', '--show-toplevel'])).trim())
  if (root !== gitRoot) throw new Error('Repository evidence requires the exact Git root.')
  await rejectRepositoryExecutableFilters(root)
  const revision = await head(root)
  const paths = await dirtyPaths(root)
  const index = await indexEntries(root, new Set(paths))
  const entries: RepositoryEvidence['entries'][number][] = []
  for (const path of paths) {
    const fingerprint = createHash('sha256').update(JSON.stringify([
      index.get(path) ?? [], await worktreeFingerprint(root, path),
    ])).digest('hex')
    entries.push({ path, fingerprint })
  }
  const evidence = { head: revision, entries }
  assertCaptureStable(
    { head: revision, paths },
    { head: await head(root), paths: await dirtyPaths(root) },
  )
  assertCaptureWithinBounds(entries.length, Buffer.byteLength(JSON.stringify(evidence)))
  return evidence
}

/** Compare the union of dirty paths, including paths restored to clean state.
 * @param before - Dispatch-time evidence.
 * @param after - Verification-time evidence.
 * @returns Exact changed path set under the same HEAD; HEAD movement is a separate violation.
 */
export function compareRepositoryEvidence(before: RepositoryEvidence, after: RepositoryEvidence): string[] {
  if (before.head !== after.head) throw new Error('Repository HEAD changed after dispatch; implementation authority did not permit commits or checkout changes.')
  const previous = new Map(before.entries.map(entry => [entry.path, entry.fingerprint]))
  const current = new Map(after.entries.map(entry => [entry.path, entry.fingerprint]))
  return [...new Set([...previous.keys(), ...current.keys()])].filter(path => previous.get(path) !== current.get(path)).sort()
}
