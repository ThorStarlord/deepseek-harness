/**
 * Program E (Recursive harness optimization): bounded A/B comparison runner.
 *
 * Runs a single task prompt twice in isolated temporary `DSH_HOME` directories:
 * 1. Baseline (`dsh --profile headless`)
 * 2. Candidate (`dsh --profile headless --patch <candidate.patch.yml>`)
 *
 * Optionally runs a deterministic executable outcome check after each run and
 * emits a side-by-side Markdown comparison report without mutating live profiles.
 *
 * Usage:
 *   node --experimental-strip-types scripts/compare-dsh-patch.ts \
 *     --prompt "<task>" --patch <candidate.patch.yml> [--cwd <dir>] [--timeout-ms <ms>] [--out <report.md>]
 */

import { spawn } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/** Result of one isolated baseline or candidate probe run. */
export interface ProbeRunResult {
  label: 'baseline' | 'candidate'
  command: string
  exitCode: number | null
  durationMs: number
  stdout: string
  stderr: string
  /** Optional executable outcome check result (`true` = passed). */
  checkPassed?: boolean
}

/** Deterministic A/B comparison verdict. */
export type ComparisonVerdict =
  | 'candidate-better'
  | 'baseline-better'
  | 'tie'
  | 'inconclusive'

/** Structured comparison report between baseline and candidate probes. */
export interface ComparisonReport {
  verdict: ComparisonVerdict
  durationDeltaMs: number
  summary: string
  markdown: string
}

/**
 * Compare a baseline and candidate {@link ProbeRunResult} and produce a
 * deterministic verdict plus a side-by-side Markdown table.
 * @param baseline - intact baseline run result.
 * @param candidate - patched candidate run result.
 * @returns structured {@link ComparisonReport}.
 */
export function buildComparisonReport(
  baseline: ProbeRunResult,
  candidate: ProbeRunResult,
): ComparisonReport {
  const durationDeltaMs = candidate.durationMs - baseline.durationMs
  const baseOk = baseline.checkPassed ?? (baseline.exitCode === 0)
  const candOk = candidate.checkPassed ?? (candidate.exitCode === 0)

  let verdict: ComparisonVerdict
  let summary: string
  if (candOk && !baseOk) {
    verdict = 'candidate-better'
    summary = 'Candidate passed while baseline failed.'
  } else if (baseOk && !candOk) {
    verdict = 'baseline-better'
    summary = 'Baseline passed while candidate regressed.'
  } else if (baseOk && candOk) {
    verdict = 'tie'
    summary = `Both baseline and candidate passed (duration delta: ${durationDeltaMs >= 0 ? '+' : ''}${durationDeltaMs}ms).`
  } else {
    verdict = 'inconclusive'
    summary = 'Both baseline and candidate failed.'
  }

  const fmtOutcome = (run: ProbeRunResult): string => {
    const ok = run.checkPassed ?? (run.exitCode === 0)
    return ok ? 'pass' : `fail (exit ${run.exitCode ?? 'timeout'})`
  }

  const markdown = [
    '# Program E — Bounded A/B Harness Comparison',
    '',
    `**Verdict:** \`${verdict}\` — ${summary}`,
    '',
    '| Metric | Baseline | Candidate |',
    '|---|---|---|',
    `| Outcome | ${fmtOutcome(baseline)} | ${fmtOutcome(candidate)} |`,
    `| Exit code | ${baseline.exitCode ?? 'timeout'} | ${candidate.exitCode ?? 'timeout'} |`,
    `| Duration | ${baseline.durationMs}ms | ${candidate.durationMs}ms |`,
    `| Stdout chars | ${baseline.stdout.length} | ${candidate.stdout.length} |`,
    `| Stderr chars | ${baseline.stderr.length} | ${candidate.stderr.length} |`,
    '',
  ].join('\n')

  return { verdict, durationDeltaMs, summary, markdown }
}

/** Options for {@link runIsolatedCommand}. */
export interface IsolatedRunOptions {
  label: 'baseline' | 'candidate'
  argv: readonly [string, ...string[]]
  cwd: string
  timeoutMs: number
  maxOutputBytes?: number
}

