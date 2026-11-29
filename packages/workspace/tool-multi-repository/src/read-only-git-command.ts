/** Read-only Git command validation shared with the workflow tests. @module */

import { HarnessError } from '@deepseek-ai/dsh-llm'

const READ_ONLY_GIT_VERBS = new Set(['rev-parse', 'branch', 'diff', 'ls-files', 'cat-file', 'check-ignore'])
/** Git config key names that can cause content conversion to run a command. */
export const READ_ONLY_GIT_FILTER_CONFIG_PATTERN = String.raw`^filter\..*\.(clean|process|smudge)$`

/** Reject Git arguments whose first positional argument is not an approved read-only builtin.
 * @param args - Git arguments without the executable name.
 */
export function assertReadOnlyGitCommand(args: readonly string[]): void {
  const verb = args.find(argument => argument !== '--' && !argument.startsWith('-'))
  if (verb === 'version' && args.length === 1) return
  const filterDriverListing = args.length === 5 && args[0] === 'config' && args[1] === '--null'
    && args[2] === '--name-only' && args[3] === '--get-regexp' && args[4] === '^filter\\.'
  if (verb === 'config' && (filterDriverListing || isGitFilterConfigQuery(args) || isWorktreeConfigEnabledQuery(args))) return
  if (verb === undefined || !READ_ONLY_GIT_VERBS.has(verb)) {
    throw new HarnessError('repository inspection only permits fixed read-only Git commands', 'GIT_COMMAND_DENIED')
  }
}

/** Allow only key-name queries for configured Git content filters.
 * @param args - Git arguments without the executable name.
 * @returns Whether the arguments are the fixed filter-key query.
 */
function isGitFilterConfigQuery(args: readonly string[]): boolean {
  return args.length === 6
    && args[0] === 'config'
    && (args[1] === '--local' || args[1] === '--worktree')
    && args[2] === '--name-only'
    && args[3] === '-z'
    && args[4] === '--get-regexp'
    && args[5] === READ_ONLY_GIT_FILTER_CONFIG_PATTERN
}

/** Allow only the fixed local worktree-configuration capability query.
 * @param args - Git arguments without the executable name.
 * @returns Whether the arguments ask for the local worktree-config switch.
 */
function isWorktreeConfigEnabledQuery(args: readonly string[]): boolean {
  return args.length === 5
    && args[0] === 'config'
    && args[1] === '--local'
    && args[2] === '--bool'
    && args[3] === '--get'
    && args[4] === 'extensions.worktreeConfig'
}
