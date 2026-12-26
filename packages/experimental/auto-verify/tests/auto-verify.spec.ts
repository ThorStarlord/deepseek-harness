import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import CommandRuntime from '@deepseek-ai/dsh-commands'
import type { UserMessage } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import {
  AutoVerifyService,
  apply,
  extractEditedPaths,
  formatVerificationFeedback,
  isCodeFile,
  isEditToolName,
  resolveExecutionRoot,
  resolveOwningPackage,
  resolveStandaloneScriptFile,
  standaloneScriptArgv,
  truncateOutput,
  TurnVerifyTracker,
} from '../src/index.ts'
import type { AutoVerifyConfig, VerifyRunResult } from '../src/types.ts'

const sessionId = 'session-auto-verify' as SessionId

function createConfig(overrides: Partial<AutoVerifyConfig> = {}): AutoVerifyConfig {
  return {
    enabled: true,
    runTypecheck: true,
    runLint: true,
    maxRetriesPerTurn: 2,
    maxPackagesPerTurn: 3,
    timeoutMs: 30_000,
    maxOutputChars: 4_000,
    ...overrides,
  }
}

function createAgent(cwd = '/workspace'): { agent: Agent; injected: UserMessage[] } {
  const injected: UserMessage[] = []
  const agent = { id: sessionId } as Agent
  Object.assign(agent, {
    session: {
      id: sessionId,
      header: { cwd, origin: 'user' },
      append: () => undefined,
    },
    inject(message: UserMessage) {
      injected.push(message)
    },
  })
  return { agent, injected }
}

