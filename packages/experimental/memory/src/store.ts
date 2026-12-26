import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, relative, resolve } from 'node:path'
import type { MemoryEntry, MemoryRecallMatch } from './types.ts'

const SAFE_ID_PATTERN = /^[a-z0-9][a-z0-9-]*$/

const TRIVIAL_PROMPT_RE = new RegExp(
  '^(?:yes|no|ok|okay|sure|thanks|thank you|y|n|yep|nope|yeah|nah|'
  + 'hi|hey|hello|yo|sup|go|'
  + 'continue|go ahead|do it|proceed|got it|cool|nice|great|done|next|lgtm|k)'
  + '[\\s!?.:;,"\'\u2018\u2019\u201c\u201d\u2014\u2013\u2026()\\[\\]{}<>*&^%$#@+=`~\\u00a0]*$',
  'i',
)

const STOP_WORDS = new Set([
  'a', 'about', 'above', 'after', 'again', 'against', 'all', 'also', 'am', 'an',
  'and', 'any', 'are', 'as', 'at', 'be', 'because', 'been', 'before', 'being',
  'below', 'between', 'both', 'but', 'by', 'can', 'could', 'did', 'do', 'does',
  'doing', 'done', 'down', 'during', 'each', 'either', 'every', 'for', 'from',
  'had', 'has', 'have', 'having', 'he', 'her', 'here', 'hers', 'him', 'his',
  'how', 'if', 'in', 'into', 'is', 'it', 'its', 'just', 'may', 'me', 'might',
  'more', 'most', 'much', 'must', 'my', 'neither', 'no', 'nor', 'not', 'of',
  'off', 'on', 'once', 'only', 'or', 'other', 'others', 'our', 'ours', 'out',
  'over', 'own', 'per', 'please', 'same', 'she', 'should', 'so', 'some', 'such',
  'than', 'that', 'the', 'their', 'theirs', 'them', 'then', 'there', 'these',
  'they', 'this', 'those', 'through', 'to', 'too', 'under', 'until', 'up',
  'upon', 'us', 'very', 'via', 'was', 'we', 'were', 'what', 'when', 'where',
  'whether', 'which', 'while', 'who', 'whom', 'whose', 'why', 'will', 'with',
  'within', 'without', 'would', 'you', 'your', 'yours',
])

/**
 * Return `true` for empty input, slash commands, and bare greetings/acknowledgements.
 * Skipping prefetch on trivial prompts saves latency and avoids injecting stale context.
 * @param text - candidate user prompt text.
 * @returns `true` when prefetch should be skipped.
 */
export function isTrivialPrompt(text: string | undefined): boolean {
  const stripped = (text ?? '').trim()
  if (stripped.length === 0 || stripped.startsWith('/')) return true
  return TRIVIAL_PROMPT_RE.test(stripped)
}

/**
 * Resolve a workspace-relative path and reject any path that escapes `workspaceRoot`.
 * @param workspaceRoot - absolute workspace directory.
 * @param relPath - workspace-relative path.
 * @returns normalized absolute path inside `workspaceRoot`.
 */
export function resolveWithinWorkspace(workspaceRoot: string, relPath: string): string {
  if (relPath.trim().length === 0 || isAbsolute(relPath)) {
    throw new Error(`Expected a non-empty workspace-relative path, got "${relPath}"`)
  }
  const root = resolve(workspaceRoot)
  const resolved = resolve(root, relPath)
  const rel = relative(root, resolved)
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) {
    throw new Error(`Path "${relPath}" escapes workspace root`)
  }
  return resolved
}

/**
 * Sanitize an arbitrary string into a kebab-case memory id.
 * @param raw - raw id candidate.
 * @returns non-empty kebab-case id.
 */
export function sanitizeMemoryId(raw: string): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
  return cleaned.length > 0 ? cleaned : 'memory-item'
}

