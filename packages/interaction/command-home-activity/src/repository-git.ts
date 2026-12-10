/** Hardened Git execution for host-captured repository evidence.
 *
 * The environment, filter enumeration, and capability checks are the same mechanisms
 * `tool-multi-repository` uses for read-only inspection. Reusing them keeps this path from
 * diverging: a filter configured in an included or worktree-scoped file, or injected through
 * the inherited environment, must never execute while evidence is captured.
 * @module @deepseek-ai/dsh-command-home-activity/repository-git
 */
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { readOnlyGitConfigCountSupported, readOnlyGitEnvironment, readOnlyGitFilterDrivers } from '@deepseek-ai/dsh-subprocess'

const run = promisify(execFile)
const MAX_GIT_OUTPUT_BYTES = 10 * 1024 * 1024

/** One bounded Git command for a repository root. */
export type RepositoryGit = (
  args: readonly string[],
  options?: { readonly acceptedExitCodes?: readonly number[] },
) => Promise<string>

/** Merge a Git environment patch into the inherited environment, removing cleared keys.
 * @param base - Inherited process environment.
 * @param patch - Overrides, with `undefined` deleting an inherited key.
 * @returns A complete child environment.
 */
export function applyGitEnvironment(base: NodeJS.ProcessEnv, patch: Record<string, string | undefined>): NodeJS.ProcessEnv {
  const cleared = new Set(Object.entries(patch).filter(([, value]) => value === undefined).map(([key]) => key))
  const environment: NodeJS.ProcessEnv = Object.fromEntries(
    Object.entries(base).filter(([key]) => !cleared.has(key)),
  )
  for (const [key, value] of Object.entries(patch)) {
    if (value !== undefined) environment[key] = value
  }
  return environment
}

/** Resolve the filter drivers one capture must neutralize.
 *
 * The listing is the bounded NUL-delimited `^filter.` configuration query taken with ambient
 * configuration disabled but repository files still read, so filters from included files are
 * included. A repository whose Git cannot apply the required indexed overrides, or whose listing
 * is incomplete, cannot produce complete evidence.
 * @param versionOutput - Output of the fixed `git version` query.
 * @param listingOutput - Output of the fixed `^filter.` configuration listing.
 * @returns Filter driver names whose clean and process helpers must be disabled.
 * @throws {Error} when Git is older than 2.31 or the listing is incomplete.
 */
export function repositoryGitFilterDrivers(versionOutput: string, listingOutput: string): string[] {
  if (!readOnlyGitConfigCountSupported(versionOutput)) {
    throw new Error('Repository evidence requires Git 2.31 or newer to disable configured content filters.')
  }
  return readOnlyGitFilterDrivers(listingOutput)
}

async function execute(
  root: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv,
  acceptedExitCodes: readonly number[],
): Promise<string> {
  try {
    const { stdout } = await run('git', ['-C', root, ...args], {
      encoding: 'utf8',
      maxBuffer: MAX_GIT_OUTPUT_BYTES,
      windowsHide: true,
      env,
    })
    return stdout
  } catch (error: unknown) {
    if (error instanceof Error && 'code' in error && typeof error.code === 'number'
      && acceptedExitCodes.includes(error.code) && 'stdout' in error && typeof error.stdout === 'string') {
      return error.stdout
    }
    throw error
  }
}

/** Build a bounded Git runner whose configured filters and ambient configuration cannot execute.
 * @param root - Existing repository root; configuration queries read this repository.
 * @returns A runner that applies the hardened environment to every command.
 * @throws {Error} when Git is too old, the filter listing is incomplete, or a capability query fails.
 */
export async function createRepositoryGit(root: string): Promise<RepositoryGit> {
  const probe = applyGitEnvironment(process.env, readOnlyGitEnvironment(process.platform, []))
  const version = await execute(root, ['version'], probe, [0])
  const listing = await execute(root, ['config', '--null', '--name-only', '--get-regexp', '^filter\\.'], probe, [0, 1])
  const environment = applyGitEnvironment(
    process.env,
    readOnlyGitEnvironment(process.platform, repositoryGitFilterDrivers(version, listing)),
  )
  return (args, options) => execute(root, args, environment, options?.acceptedExitCodes ?? [0])
}