/**
 * Spawn a command with an isolated temporary `DSH_HOME` directory and bounded
 * output/timeout, cleaning up the temporary home on exit.
 * @param options - command, cwd, and timeout bounds.
 * @returns captured {@link ProbeRunResult}.
 */
export async function runIsolatedCommand(options: IsolatedRunOptions): Promise<ProbeRunResult> {
  const tempHome = await mkdtemp(resolve(tmpdir(), `dsh-probe-${options.label}-`))
  const maxBytes = options.maxOutputBytes ?? 64 * 1024
  const started = Date.now()

  try {
    return await new Promise<ProbeRunResult>((resolvePromise, rejectPromise) => {
      const [cmd, ...args] = options.argv
      const child = spawn(cmd, args, {
        cwd: options.cwd,
        env: { ...process.env, DSH_HOME: tempHome },
        stdio: ['ignore', 'pipe', 'pipe'],
      })

      let stdout = ''
      let stderr = ''
      let settled = false

      const timer = setTimeout(() => {
        if (!settled) {
          child.kill('SIGTERM')
        }
      }, options.timeoutMs)

      child.stdout.on('data', (chunk: Buffer) => {
        if (stdout.length < maxBytes) stdout += chunk.toString('utf8').slice(0, maxBytes - stdout.length)
      })
      child.stderr.on('data', (chunk: Buffer) => {
        if (stderr.length < maxBytes) stderr += chunk.toString('utf8').slice(0, maxBytes - stderr.length)
      })
      child.on('error', (error) => {
        clearTimeout(timer)
        if (!settled) {
          settled = true
          rejectPromise(error)
        }
      })
      child.on('close', (exitCode) => {
        clearTimeout(timer)
        if (!settled) {
          settled = true
          resolvePromise({
            label: options.label,
            command: options.argv.join(' '),
            exitCode,
            durationMs: Date.now() - started,
            stdout: stdout.trim(),
            stderr: stderr.trim(),
          })
        }
      })
    })
  } finally {
    await rm(tempHome, { recursive: true, force: true })
  }
}

function parseCliArgs(argv: readonly string[]): {
  prompt?: string
  patch?: string
  cwd: string
  timeoutMs: number
  out?: string
} {
  let prompt: string | undefined
  let patch: string | undefined
  let cwd = process.cwd()
  let timeoutMs = 120_000
  let out: string | undefined

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    const next = argv[i + 1]
    if (arg === '--prompt' && next) {
      prompt = next
      i += 1
    } else if (arg === '--patch' && next) {
      patch = resolve(next)
      i += 1
    } else if (arg === '--cwd' && next) {
      cwd = resolve(next)
      i += 1
    } else if (arg === '--timeout-ms' && next) {
      timeoutMs = Math.max(1_000, Number(next) || 120_000)
      i += 1
    } else if (arg === '--out' && next) {
      out = resolve(next)
      i += 1
    }
  }
  return { prompt, patch, cwd, timeoutMs, out }
}

const isMain = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)

if (isMain) {
  const args = parseCliArgs(process.argv.slice(2))
  if (!args.prompt || !args.patch) {
    console.error('Usage: node --experimental-strip-types scripts/compare-dsh-patch.ts --prompt "<task>" --patch <candidate.patch.yml> [--cwd <dir>] [--timeout-ms <ms>] [--out <report.md>]')
    process.exit(1)
  }

  const baseline = await runIsolatedCommand({
    label: 'baseline',
    argv: ['pnpm', 'dsh', '--profile', 'headless', args.prompt],
    cwd: args.cwd,
    timeoutMs: args.timeoutMs,
  })
  const candidate = await runIsolatedCommand({
    label: 'candidate',
    argv: ['pnpm', 'dsh', '--profile', 'headless', '--patch', args.patch, args.prompt],
    cwd: args.cwd,
    timeoutMs: args.timeoutMs,
  })

  const report = buildComparisonReport(baseline, candidate)
  if (args.out) {
    await writeFile(args.out, report.markdown, 'utf8')
  }
  console.log(report.markdown)
}
