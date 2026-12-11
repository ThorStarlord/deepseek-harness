/** Read-only Git command validation shared with the workflow tests. @module */

import { HarnessError } from '@deepseek-ai/dsh-llm'

const READ_ONLY_GIT_VERBS = new Set(['rev-parse', 'branch', 'diff', 'ls-files', 'cat-file', 'check-ignore'])

/** Short `git branch` flags that delete, move, copy, or force a ref. */
const BRANCH_MUTATION_SHORT_FLAGS = new Set(['d', 'D', 'm', 'M', 'c', 'C', 'f', 't', 'u'])

/** Long `git branch` options that delete, move, copy, force, or rewrite a ref's tracking configuration. */
const BRANCH_MUTATION_LONG_OPTIONS = [
  '--delete',
  '--move',
  '--copy',
  '--force',
  '--edit-description',
  '--set-upstream-to',
  '--unset-upstream',
  '--track',
  '--no-track',
  '--create-reflog',
]

/** Refuse the invocation without disclosing which argument was rejected.
 * @throws always, with the shared repository-inspection refusal.
 */
function denyGitCommand(): never {
  throw new HarnessError('repository inspection only permits fixed read-only Git commands', 'GIT_COMMAND_DENIED')
}

/** Report whether an argument selects a file for Git to write instead of stdout.
 * @param argument - one Git argument.
 * @returns whether the argument is `--output`, `-o`, or carries an `=`/attached value.
 */
function selectsGitOutputFile(argument: string): boolean {
  return argument === '--output' || argument.startsWith('--output=')
    || argument === '-o' || (argument.startsWith('-o') && !argument.startsWith('--'))
}

/** Report whether a `git branch` argument deletes, moves, copies, or forces a ref.
 * @param argument - one Git argument.
 * @returns whether the argument is a mutating branch option, including clustered short flags and `=`-attached values.
 */
function mutatesBranch(argument: string): boolean {
  if (argument.startsWith('--')) {
    return BRANCH_MUTATION_LONG_OPTIONS.some(option => argument === option || argument.startsWith(`${option}=`))
  }
  return /^-[^-]/.test(argument) && [...argument.slice(1)].some(flag => BRANCH_MUTATION_SHORT_FLAGS.has(flag))
}

/** Listing selectors that make a `git branch` positional operand a pattern or revision, not a new branch name. */
const BRANCH_LISTING_SELECTORS = ['--list', '-l', '--contains', '--merged', '--no-merged', '--points-at']

/** Report whether a `git branch` invocation can create or rename a ref through a positional operand.
 * `git branch <name>` creates a branch; `git branch --list <pattern>` and `--contains <rev>` stay read-only.
 * @param options - the invocation's options, excluding operands after `--`.
 * @returns whether a positional operand could create a ref.
 */
function createsBranchThroughOperand(options: readonly string[]): boolean {
  if (options.some(option => BRANCH_LISTING_SELECTORS.some(selector => option === selector || option.startsWith(`${selector}=`)))) return false
  return options.some(argument => !argument.startsWith('-'))
}

/** Reject Git arguments whose first positional argument is not an approved read-only builtin,
 * and refuse options that would make an approved builtin write.
 * @param args - Git arguments without the executable name.
 * @throws when the invocation is not a fixed read-only Git command.
 */
export function assertReadOnlyGitCommand(args: readonly string[]): void {
  const verb = args.find(argument => argument !== '--' && !argument.startsWith('-'))
  if (verb === 'version' && args.length === 1) return
  if (verb === 'config' && args.length === 5 && args[1] === '--null' && args[2] === '--name-only'
    && args[3] === '--get-regexp' && args[4] === '^filter\\.') return
  // Operands after `--` are paths, so an unusual pathname is not an option.
  const separator = args.indexOf('--')
  const options = separator < 0 ? args : args.slice(0, separator)
  if (options.some(selectsGitOutputFile)) denyGitCommand()
  if (verb === 'branch') {
    if (options.some(mutatesBranch)) denyGitCommand()
    if (createsBranchThroughOperand(options.filter(argument => argument !== verb))) denyGitCommand()
  }
  if (verb === undefined || !READ_ONLY_GIT_VERBS.has(verb)) denyGitCommand()
}
