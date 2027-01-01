import { lstat, mkdir, readdir, readFile, unlink, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { DocProposal, ProposalKind, ProposalTrigger } from './types.ts'

const SAFE_ID_PATTERN = /^[a-z0-9][a-z0-9-]*$/
const SKILL_NAME_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const PROPOSAL_TRIGGERS = [
  'user-correction',
  'manual',
  'tool-recovery',
  'session-failure',
] as const satisfies readonly ProposalTrigger[]

function isProposalTrigger(value: string | undefined): value is ProposalTrigger {
  return PROPOSAL_TRIGGERS.some(trigger => trigger === value)
}

/**
 * Report whether a proposal target is one of the paths its kind may write.
 * @param kind - proposal kind that determines the allowed target shape.
 * @param target - workspace-relative target supplied by a proposal.
 * @returns `true` for a package `AGENTS.md` rule or a project skill `SKILL.md`.
 */
export function isAllowedProposalTarget(kind: ProposalKind, target: string): boolean {
  const normalized = target.replaceAll('\\', '/')
  const segments = normalized.split('/')
  if (normalized.startsWith('/') || /^[A-Za-z]:/.test(normalized)) return false
  if (segments.some(segment => segment.length === 0 || segment === '.' || segment === '..')) return false
  if (kind === 'doc-rule') return segments.at(-1) === 'AGENTS.md'
  return segments.length === 4
    && segments[0] === '.agents'
    && segments[1] === 'skills'
    && segments[2] !== undefined
    && SKILL_NAME_PATTERN.test(segments[2])
    && segments[3] === 'SKILL.md'
}

/**
 * Resolve a workspace-relative path and reject any path that escapes `workspaceRoot`.
 * @param workspaceRoot - absolute workspace directory.
 * @param relPath - relative path inside the workspace.
 * @returns normalized absolute path inside `workspaceRoot`.
 */
export function resolveWithinWorkspace(workspaceRoot: string, relPath: string): string {
  if (relPath.trim().length === 0 || isAbsolute(relPath)) {
    throw new Error(`Expected a non-empty workspace-relative path, got "${relPath}"`)
  }
  const root = resolve(workspaceRoot)
  const resolved = resolve(root, relPath)
  const rel = relative(root, resolved)
  if (rel === '' || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new Error(`Path "${relPath}" escapes workspace root`)
  }
  return resolved
}

/**
 * Sanitize an arbitrary string into a kebab-case proposal slug.
 * @param raw - raw slug candidate.
 * @returns non-empty kebab-case slug.
 */
export function sanitizeSlug(raw: string): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
  return cleaned.length > 0 ? cleaned : 'proposal'
}

/**
 * Build a dated, filename-safe proposal id.
 * @param slug - kebab-case slug.
 * @param now - timestamp used for the date prefix.
 * @returns proposal id suitable for `<id>.md`.
 */
export function buildProposalId(slug: string, now: Date = new Date()): string {
  const yyyy = now.getUTCFullYear()
  const mm = String(now.getUTCMonth() + 1).padStart(2, '0')
  const dd = String(now.getUTCDate()).padStart(2, '0')
  return `${yyyy}-${mm}-${dd}-${sanitizeSlug(slug)}`
}

/**
 * Serialize a {@link DocProposal} into Markdown with YAML frontmatter.
 * @param proposal - structured proposal to serialize.
 * @returns Markdown document ending with a single newline.
 */
export function serializeProposal(proposal: DocProposal): string {
  const lines = [
    '---',
    `id: ${proposal.id}`,
    `kind: ${proposal.kind}`,
    `target: ${proposal.target}`,
    `session_id: ${proposal.sessionId}`,
    `trigger: ${proposal.trigger}`,
    `status: ${proposal.status}`,
    '---',
    '',
    '## Why',
    '',
    proposal.rationale.trim(),
    '',
    '## Proposed Change',
    '',
    proposal.content.trim(),
    '',
  ]
  return lines.join('\n')
}

/**
 * Parse a staged proposal Markdown file back into a {@link DocProposal}.
 * @param raw - raw file contents.
 * @returns parsed proposal, or `undefined` when the file is malformed.
 */
