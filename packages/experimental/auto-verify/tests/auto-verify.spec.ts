import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  extractEditedPaths,
  formatVerificationFeedback,
  isCodeFile,
  isEditToolName,
  resolveOwningPackage,
  truncateOutput,
  TurnVerifyTracker,
} from '../src/index.ts'

describe('auto-verify scope & tracker', () => {
  let workspaceRoot: string

  beforeEach(async () => {
    workspaceRoot = await mkdtemp(join(tmpdir(), 'dsh-auto-verify-'))
  })

  afterEach(async () => {
    await rm(workspaceRoot, { recursive: true, force: true })
  })

  it('recognizes code extensions and edit tool names', () => {
    expect(isCodeFile('src/index.ts')).toBe(true)
    expect(isCodeFile('src/App.tsx')).toBe(true)
    expect(isCodeFile('README.md')).toBe(false)
    expect(isEditToolName('write_to_file')).toBe(true)
    expect(isEditToolName('replace_file_content')).toBe(true)
    expect(isEditToolName('read_file')).toBe(false)
  })

  it('extracts edited paths from common tool argument keys', () => {
    expect(extractEditedPaths({ TargetFile: 'packages/foo/src/a.ts' })).toEqual(['packages/foo/src/a.ts'])
    expect(extractEditedPaths({ path: 'packages/foo/src/b.ts' })).toEqual(['packages/foo/src/b.ts'])
    expect(extractEditedPaths(null)).toEqual([])
  })

  it('resolves the nearest owning package containing package.json and tsconfig.json', async () => {
    const pkgDir = join(workspaceRoot, 'packages/experimental/demo')
    const srcDir = join(pkgDir, 'src')
    await mkdir(srcDir, { recursive: true })
    await writeFile(join(pkgDir, 'package.json'), '{}', 'utf8')
    await writeFile(join(pkgDir, 'tsconfig.json'), '{}', 'utf8')
    await writeFile(join(srcDir, 'index.ts'), 'export const x = 1\n', 'utf8')

    expect(await resolveOwningPackage(workspaceRoot, 'packages/experimental/demo/src/index.ts')).toBe(
      'packages/experimental/demo',
    )
    expect(await resolveOwningPackage(workspaceRoot, '../outside.ts')).toBeUndefined()
  })

  it('tracks edited code files and per-turn retry counts', () => {
    const tracker = new TurnVerifyTracker()
    tracker.recordEdits('sess-1', ['README.md', 'packages/a/src/index.ts', 'packages/a/src/index.ts'])
    expect(tracker.peekEdits('sess-1')).toEqual(['packages/a/src/index.ts'])
    expect(tracker.drainEdits('sess-1')).toEqual(['packages/a/src/index.ts'])
    expect(tracker.drainEdits('sess-1')).toEqual([])

    expect(tracker.retriesUsed('sess-1', 1)).toBe(0)
    expect(tracker.incrementRetry('sess-1', 1)).toBe(1)
    expect(tracker.incrementRetry('sess-1', 1)).toBe(2)
    tracker.clearSession('sess-1')
    expect(tracker.retriesUsed('sess-1', 1)).toBe(0)
  })

  it('truncates long output and formats verification feedback clearly', () => {
    const long = 'x'.repeat(500)
    const truncated = truncateOutput(long, 100)
    expect(truncated).toContain('[truncated')

    const msg = formatVerificationFeedback(
      [
        {
          kind: 'typecheck',
          packageDir: 'packages/experimental/demo',
          command: 'pnpm exec tsc -p packages/experimental/demo/tsconfig.json --noEmit',
          exitCode: 2,
          output: 'error TS2322: Type string is not assignable to type number.',
        },
      ],
      1,
      2,
    )
    expect(msg).toContain('[Auto-verify gate — attempt 1/2]')
    expect(msg).toContain('TS2322')
  })
})
