import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-subprocess'
import { resolveExecutionRoot, truncateOutput } from './scope.ts'
import type { AutoVerifyConfig, VerifyFailure, VerifyRunResult } from './types.ts'

async function runCommand(
  ctx: Context,
  cwd: string,
  argv: readonly [string, ...string[]],
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<{ exitCode: number | null; output: string }> {
  signal?.throwIfAborted()
  const controller = new AbortController()
  const timer = setTimeout(() => {
    controller.abort(new Error(`Timed out after ${timeoutMs}ms`))
  }, timeoutMs)
  const onParentAbort = (): void => {
    controller.abort(signal?.reason)
  }
  signal?.addEventListener('abort', onParentAbort, { once: true })

  try {
    const program = await ctx.subprocess.resolveExecutable(argv[0], undefined, controller.signal)
    const child = ctx.subprocess.spawn({
      argv: [program, ...argv.slice(1)],
      cwd,
      stdio: {
        stdin: 'ignore',
        stdout: { maxBytes: 64 * 1024 },
        stderr: { maxBytes: 64 * 1024 },
      },
      graceMs: 1_000,
      signal: controller.signal,
    })
    try {
      const outcome = await child.done
      const stdout = child.collected.stdout?.readFrom(0).text ?? ''
      const stderr = child.collected.stderr?.readFrom(0).text ?? ''
      const combined = [stdout, stderr].filter(text => text.length > 0).join('\n')
      return { exitCode: outcome.exitCode, output: combined }
    } finally {
      child.terminate()
      await child.waitForExit()
    }
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onParentAbort)
  }
}

/**
 * Run configured scoped checks (`tsc --noEmit` and/or `oxlint`) for each
 * workspace-relative package directory.
 * @param ctx - Cordis context providing `ctx.subprocess`.
 * @param workspaceRoot - absolute workspace directory.
 * @param packageDirs - unique workspace-relative package directories.
 * @param config - validated plugin configuration.
 * @param signal - optional cancellation signal.
 * @returns checked packages and any failures encountered.
 */
export async function runPackageChecks(
  ctx: Context,
  workspaceRoot: string,
  packageDirs: readonly string[],
  config: AutoVerifyConfig,
  signal?: AbortSignal,
): Promise<VerifyRunResult> {
  const capped = packageDirs.slice(0, config.maxPackagesPerTurn)
  const failures: VerifyFailure[] = []

  for (const pkgDir of capped) {
    signal?.throwIfAborted()
    const target = resolveExecutionRoot(workspaceRoot, pkgDir)

    if (config.runTypecheck) {
      const argv: [string, ...string[]] = ['pnpm', 'exec', 'tsc', '-p', `${target.packageDir}/tsconfig.json`, '--noEmit']
      const res = await runCommand(ctx, target.cwd, argv, config.timeoutMs, signal)
      if (res.exitCode !== 0) {
        failures.push({
          kind: 'typecheck',
          packageDir: pkgDir,
          command: argv.join(' '),
          exitCode: res.exitCode,
          output: truncateOutput(res.output || '(no output)', config.maxOutputChars),
        })
      }
    }

    if (config.runLint) {
      const argv: [string, ...string[]] = ['pnpm', 'exec', 'oxlint', target.packageDir]
      const res = await runCommand(ctx, target.cwd, argv, config.timeoutMs, signal)
      if (res.exitCode !== 0) {
        failures.push({
          kind: 'lint',
          packageDir: pkgDir,
          command: argv.join(' '),
          exitCode: res.exitCode,
          output: truncateOutput(res.output || '(no output)', config.maxOutputChars),
        })
      }
    }
  }

  return { packagesChecked: capped, failures }
}

/**
 * Build the focused type-aware lint command for a root-level script.
 * @param filePath - workspace-relative script path.
 * @returns command argv passed to the workspace package runner.
 */
export function standaloneScriptArgv(filePath: string): [string, ...string[]] {
  return ['pnpm', 'exec', 'oxlint', filePath, '--type-aware', '--type-check']
}

/**
 * Run focused type-aware lint checks for edited root-level script files.
 * These files are outside package-level tsc projects; oxlint's type-check mode
 * supplies both file-scoped lint and TypeScript diagnostics without scanning
 * the whole repository program.
 * @param ctx - Cordis context providing `ctx.subprocess`.
 * @param workspaceRoot - absolute workspace root.
 * @param filePaths - workspace-relative script paths.
 * @param config - validated plugin configuration.
 * @param signal - optional cancellation signal.
 * @returns checked script paths and any failures.
 */
export async function runStandaloneFileChecks(
  ctx: Context,
  workspaceRoot: string,
  filePaths: readonly string[],
  config: AutoVerifyConfig,
  signal?: AbortSignal,
): Promise<VerifyRunResult> {
  if (!config.runLint && !config.runTypecheck) return { packagesChecked: [], failures: [] }
  const capped = filePaths.slice(0, config.maxPackagesPerTurn)
  const failures: VerifyFailure[] = []

  for (const filePath of capped) {
    signal?.throwIfAborted()
    const target = resolveExecutionRoot(workspaceRoot, filePath)
    const argv = standaloneScriptArgv(target.packageDir)
    const res = await runCommand(ctx, target.cwd, argv, config.timeoutMs, signal)
    if (res.exitCode !== 0) {
      failures.push({
        kind: 'lint',
        packageDir: filePath,
        command: argv.join(' '),
        exitCode: res.exitCode,
        output: truncateOutput(res.output || '(no output)', config.maxOutputChars),
      })
    }
  }

  return { packagesChecked: capped, failures }
}

/**
 * Format verification failures into a concise self-healing prompt injected back into the agent.
 * @param failures - non-empty list of verification failures.
 * @param attempt - current retry attempt number (1-indexed).
 * @param maxRetries - maximum configured retry attempts.
 * @returns formatted diagnostic message.
 */
export function formatVerificationFeedback(
  failures: readonly VerifyFailure[],
  attempt: number,
  maxRetries: number,
): string {
  const sections = failures.map(f => [
    `### ${f.kind} failed in \`${f.packageDir}\` (exit ${f.exitCode ?? 'timeout'})`,
    `Command: \`${f.command}\``,
    '```text',
    f.output,
    '```',
  ].join('\n'))

  return [
    `[Auto-verify gate — attempt ${attempt}/${maxRetries}]`,
    'Scoped verification failed after your recent edits. Please fix these issues before finishing:',
    '',
    ...sections,
  ].join('\n')
}