/**
 * Serialize a list of {@link MemoryEntry} records into a human-readable Markdown document.
 * @param entries - entries to serialize.
 * @returns Markdown document ending with a single newline.
 */
export function serializeMemoryFile(entries: readonly MemoryEntry[]): string {
  const blocks: string[] = ['# Workspace Memory', '']
  for (const entry of entries) {
    blocks.push(`## ${entry.id}`)
    blocks.push(`- updated_at: ${entry.updatedAt}`)
    if (entry.tags.length > 0) {
      blocks.push(`- tags: ${entry.tags.join(', ')}`)
    }
    if (entry.sessionId) {
      blocks.push(`- session_id: ${entry.sessionId}`)
    }
    blocks.push('')
    blocks.push(entry.content.trim())
    blocks.push('')
  }
  return `${blocks.join('\n').trimEnd()}\n`
}

/**
 * Parse a `.agents/memory.md` file into {@link MemoryEntry} records.
 * @param raw - raw Markdown content.
 * @returns parsed entries in file order.
 */
export function parseMemoryFile(raw: string): MemoryEntry[] {
  const normalized = raw.replace(/\r\n/g, '\n')
  const sections = normalized.split(/^## /m).slice(1)
  const entries: MemoryEntry[] = []

  for (const section of sections) {
    const lines = section.split('\n')
    const id = lines[0]?.trim() ?? ''
    if (!SAFE_ID_PATTERN.test(id)) continue

    let updatedAt = ''
    let tags: string[] = []
    let sessionId: string | undefined
    let bodyStart = 1

    for (let i = 1; i < lines.length; i += 1) {
      const line = lines[i]?.trim() ?? ''
      if (line.length === 0) {
        bodyStart = i + 1
        break
      }
      if (line.startsWith('- updated_at:')) {
        updatedAt = line.slice('- updated_at:'.length).trim()
        bodyStart = i + 1
      } else if (line.startsWith('- tags:')) {
        tags = line
          .slice('- tags:'.length)
          .split(',')
          .map(t => t.trim().toLowerCase())
          .filter(Boolean)
        bodyStart = i + 1
      } else if (line.startsWith('- session_id:')) {
        sessionId = line.slice('- session_id:'.length).trim() || undefined
        bodyStart = i + 1
      } else {
        bodyStart = i
        break
      }
    }

    const content = lines.slice(bodyStart).join('\n').trim()
    if (content.length === 0) continue

    entries.push({
      id,
      tags,
      updatedAt: updatedAt || new Date(0).toISOString(),
      ...(sessionId ? { sessionId } : {}),
      content,
    })
  }

  return entries
}

/**
 * Load all entries from `<workspaceRoot>/<memoryFile>`. Missing files return `[]`.
 * @param workspaceRoot - absolute workspace directory.
 * @param memoryFile - workspace-relative memory file path.
 * @returns parsed memory entries.
 */
export async function listEntries(workspaceRoot: string, memoryFile: string): Promise<MemoryEntry[]> {
  const filePath = resolveWithinWorkspace(workspaceRoot, memoryFile)
  try {
    const raw = await readFile(filePath, 'utf8')
    return parseMemoryFile(raw)
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
}

/**
 * Insert or update a memory entry by id, respecting `maxEntries` (evicting oldest entries if exceeded).
 * @param workspaceRoot - absolute workspace directory.
 * @param memoryFile - workspace-relative memory file path.
 * @param entry - entry to upsert.
 * @param maxEntries - maximum entries to retain.
 * @returns the persisted entry.
 */
export async function upsertEntry(
  workspaceRoot: string,
  memoryFile: string,
  entry: Omit<MemoryEntry, 'id' | 'updatedAt'> & { id: string; updatedAt?: string },
  maxEntries: number,
): Promise<MemoryEntry> {
  const filePath = resolveWithinWorkspace(workspaceRoot, memoryFile)
  const existing = await listEntries(workspaceRoot, memoryFile)
  const normalized: MemoryEntry = {
    id: sanitizeMemoryId(entry.id),
    tags: [...new Set(entry.tags.map(t => t.trim().toLowerCase()).filter(Boolean))],
    updatedAt: entry.updatedAt ?? new Date().toISOString(),
    ...(entry.sessionId ? { sessionId: entry.sessionId } : {}),
    content: entry.content.trim(),
  }

  const filtered = existing.filter(item => item.id !== normalized.id)
  filtered.push(normalized)
  const trimmed = filtered.length > maxEntries ? filtered.slice(filtered.length - maxEntries) : filtered

  await mkdir(dirname(filePath), { recursive: true })
  await writeFile(filePath, serializeMemoryFile(trimmed), 'utf8')
  return normalized
}

/**
 * Delete a memory entry by id.
 * @param workspaceRoot - absolute workspace directory.
 * @param memoryFile - workspace-relative memory file path.
 * @param id - entry id to delete.
 * @returns `true` if an entry was removed, `false` if not found.
 */
export async function forgetEntry(
  workspaceRoot: string,
  memoryFile: string,
  id: string,
): Promise<boolean> {
  const filePath = resolveWithinWorkspace(workspaceRoot, memoryFile)
  const existing = await listEntries(workspaceRoot, memoryFile)
  const next = existing.filter(item => item.id !== id)
  if (next.length === existing.length) return false

  await mkdir(dirname(filePath), { recursive: true })
  await writeFile(filePath, serializeMemoryFile(next), 'utf8')
  return true
}

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9_./:-]+/)
    .filter(tok => tok.length >= 2 && !STOP_WORDS.has(tok))
}

