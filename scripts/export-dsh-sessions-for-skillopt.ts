/**
 * Export native DeepSeek Harness `session.vN.jsonl` and
 * `session.vN.jsonl.zstd` logs into redacted, SkillOpt-compatible JSONL
 * transcripts for offline Program D evaluation.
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
import { pathToFileURL } from 'node:url'
import { zstdDecompressSync } from 'node:zlib'
import { CredentialScanner } from '../packages/util/text-secrets/src/index.ts'

const SESSION_LOG_NAME = /^session(?:\.v\d+)?\.jsonl(?:\.zstd)?$/
const ZSTD_MAGIC = 0xFD2FB528

const BEARER_PATTERN = /\bBearer\s+[\w.+=\/-]{16,}\b/gi
const NAMED_SECRET_PATTERN = new RegExp(
  String.raw`\b(?:[a-z0-9_]+[_-])?(?:password|passwd|pwd|passphrase|secret(?:[_-]access[_-]key)?|client[_-]?secret|api[_-]?key|access[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token|private[_-]?key)\b\s*[:=]\s*(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s&,;]+)`,
  'gi',
)

/** Redact common secret-shaped tokens as defense in depth before exporting transcripts. */
export function redactSecrets(text: string): string {
  const scanner = new CredentialScanner()
  let out = ''
  let cursor = 0
  while (scanner.find(text, cursor)) {
    out += `${text.slice(cursor, scanner.start)}[REDACTED]`
    cursor = scanner.end
  }
  out += text.slice(cursor)
  return out.replace(BEARER_PATTERN, '[REDACTED]').replace(NAMED_SECRET_PATTERN, '[REDACTED]')
}

function recordOf(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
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
  errorCount: number
  toolNames: string[]
  outputPath: string
}

const MAX_EXPORTED_ERROR_CHARS = 1_000

/**
 * Convert a single DSH `session.vN.jsonl` text payload into SkillOpt-compatible JSONL lines.
 * Retains human/assistant messages, tool names, and bounded redacted tool/turn failure diagnostics.
 * @param rawJsonl - raw contents of a DSH session JSONL file.
 * @param fallbackId - fallback session id if the header omits one.
 * @returns converted JSONL lines and summary metadata.
 */
export function convertDshJsonlToSkillOpt(
  rawJsonl: string,
  fallbackId: string,
): { lines: string[]; sessionId: string; cwd?: string; messageCount: number; errorCount: number; toolNames: string[] } {
  let sessionId = fallbackId
  let cwd: string | undefined
  const toolNameSet = new Set<string>()
  const toolNamesByCallId = new Map<string, string>()
  const records: Record<string, unknown>[] = []
  let errorCount = 0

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
    if ((parsed.type === undefined || parsed.type === 'session') && typeof parsed.id === 'string') {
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
      if (name.length > 0) {
        toolNameSet.add(name)
        if (typeof data.callId === 'string') toolNamesByCallId.set(data.callId, name)
      }
    } else if (type === 'tool/result' && data) {
      const message = recordOf(data.message)
      const result = message ?? data
      if (result.isError !== true && data.error === undefined) continue
      const callIdValue = result.toolCallId ?? data.callId
      const callId = typeof callIdValue === 'string' ? callIdValue : ''
      const toolName = toolNamesByCallId.get(callId) ?? 'unknown'
      const error = recordOf(data.error)
      const fallback = typeof error?.reason === 'string'
        ? error.reason
        : typeof error?.code === 'string' ? error.code : ''
      const text = redactSecrets(extractTextBlocks(result.content) || fallback).slice(0, MAX_EXPORTED_ERROR_CHARS)
      errorCount += 1
      records.push({
        type: 'tool_error',
        toolName,
        content: text.length > 0 ? text : '(no error detail)',
        ...(typeof parsed.timestamp === 'string' ? { timestamp: parsed.timestamp } : {}),
      })
    } else if (type === 'turn/end' && data) {
      const reason = recordOf(data.reason)
      const reasonKind = typeof data.reason === 'string'
        ? data.reason
        : typeof reason?.kind === 'string' ? reason.kind : ''
      if (reasonKind !== 'error' && reasonKind !== 'aborted') continue
      let detail = ''
      if (reasonKind === 'error') {
        const failure = recordOf(reason?.error)
        detail = typeof failure?.message === 'string'
          ? failure.message
          : typeof reason?.error === 'string' ? reason.error : typeof data.error === 'string' ? data.error : ''
        if (detail.trim().length === 0 && typeof failure?.code === 'string') detail = failure.code
      } else {
        const cause = recordOf(reason?.reason)
        detail = typeof cause?.reason === 'string'
          ? cause.reason
          : typeof cause?.kind === 'string' ? cause.kind : typeof reason?.reason === 'string' ? reason.reason : ''
      }
      errorCount += 1
      records.push({
        type: 'turn_error',
        reason: reasonKind,
        content: redactSecrets(detail.trim() || '(no error detail)').slice(0, MAX_EXPORTED_ERROR_CHARS),
        ...(typeof parsed.timestamp === 'string' ? { timestamp: parsed.timestamp } : {}),
      })
    }
  }

  const toolNames = [...toolNameSet].sort()
  const headerRecord: Record<string, unknown> = {
    type: 'session',
    source: 'dsh',
    sessionId,
    ...(cwd ? { cwd } : {}),
    toolNames,
    errorCount,
  }

  const lines = [JSON.stringify(headerRecord), ...records.map(r => JSON.stringify(r))]
  return { lines, sessionId, ...(cwd !== undefined ? { cwd } : {}), messageCount: records.length, errorCount, toolNames }
}