export function parseProposal(raw: string): DocProposal | undefined {
  const match = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(raw.replace(/\r\n/g, '\n'))
  if (!match) return undefined

  const frontmatter = new Map<string, string>()
  const [, rawFrontmatter = '', body = ''] = match
  for (const line of rawFrontmatter.split('\n')) {
    const colon = line.indexOf(':')
    if (colon <= 0) continue
    const key = line.slice(0, colon).trim()
    const value = line.slice(colon + 1).trim()
    frontmatter.set(key, value)
  }

  const id = frontmatter.get('id')
  const kind = frontmatter.get('kind')
  const target = frontmatter.get('target')
  const sessionId = frontmatter.get('session_id')
  const trigger = frontmatter.get('trigger')
  const status = frontmatter.get('status')

  if (!id || !SAFE_ID_PATTERN.test(id)) return undefined
  if (kind !== 'doc-rule' && kind !== 'skill') return undefined
  if (!target || target.length === 0) return undefined
  if (!isAllowedProposalTarget(kind, target)) return undefined
  if (!sessionId || sessionId.length === 0) return undefined
  if (!isProposalTrigger(trigger)) return undefined
  if (status !== 'pending') return undefined

  const whyMatch = /## Why\n+([\s\S]*?)\n+## Proposed Change\n+([\s\S]*)$/.exec(body.trim())
  if (!whyMatch) return undefined

  const rawRationale = whyMatch[1]
  const rawContent = whyMatch[2]
  if (rawRationale === undefined || rawContent === undefined) return undefined
  const rationale = rawRationale.trim()
  const content = rawContent.trim()
  if (rationale.length === 0 || content.length === 0) return undefined

  return {
    id,
    kind,
    target,
    sessionId: sessionId as SessionId,
    trigger,
    status: 'pending',
    rationale,
    content,
  }
}

/**
 * Write a proposal into `<workspaceRoot>/<inboxDir>/<id>.md`, deduplicating the id if needed.
 * @param workspaceRoot - absolute workspace directory.
 * @param inboxDir - workspace-relative inbox directory (e.g. `.agents/inbox`).
 * @param proposal - proposal to persist.
 * @returns the persisted proposal (with any collision-disambiguated id) and absolute file path.
 */
export async function writeProposal(
  workspaceRoot: string,
  inboxDir: string,
  proposal: DocProposal,
): Promise<{ proposal: DocProposal; filePath: string }> {
  if (!SAFE_ID_PATTERN.test(proposal.id)) {
    throw new Error(`Invalid proposal id "${proposal.id}"`)
  }
  if (!isAllowedProposalTarget(proposal.kind, proposal.target)) {
    throw new Error(`Proposal target "${proposal.target}" is not allowed for ${proposal.kind}`)
  }
  const dirPath = resolveWithinWorkspace(workspaceRoot, inboxDir)
  await mkdir(dirPath, { recursive: true })

  let finalId = proposal.id
  let suffix = 2
  const existing = new Set(await readdir(dirPath))
  while (existing.has(`${finalId}.md`)) {
    finalId = `${proposal.id}-${suffix}`
    suffix += 1
  }

  const finalProposal: DocProposal = { ...proposal, id: finalId }
  const filePath = resolve(dirPath, `${finalId}.md`)
  await writeFile(filePath, serializeProposal(finalProposal), 'utf8')
  return { proposal: finalProposal, filePath }
}

/**
 * Reject an existing symbolic link on the path from the workspace root to a target.
 * Missing path components are allowed because the caller creates them next.
 * @param workspaceRoot - absolute workspace directory.
 * @param targetPath - absolute path already confined to the workspace.
 */
async function assertNoSymbolicLink(workspaceRoot: string, targetPath: string): Promise<void> {
  const root = resolve(workspaceRoot)
  const rel = relative(root, targetPath)
  let current = root
  for (const segment of rel.split(sep)) {
    if (segment.length === 0) continue
    current = resolve(current, segment)
    try {
      if ((await lstat(current)).isSymbolicLink()) {
        throw new Error(`Proposal target "${rel}" traverses a symbolic link`)
      }
    } catch (error: unknown) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
      throw error
    }
  }
}

/**
 * List all valid pending proposals in `<workspaceRoot>/<inboxDir>`, sorted by id.
 * @param workspaceRoot - absolute workspace directory.
 * @param inboxDir - workspace-relative inbox directory.
 * @returns parsed proposals in deterministic order.
 */