/**
 * Perform deterministic lexical + tag scoring over `entries` for `query`.
 * Exact id/tag matches score highest, followed by content token matches.
 * @param entries - candidate memory entries.
 * @param query - user prompt or search query.
 * @param maxItems - maximum matches to return.
 * @returns matched entries sorted by descending score, then recency.
 */
export function searchEntries(
  entries: readonly MemoryEntry[],
  query: string,
  maxItems: number,
): MemoryRecallMatch[] {
  const tokens = [...new Set(tokenize(query))]
  if (tokens.length === 0) return []

  const matches: MemoryRecallMatch[] = []
  for (const entry of entries) {
    const idLower = entry.id.toLowerCase()
    const contentLower = entry.content.toLowerCase()
    const tagSet = new Set(entry.tags.map(t => t.toLowerCase()))

    let score = 0
    for (const tok of tokens) {
      if (tagSet.has(tok)) score += 3
      if (idLower.includes(tok)) score += 2
      if (contentLower.includes(tok)) score += 1
    }
    if (score > 0) {
      matches.push({ entry, score })
    }
  }

  matches.sort((a, b) => b.score - a.score || b.entry.updatedAt.localeCompare(a.entry.updatedAt))
  return matches.slice(0, maxItems)
}

/**
 * Format prefetched memory matches into a compact, bounded context block with a
 * deterministic `RecallStatus` header.
 * @param matches - ranked recall matches.
 * @param maxChars - maximum characters for the formatted block.
 * @returns formatted text, or `undefined` when `matches` is empty.
 */
export function formatPrefetchBlock(
  matches: readonly MemoryRecallMatch[],
  maxChars: number,
): string | undefined {
  if (matches.length === 0) return undefined
  const header = `[Memory recall: ${matches.length} ${matches.length === 1 ? 'entry' : 'entries'}]`
  const lines = [header]
  let total = header.length

  for (const { entry } of matches) {
    const tagSuffix = entry.tags.length > 0 ? ` (${entry.tags.join(', ')})` : ''
    const line = `- **${entry.id}**${tagSuffix}: ${entry.content}`
    if (total + line.length + 1 > maxChars && lines.length > 1) break
    lines.push(line)
    total += line.length + 1
  }

  return lines.join('\n')
}