async function collectSessionFiles(targetPath: string): Promise<string[]> {
  const info = await stat(targetPath)
  if (info.isFile()) {
    return targetPath.endsWith('.jsonl') || targetPath.endsWith('.jsonl.zstd') ? [targetPath] : []
  }

  const results: string[] = []
  const entries = await readdir(targetPath, { withFileTypes: true })
  for (const entry of entries) {
    const full = join(targetPath, entry.name)
    if (entry.isDirectory()) {
      results.push(...(await collectSessionFiles(full)))
    } else if (entry.isFile() && SESSION_LOG_NAME.test(entry.name)) {
      results.push(full)
    }
  }
  return results.sort()
}

function readZstdFrames(buffer: Buffer): Buffer[] {
  const frames: Buffer[] = []
  let offset = 0
  while (offset < buffer.length) {
    const start = offset
    if (buffer.length - offset < 4 || buffer.readUInt32LE(offset) !== ZSTD_MAGIC) {
      throw new Error(`invalid Zstandard frame at byte ${start}`)
    }
    offset += 4
    if (offset === buffer.length) throw new Error(`incomplete Zstandard frame at byte ${start}`)

    const descriptor = buffer.readUInt8(offset)
    offset += 1
    if ((descriptor & 0x18) !== 0) throw new Error(`invalid Zstandard frame header at byte ${start}`)
    const contentSizeFlag = descriptor >>> 6
    const singleSegment = (descriptor & 0x20) !== 0
    const checksum = (descriptor & 0x04) !== 0
    const dictionaryFlag = descriptor & 0x03
    const dictionaryBytes = dictionaryFlag === 3 ? 4 : dictionaryFlag
    const contentSizeBytes = contentSizeFlag === 0 ? (singleSegment ? 1 : 0) : 1 << contentSizeFlag
    const headerBytes = (singleSegment ? 0 : 1) + dictionaryBytes + contentSizeBytes
    if (buffer.length - offset < headerBytes) throw new Error(`incomplete Zstandard frame at byte ${start}`)
    offset += headerBytes

    for (;;) {
      if (buffer.length - offset < 3) throw new Error(`incomplete Zstandard frame at byte ${start}`)
      const blockHeader = buffer.readUIntLE(offset, 3)
      offset += 3
      const lastBlock = (blockHeader & 1) !== 0
      const blockType = (blockHeader >>> 1) & 0x03
      if (blockType === 3) throw new Error(`invalid Zstandard block at byte ${start}`)
      const payloadBytes = blockType === 1 ? 1 : blockHeader >>> 3
      if (buffer.length - offset < payloadBytes) throw new Error(`incomplete Zstandard frame at byte ${start}`)
      offset += payloadBytes
      if (lastBlock) break
    }

    if (checksum) {
      if (buffer.length - offset < 4) throw new Error(`incomplete Zstandard frame at byte ${start}`)
      offset += 4
    }
    frames.push(buffer.subarray(start, offset))
  }
  return frames
}

async function readSessionLog(file: string): Promise<string> {
  if (!file.endsWith('.jsonl.zstd')) return readFile(file, 'utf8')
  const compressed = await readFile(file)
  // DSH stores one independent Zstandard frame per append batch; decode each frame explicitly.
  const decoded = readZstdFrames(compressed).map(frame => zstdDecompressSync(frame))
  return Buffer.concat(decoded).toString('utf8')
}

/**
 * Export all matching DSH session JSONL or Zstandard-compressed JSONL files under `inputPath` into `outputDir`.
 * @param inputPath - file or directory containing DSH `session.vN.jsonl` or `session.vN.jsonl.zstd` files.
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
    const raw = await readSessionLog(file)
    const fileName = basename(file)
    const fallbackId = fileName.endsWith('.jsonl.zstd')
      ? fileName.slice(0, -'.jsonl.zstd'.length)
      : basename(file, '.jsonl')
    const converted = convertDshJsonlToSkillOpt(raw, fallbackId)
    if (converted.messageCount === 0) continue

    const safeName = converted.sessionId.replace(/[^a-zA-Z0-9._-]+/g, '_')
    const outputPath = join(resolve(outputDir), `${safeName}.jsonl`)
    await writeFile(outputPath, `${converted.lines.join('\n')}\n`, 'utf8')
    summaries.push({
      sessionId: converted.sessionId,
      ...(converted.cwd !== undefined ? { cwd: converted.cwd } : {}),
      messageCount: converted.messageCount,
      errorCount: converted.errorCount,
      toolNames: converted.toolNames,
      outputPath,
    })
  }
  return summaries
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [inputArg, outputArg = '.agents/skillopt-transcripts'] = process.argv.slice(2)
  if (!inputArg) {
    console.error('Usage: node --experimental-strip-types scripts/export-dsh-sessions-for-skillopt.ts <inputDirOrFile> [outputDir]')
    process.exit(1)
  }
  const exported = await exportDshSessionsForSkillOpt(inputArg, outputArg)
  console.log(`Exported ${exported.length} DSH session(s) to ${resolve(outputArg)}`)
}
