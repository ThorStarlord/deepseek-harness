import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { zstdCompressSync } from 'node:zlib'
import { execa } from 'execa'
import { afterEach, describe, expect, it } from 'vitest'
import { exportDshSessionsForSkillOpt } from './export-dsh-sessions-for-skillopt.ts'

const repository = resolve(import.meta.dirname, '..')
const script = join(import.meta.dirname, 'export-dsh-sessions-for-skillopt.ts')
const directories = new Set<string>()

async function temporaryDirectory(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-skillopt-export-'))
  directories.add(directory)
  return directory
}

afterEach(async () => {
  await Promise.all([...directories].map(directory => rm(directory, { recursive: true, force: true })))
  directories.clear()
})

const secretToken = `sk-${'a'.repeat(24)}`
const secretBearer = `Bearer ${'b'.repeat(24)}`
const rawSession = [
  JSON.stringify({
    type: 'session', version: 4, id: 'session-a', createdAt: 1, cwd: '/work/project',
    isSeeded: false, delegationDepth: 0,
  }),
  JSON.stringify({
    type: 'user/message',
    data: {
      content: [{ type: 'text', text: `Authenticate with ${secretToken} before continuing.` }],
      source: { kind: 'user' },
    },
  }),
  JSON.stringify({
    type: 'assistant/message',
    data: { message: { content: [{ type: 'text', text: `Authorization: ${secretBearer}` }] } },
  }),
  JSON.stringify({ type: 'tool/call', data: { name: 'shell', arguments: `API_KEY=${'c'.repeat(16)}` } }),
  JSON.stringify({ type: 'tool/call', data: { name: 'read', arguments: '{"path":"private.txt"}' } }),
].join('\n') + '\n'

/** Encode a fixture the way DSH stores compressed logs: one independent frame per append. */
function compressedFixture(rawJsonl: string): Buffer {
  return Buffer.concat(rawJsonl.trimEnd().split('\n').map(
    line => zstdCompressSync(Buffer.from(`${line}\n`, 'utf8')),
  ))
}

function parseJsonLine(line: string): unknown {
  const parsed: unknown = JSON.parse(line)
  return parsed
}

describe('SkillOpt transcript exporter', () => {
  it('exports plain and concatenated-frame Zstandard logs with identical redaction', async () => {
    const root = await temporaryDirectory()
    const plainInput = join(root, 'plain-input')
    const compressedInput = join(root, 'compressed-input')
    await mkdir(plainInput)
    await mkdir(compressedInput)
    await writeFile(join(plainInput, 'session.v4.jsonl'), rawSession, 'utf8')
    await writeFile(join(compressedInput, 'session.v4.jsonl.zstd'), compressedFixture(rawSession))

    const plain = await exportDshSessionsForSkillOpt(plainInput, join(root, 'plain-output'))
    const compressed = await exportDshSessionsForSkillOpt(compressedInput, join(root, 'compressed-output'))

    expect(plain).toHaveLength(1)
    expect(compressed).toHaveLength(1)
    expect(compressed[0]).toMatchObject({
      sessionId: 'session-a',
      cwd: '/work/project',
      messageCount: 2,
      toolNames: ['read', 'shell'],
      outputPath: join(root, 'compressed-output', 'session-a.jsonl'),
    })

    const plainTranscript = await readFile(plain[0]!.outputPath, 'utf8')
    const compressedTranscript = await readFile(compressed[0]!.outputPath, 'utf8')
    expect(compressedTranscript).toBe(plainTranscript)
    expect(compressedTranscript).not.toContain(secretToken)
    expect(compressedTranscript).not.toContain(secretBearer)
    expect(compressedTranscript).not.toContain('private.txt')
    expect(compressedTranscript).toContain('[REDACTED]')

    for (const [inputFile, outputName] of [
      [join(plainInput, 'session.v4.jsonl'), 'direct-plain-output'],
      [join(compressedInput, 'session.v4.jsonl.zstd'), 'direct-compressed-output'],
    ] as const) {
      const direct = await exportDshSessionsForSkillOpt(inputFile, join(root, outputName))
      expect(direct).toHaveLength(1)
      expect(await readFile(direct[0]!.outputPath, 'utf8')).toBe(plainTranscript)
    }

    const records: unknown = compressedTranscript.trimEnd().split('\n').map(parseJsonLine)
    expect(records).toEqual([
      {
        type: 'session',
        source: 'dsh',
        sessionId: 'session-a',
        cwd: '/work/project',
        toolNames: ['read', 'shell'],
      },
      {
        type: 'message',
        role: 'user',
        content: 'Authenticate with [REDACTED] before continuing.',
      },
      {
        type: 'message',
        role: 'assistant',
        content: 'Authorization: [REDACTED]',
      },
    ])
  })

  it('runs the documented CLI entry point and exports a compressed input', async () => {
    const root = await temporaryDirectory()
    const inputDirectory = join(root, 'input')
    const outputDirectory = join(root, 'output')
    await mkdir(inputDirectory)
    await writeFile(join(inputDirectory, 'session.v4.jsonl.zstd'), compressedFixture(rawSession))

    const result = await execa(
      process.execPath,
      ['--experimental-strip-types', script, inputDirectory, outputDirectory],
      { cwd: repository, reject: false, timeout: 30_000 },
    )

    expect(result.timedOut, result.stderr).toBe(false)
    expect(result.exitCode, result.stderr).toBe(0)
    expect(result.stdout).toContain(`Exported 1 DSH session(s) to ${resolve(outputDirectory)}`)
    const transcript = await readFile(join(outputDirectory, 'session-a.jsonl'), 'utf8')
    expect(transcript).toContain('"sessionId":"session-a"')
    expect(transcript).not.toContain(secretToken)
  })
})
