/**
 * Export native DeepSeek Harness `session.vN.jsonl` logs into redacted,
 * SkillOpt-compatible JSONL transcripts for offline Program D evaluation.
 *
 * Retains session header (`id`, `cwd`), human-authored `user/message` text,
 * `assistant/message` text, and `tool/call` names while excluding raw tool
 * arguments, tool outputs, and secret-shaped strings.
 *
 * Usage:
 *   node --experimental-strip-types scripts/export-dsh-sessions-for-skillopt.ts <inputDirOrFile> <outputDir>
 */

import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'

const SECRET_PATTERNS: readonly RegExp[] = [
  /\b(sk-[A-Za-z0-9_-]{16,})\b/g,
  /\b(gh[pousr]_[A-Za-z0-9]{20,})\b/g,
  /\b(Bearer\s+[A-Za-z0-9._-]{16,})\b/gi,
  /\b([A-Za-z0-9_]*API_KEY\s*=\s*['"]?[^\s'"]{8,}['"]?)/gi,
]

/** Redact common secret-shaped tokens as defense in depth before exporting transcripts. */
export function redactSecrets(text: string): string {
  let out = text
  for (const pattern of SECRET_PATTERNS) {
    out = out.replace(pattern, '[REDACTED]')
  }
  return out
}

function extractTextBlocks(content: unknown): string {
  if (typeof content === 'string') return content.trim()
  if (!Array.isArray(content)) return ''
  const parts: string[] = []
  for (const block of content) {
    if (
      typeof block === 'object'
      && block !== null
      && (block as { type?: unknown }).type === 'text'
      && typeof (block as { text?: unknown }).text === 'string'
    ) {
      const trimmed = (block as { text: string }).text.trim()
      if (trimmed.length > 0) parts.push(trimmed)
    }
  }
  return parts.join('\n')
}

export interface ExportedSessionSummary {
  sessionId: string
  cwd?: string
  messageCount: number
  toolNames: string[]
  outputPath: string
}

/**
 * Convert a single DSH `session.vN.jsonl` text payload into SkillOpt-compatible JSONL lines.
 * @param rawJsonl - raw contents of a DSH session JSONL file.
 * @param fallbackId - fallback session id if the header omits one.
 * @returns converted JSONL lines and summary metadata.
 */
export function convertDshJsonlToSkillOpt(
  rawJsonl: string,
  fallbackId: string,
): { lines: string[]; sessionId: string; cwd?: string; messageCount: number; toolNames: string[] } {
  let sessionId = fallbackId
  let cwd: string | undefined
  const toolNameSet = new Set<string>()
  const records: Record<string, unknown>[] = []

  for (const rawLine of rawJsonl.split(/\r?\n/)) {
    const trimmed = rawLine.trim()
    if (trimmed.length === 0) continue
    let parsed: Record<string, unknown>
    try {
      const val: unknown = JSON.parse(trimmed)
      if (typeof val !== 'object' || val === null || Array.isArray(val)) continue
      parsed = val as Record<string, unknown>
    } catch {
      continue
    }

    // Header line (v1+ session files start with a header object carrying id/cwd)
    if (parsed.type === undefined && typeof parsed.id === 'string') {
      sessionId = parsed.id
      if (typeof parsed.cwd === 'string') cwd = parsed.cwd
      continue
    }

    const type = parsed.type
    const data = (typeof parsed.data === 'object' && parsed.data !== null ? parsed.data : parsed.payload) as
      | Record<string, unknown>
      | undefined

    if (type === 'user/message' && data) {
      const source = data.source as { kind?: unknown } | undefined
      if (source && source.kind !== 'user') continue
      const text = redactSecrets(extractTextBlocks(data.content))
      if (text.length > 0) {
        records.push({
          type: 'message',
          role: 'user',
          content: text,
          ...(typeof parsed.timestamp === 'string' ? { timestamp: parsed.timestamp } : {}),
        })
      }
    } else if (type === 'assistant/message' && data) {
      const msgObj = (data.message as { content?: unknown } | undefined) ?? data
      const text = redactSecrets(extractTextBlocks(msgObj.content))
      if (text.length > 0) {
        records.push({
          type: 'message',
          role: 'assistant',
          content: text,
          ...(typeof parsed.timestamp === 'string' ? { timestamp: parsed.timestamp } : {}),
        })
      }
    } else if (type === 'tool/call' && data) {
      const name = typeof data.name === 'string' ? data.name.trim() : ''
      if (name.length > 0) toolNameSet.add(name)
    }
  }

  const toolNames = [...toolNameSet].sort()
  const headerRecord: Record<string, unknown> = {
    type: 'session',
    source: 'dsh',
    sessionId,
    ...(cwd ? { cwd } : {}),
    toolNames,
  }

  const lines = [JSON.stringify(headerRecord), ...records.map(r => JSON.stringify(r))]
  return { lines, sessionId, cwd, messageCount: records.length, toolNames }
}

async function collectSessionFiles(targetPath: string): Promise<string[]> {
  const info = await stat(targetPath)
  if (info.isFile()) return targetPath.endsWith('.jsonl') ? [targetPath] : []

  const results: string[] = []
  const entries = await readdir(targetPath, { withFileTypes: true })
  for (const entry of entries) {
    const full = join(targetPath, entry.name)
    if (entry.isDirectory()) {
      results.push(...(await collectSessionFiles(full)))
    } else if (entry.isFile() && /^session(?:\.v\d+)?\.jsonl$/.test(entry.name)) {
      results.push(full)
    }
  }
  return results.sort()
}

/**
 * Export all matching DSH session JSONL files under `inputPath` into `outputDir`.
 * @param inputPath - file or directory containing DSH `session.vN.jsonl` files.
 * @param outputDir - destination directory for SkillOpt-compatible JSONL transcripts.
 * @returns summaries for every exported session with at least one message.
 */
export async function exportDshSessionsForSkillOpt(
  inputPath: string,
  outputDir: string,
): Promise<ExportedSessionSummary[]> {
  const files = await collectSessionFiles(resolve(inputPath))
  await mkdir(resolve(outputDir), { recursive: true })

  const summaries: ExportedSessionSummary[] = []
  for (const file of files) {
    const raw = await readFile(file, 'utf8')
    const fallbackId = basename(file, '.jsonl')
    const converted = convertDshJsonlToSkillOpt(raw, fallbackId)
    if (converted.messageCount === 0) continue

    const safeName = converted.sessionId.replace(/[^a-zA-Z0-9._-]+/g, '_')
    const outputPath = join(resolve(outputDir), `${safeName}.jsonl`)
    await writeFile(outputPath, `${converted.lines.join('\n')}\n`, 'utf8')
    summaries.push({
      sessionId: converted.sessionId,
      cwd: converted.cwd,
      messageCount: converted.messageCount,
      toolNames: converted.toolNames,
      outputPath,
    })
  }
  return summaries
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [inputArg, outputArg = '.agents/skillopt-transcripts'] = process.argv.slice(2)
  if (!inputArg) {
    console.error('Usage: node --experimental-strip-types scripts/export-dsh-sessions-for-skillopt.ts <inputDirOrFile> [outputDir]')
    process.exit(1)
  }
  const exported = await exportDshSessionsForSkillOpt(inputArg, outputArg)
  console.log(`Exported ${exported.length} DSH session(s) to ${resolve(outputArg)}`)
}