function textOf(message: UserMessage | undefined): string {
  if (message === undefined) return ''
  return message.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n')
}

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
    expect(isEditToolName('apply_patch')).toBe(true)
    expect(isEditToolName('read_file')).toBe(false)
  })

  it('extracts edited paths from common tool argument keys', () => {
    expect(extractEditedPaths({ TargetFile: 'packages/foo/src/a.ts' })).toEqual(['packages/foo/src/a.ts'])
    expect(extractEditedPaths({ path: 'packages/foo/src/b.ts' })).toEqual(['packages/foo/src/b.ts'])
    expect(extractEditedPaths({ file_path: 'packages/foo/src/c.ts' })).toEqual(['packages/foo/src/c.ts'])
    expect(extractEditedPaths({
      input: [
        '*** Begin Patch',
        '*** Update File: packages/foo/src/d.ts',
        '@@',
        '-const value: number = 1',
        '+const value: number = 2',
        '*** Add File: packages/foo/README.md',
        '+readme',
        '*** End Patch',
      ].join('\n'),
    })).toEqual(['packages/foo/src/d.ts', 'packages/foo/README.md'])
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

  it('resolves root and nested-worktree script files for standalone checks', async () => {
    await writeFile(join(workspaceRoot, 'package.json'), '{}', 'utf8')
    await writeFile(join(workspaceRoot, 'tsconfig.json'), '{}', 'utf8')
    await mkdir(join(workspaceRoot, 'scripts'), { recursive: true })
    await writeFile(join(workspaceRoot, 'scripts', 'tool.ts'), 'export {}\n', 'utf8')
    await writeFile(join(workspaceRoot, 'scripts', 'notes.md'), 'notes\n', 'utf8')

    expect(await resolveStandaloneScriptFile(workspaceRoot, 'scripts/tool.ts')).toBe('scripts/tool.ts')
    expect(await resolveStandaloneScriptFile(workspaceRoot, 'scripts/notes.md')).toBeUndefined()

    const worktree = join(workspaceRoot, '.worktrees', 'demo')
    await mkdir(join(worktree, 'scripts'), { recursive: true })
    await writeFile(join(worktree, 'package.json'), '{}', 'utf8')
    await writeFile(join(worktree, 'tsconfig.json'), '{}', 'utf8')
    await writeFile(join(worktree, 'scripts', 'nested.ts'), 'export {}\n', 'utf8')
    expect(await resolveStandaloneScriptFile(workspaceRoot, '.worktrees/demo/scripts/nested.ts')).toBe(
      '.worktrees/demo/scripts/nested.ts',
    )
    expect(resolveExecutionRoot(workspaceRoot, '.worktrees/demo/scripts/nested.ts')).toEqual({
      cwd: worktree,
      packageDir: 'scripts/nested.ts',
    })
    expect(standaloneScriptArgv('scripts/tool.ts')).toEqual([
      'pnpm', 'exec', 'oxlint', 'scripts/tool.ts', '--type-aware', '--type-check',
    ])
  })

  it('tracks edited code files and per-turn retry counts', () => {
    const tracker = new TurnVerifyTracker()
    const trackerSession = 'sess-1' as SessionId
    tracker.recordEdits(trackerSession, ['README.md', 'packages/a/src/index.ts', 'packages/a/src/index.ts'])
    expect(tracker.peekEdits(trackerSession)).toEqual(['packages/a/src/index.ts'])
    expect(tracker.drainEdits(trackerSession)).toEqual(['packages/a/src/index.ts'])
    expect(tracker.drainEdits(trackerSession)).toEqual([])

    expect(tracker.retriesUsed(trackerSession, 1)).toBe(0)
    expect(tracker.incrementRetry(trackerSession, 1)).toBe(1)
    expect(tracker.incrementRetry(trackerSession, 1)).toBe(2)
    tracker.clearSession(trackerSession)
    expect(tracker.retriesUsed(trackerSession, 1)).toBe(0)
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

describe('auto-verify service', () => {
  it('routes an edited root script to one focused type-aware check', async () => {
    const workspaceRoot = await mkdtemp(join(tmpdir(), 'dsh-auto-verify-script-'))
    const ctx = new Context()
    try {
      await mkdir(join(workspaceRoot, 'scripts'), { recursive: true })
      await writeFile(join(workspaceRoot, 'package.json'), '{}', 'utf8')
      await writeFile(join(workspaceRoot, 'tsconfig.json'), '{}', 'utf8')
      await writeFile(join(workspaceRoot, 'scripts', 'tool.ts'), 'export {}\n', 'utf8')
      const calls: Array<{ argv: readonly string[]; cwd: string }> = []
      ctx.provide('subprocess', {
        async resolveExecutable() {
          return 'pnpm'
        },
        spawn(options: { argv: readonly string[]; cwd: string }) {
          calls.push({ argv: options.argv, cwd: options.cwd })
          return {
            done: Promise.resolve({ exitCode: 0 }),
            collected: {
              stdout: { readFrom: () => ({ text: '' }) },
              stderr: { readFrom: () => ({ text: '' }) },
            },
            terminate: () => undefined,
            waitForExit: async () => undefined,
          }
        },
      } as never)
      const service = new AutoVerifyService(ctx, createConfig())

      const result = await service.verifyFiles(workspaceRoot, ['scripts/tool.ts'])

      expect(result).toEqual({ packagesChecked: ['scripts/tool.ts'], failures: [] })
      expect(calls).toEqual([{
        argv: ['pnpm', 'exec', 'oxlint', 'scripts/tool.ts', '--type-aware', '--type-check'],
        cwd: workspaceRoot,
      }])
    } finally {
      await ctx.fiber.dispose()
      await rm(workspaceRoot, { recursive: true, force: true })
    }
  })

  it('stays silent when verification passes', async () => {
    const ctx = new Context()
    try {
      const service = new AutoVerifyService(ctx, createConfig())
      const { agent, injected } = createAgent()
      const passing: VerifyRunResult = {
        packagesChecked: ['packages/experimental/demo'],
        failures: [],
      }
      const verifyFiles = vi.spyOn(service, 'verifyFiles').mockResolvedValue(passing)

      service.recordEdits(sessionId, ['packages/experimental/demo/src/index.ts'])
      await expect(service.verifyOnTurnStopping(agent, 1)).resolves.toEqual(passing)
      expect(verifyFiles).toHaveBeenCalledWith(
        '/workspace',
        ['packages/experimental/demo/src/index.ts'],
        undefined,
      )
      expect(injected).toHaveLength(0)
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('injects auto-verify feedback for each failed attempt until the retry budget is exhausted', async () => {
    const ctx = new Context()
    try {
      const service = new AutoVerifyService(ctx, createConfig({ maxRetriesPerTurn: 2 }))
      const { agent, injected } = createAgent()
      const failing: VerifyRunResult = {
        packagesChecked: ['packages/experimental/demo'],
        failures: [{
          kind: 'typecheck',
          packageDir: 'packages/experimental/demo',
          command: 'pnpm exec tsc -p packages/experimental/demo/tsconfig.json --noEmit',
          exitCode: 2,
          output: 'error TS2322: Type string is not assignable to type number.',
        }],
      }
      const verifyFiles = vi.spyOn(service, 'verifyFiles').mockResolvedValue(failing)

      for (let attempt = 1; attempt <= 2; attempt += 1) {
        service.recordEdits(sessionId, ['packages/experimental/demo/src/index.ts'])
        await expect(service.verifyOnTurnStopping(agent, 7)).resolves.toEqual(failing)
        expect(injected).toHaveLength(attempt)
        const message = injected.at(-1)
        expect(message?.source).toEqual({ kind: 'auto-verify' })
        const feedback = textOf(message)
        expect(feedback).toContain(`[Auto-verify gate — attempt ${attempt}/2]`)
        expect(feedback).toContain('TS2322')
      }

      service.recordEdits(sessionId, ['packages/experimental/demo/src/index.ts'])
      await expect(service.verifyOnTurnStopping(agent, 7)).resolves.toEqual(failing)
      expect(verifyFiles).toHaveBeenCalledTimes(3)
      expect(injected).toHaveLength(2)
      expect(textOf(injected.at(-1))).not.toContain('attempt 3/2')
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('reports configuration and pending edit count through /verify status', async () => {
    const ctx = new Context()
    try {
      await ctx.plugin(CommandRuntime)
      apply(ctx, createConfig({ maxRetriesPerTurn: 2, maxPackagesPerTurn: 3 }))
      const { agent } = createAgent()
      const execution = await ctx.commands.execute(agent, '/verify status', [], new AbortController().signal)
      expect(execution?.result).toMatchObject({
        kind: 'success',
        text: [
          'Auto-verify: enabled',
          'Checks: typecheck=true, lint=true',
          'Limits: maxRetriesPerTurn=2, maxPackagesPerTurn=3',
          'Pending edited code files: 0',
        ].join('\n'),
      })
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('resolves nested worktree roots so oxlint and tsc run from the worktree root', () => {
    const repoRoot = join(tmpdir(), 'dsh-main-repo')
    expect(resolveExecutionRoot(repoRoot, 'packages/experimental/memory')).toEqual({
      cwd: repoRoot,
      packageDir: 'packages/experimental/memory',
    })
    expect(resolveExecutionRoot(repoRoot, '.worktrees/memory/packages/experimental/memory')).toEqual({
      cwd: join(repoRoot, '.worktrees', 'memory'),
      packageDir: 'packages/experimental/memory',
    })
    expect(resolveExecutionRoot(repoRoot, '.agents/worktrees/exp/packages/experimental/hooks')).toEqual({
      cwd: join(repoRoot, '.agents', 'worktrees', 'exp'),
      packageDir: 'packages/experimental/hooks',
    })
  })
})
