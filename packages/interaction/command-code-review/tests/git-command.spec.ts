import { describe, expect, it } from 'vitest'
import { assertReadOnlyGitCommand } from '../src/git-command.ts'

describe('read-only review Git command allowlist', () => {
  it('accepts only the fixed read-only Git verbs', () => {
    for (const command of ['rev-parse', 'branch', 'status', 'diff', 'ls-files', 'check-ignore']) {
      expect(() =>{  assertReadOnlyGitCommand(['--literal-pathspecs', command, '--', 'source.ts']) }).not.toThrow()
    }
    expect(() => { assertReadOnlyGitCommand(['version']) }).not.toThrow()
    expect(() => { assertReadOnlyGitCommand(['version', '--build-options']) }).toThrow('Repository review permits only fixed read-only Git commands.')
    expect(() => { assertReadOnlyGitCommand(['config', '--null', '--name-only', '--get-regexp', '^filter\\.']) }).not.toThrow()
  })

  it('rejects a missing command and mutation-capable Git verbs', () => {
    for (const args of [[], ['--literal-pathspecs'], ['reset', '--hard'], ['clean', '-fd']]) {
      expect(() =>{  assertReadOnlyGitCommand(args) }).toThrow('Repository review permits only fixed read-only Git commands.')
    }
    expect(() => { assertReadOnlyGitCommand(['config', 'user.name']) })
      .toThrow('Repository review permits only fixed read-only Git commands.')
  })
})
