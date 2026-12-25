/** Individual verification check kind supported by `@deepseek-ai/dsh-auto-verify`. */
export type VerifyCheckKind = 'typecheck' | 'lint'

/** Validated configuration for `@deepseek-ai/dsh-auto-verify`. */
export interface AutoVerifyConfig {
  /** Master switch to enable or disable automatic verification on `agent/turn-stopping`. */
  enabled: boolean
  /** Whether to run `tsc -p <pkg>/tsconfig.json --noEmit` on edited packages. */
  runTypecheck: boolean
  /** Whether to run `oxlint` on edited packages. */
  runLint: boolean
  /** Maximum automatic self-healing retry injections allowed per turn. */
  maxRetriesPerTurn: number
  /** Maximum distinct packages verified in a single turn. */
  maxPackagesPerTurn: number
  /** Timeout in milliseconds per verification subprocess. */
  timeoutMs: number
  /** Maximum characters of diagnostic output retained per failure. */
  maxOutputChars: number
}

/** Diagnostic failure produced by one verification check. */
export interface VerifyFailure {
  /** Check kind that failed. */
  kind: VerifyCheckKind
  /** Workspace-relative package directory that was checked. */
  packageDir: string
  /** Command line that was executed. */
  command: string
  /** Process exit code, or `null` when timed out / signaled. */
  exitCode: number | null
  /** Truncated diagnostic output. */
  output: string
}

/** Aggregated verification outcome for one turn or manual `/verify run`. */
export interface VerifyRunResult {
  /** Workspace-relative package directories that were checked. */
  packagesChecked: string[]
  /** Failures encountered across all checked packages. */
  failures: VerifyFailure[]
}