export async function listProposals(workspaceRoot: string, inboxDir: string): Promise<DocProposal[]> {
  const dirPath = resolveWithinWorkspace(workspaceRoot, inboxDir)
  let entries: string[]
  try {
    entries = await readdir(dirPath)
  } catch (err) {
    // Missing inbox directory means there are simply no staged proposals yet.
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw err
  }

  const proposals: DocProposal[] = []
  for (const name of entries.filter(entry => entry.endsWith('.md')).sort()) {
    const raw = await readFile(resolve(dirPath, name), 'utf8')
    const parsed = parseProposal(raw)
    if (parsed) proposals.push(parsed)
  }
  return proposals.sort((left, right) => left.id < right.id ? -1 : left.id > right.id ? 1 : 0)
}

/**
 * Load a single staged proposal by id.
 * @param workspaceRoot - absolute workspace directory.
 * @param inboxDir - workspace-relative inbox directory.
 * @param id - proposal id.
 * @returns parsed proposal, or `undefined` if missing or invalid.
 */
export async function getProposal(
  workspaceRoot: string,
  inboxDir: string,
  id: string,
): Promise<DocProposal | undefined> {
  if (!SAFE_ID_PATTERN.test(id)) return undefined
  const filePath = resolve(resolveWithinWorkspace(workspaceRoot, inboxDir), `${id}.md`)
  try {
    const raw = await readFile(filePath, 'utf8')
    return parseProposal(raw)
  } catch (err) {
    // Missing proposal file is a normal lookup miss.
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw err
  }
}

/**
 * Apply a staged proposal to its target file and remove it from the inbox.
 * - `doc-rule` appends the proposed content to the target Markdown file.
 * - `skill` writes the proposed `SKILL.md` to the target path.
 * @param workspaceRoot - absolute workspace directory.
 * @param inboxDir - workspace-relative inbox directory.
 * @param id - proposal id to apply.
 * @returns the applied proposal and resolved target path, or `undefined` if not found.
 */
export async function applyProposal(
  workspaceRoot: string,
  inboxDir: string,
  id: string,
): Promise<{ proposal: DocProposal; targetPath: string } | undefined> {
  const proposal = await getProposal(workspaceRoot, inboxDir, id)
  if (!proposal) return undefined
  if (!isAllowedProposalTarget(proposal.kind, proposal.target)) {
    throw new Error(`Proposal target "${proposal.target}" is not allowed for ${proposal.kind}`)
  }

  const targetPath = resolveWithinWorkspace(workspaceRoot, proposal.target)
  await assertNoSymbolicLink(workspaceRoot, targetPath)
  await mkdir(dirname(targetPath), { recursive: true })
  await assertNoSymbolicLink(workspaceRoot, targetPath)

  if (proposal.kind === 'skill') {
    await writeFile(targetPath, `${proposal.content.trim()}\n`, 'utf8')
  } else {
    let existing = ''
    try {
      existing = await readFile(targetPath, 'utf8')
    } catch (err) {
      // Creating a new documentation file when target does not exist yet.
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
    }
    const separator = existing.length === 0 ? '' : existing.endsWith('\n\n') ? '' : existing.endsWith('\n') ? '\n' : '\n\n'
    await writeFile(targetPath, `${existing}${separator}${proposal.content.trim()}\n`, 'utf8')
  }

  const inboxFile = resolve(resolveWithinWorkspace(workspaceRoot, inboxDir), `${id}.md`)
  await unlink(inboxFile)
  return { proposal, targetPath }
}

/**
 * Dismiss (delete) a staged proposal from the inbox without applying it.
 * @param workspaceRoot - absolute workspace directory.
 * @param inboxDir - workspace-relative inbox directory.
 * @param id - proposal id to delete.
 * @returns `true` if a file was deleted, `false` if not found.
 */
export async function dismissProposal(
  workspaceRoot: string,
  inboxDir: string,
  id: string,
): Promise<boolean> {
  if (!SAFE_ID_PATTERN.test(id)) return false
  const inboxFile = resolve(resolveWithinWorkspace(workspaceRoot, inboxDir), `${id}.md`)
  try {
    await unlink(inboxFile)
    return true
  } catch (err) {
    // Missing proposal file means nothing to dismiss.
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw err
  }
}
