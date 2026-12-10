import { execFileSync } from 'node:child_process'
import { existsSync, rmSync } from 'node:fs'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { expect, it } from 'vitest'
import { applyGitEnvironment, repositoryGitFilterDrivers } from '../src/repository-git.ts'
import {
  MAX_REPOSITORY_EVIDENCE_BYTES,
  MAX_REPOSITORY_EVIDENCE_PATHS,
  assertCaptureStable,
  assertCaptureWithinBounds,
  captureRepositoryEvidence,
  compareRepositoryEvidence,
  isMissingWorktreeEntry,
  isRepresentableRepositoryPath,
} from '../src/repository-evidence.ts'

async function withRepository(run: (root: string, git: (...args: string[]) => void) => Promise<void>): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), 'dsh-objective-evidence-'))
  const git = (...args: string[]) => { execFileSync('git', ['-C', root, ...args], { stdio: 'pipe' }) }
  try {
    git('init', '-q')
    git('config', 'user.name', 'DSH Test')
    git('config', 'user.email', 'dsh-test@example.invalid')
    await writeFile(join(root, 'tracked.txt'), 'original\n')
    git('add', 'tracked.txt')
    git('commit', '-qm', 'initial')
    await run(root, git)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

it('captures all dirty paths beyond the old 4096-entry receipt and 1024-hash limits', async () => {
  await withRepository(async (root) => {
    await mkdir(join(root, 'dirty'))
    for (let start = 0; start < 4100; start += 100) {
      await Promise.all(Array.from({ length: Math.min(100, 4100 - start) }, (_, i) => writeFile(join(root, 'dirty', `${start + i}.txt`), 'old')))
    }
    const before = await captureRepositoryEvidence(root)
    expect(before.entries.length).toBe(4100)
    expect(compareRepositoryEvidence(before, await captureRepositoryEvidence(root))).toEqual([])
    await writeFile(join(root, 'dirty', '4099.txt'), 'new')
    expect(compareRepositoryEvidence(before, await captureRepositoryEvidence(root))).toEqual(['dirty/4099.txt'])
  })
}, 120_000)

it('detects a protected dirty file restored to HEAD and a removed pre-existing untracked file', async () => {
  await withRepository(async (root, git) => {
    await writeFile(join(root, 'tracked.txt'), 'owner work')
    await writeFile(join(root, 'untracked.txt'), 'owner artifact')
    const before = await captureRepositoryEvidence(root)
    git('restore', '--', 'tracked.txt')
    await rm(join(root, 'untracked.txt'))
    expect(compareRepositoryEvidence(before, await captureRepositoryEvidence(root))).toEqual(['tracked.txt', 'untracked.txt'])
  })
}, 30_000)

it('detects index-only changes even if worktree bytes are unchanged', async () => {
  await withRepository(async (root, git) => {
    await writeFile(join(root, 'tracked.txt'), 'modified')
    const before = await captureRepositoryEvidence(root)
    git('add', 'tracked.txt')
    expect(compareRepositoryEvidence(before, await captureRepositoryEvidence(root))).toEqual(['tracked.txt'])
  })
}, 30_000)

it('refuses to compare different HEAD revisions', async () => {
  await withRepository(async (root, git) => {
    const before = await captureRepositoryEvidence(root)
    git('commit', '--allow-empty', '-qm', 'second')
    const after = await captureRepositoryEvidence(root)
    expect(() => compareRepositoryEvidence(before, after)).toThrow('HEAD changed')
  })
}, 30_000)

it('does not treat unavailable or nested repository roots as clean', async () => {
  await withRepository(async (root) => {
    const nested = join(root, 'nested')
    await mkdir(nested)
    await expect(captureRepositoryEvidence(nested)).rejects.toThrow('exact Git root')
    await expect(captureRepositoryEvidence(join(root, 'not-present'))).rejects.toThrow()
  })
}, 30_000)

/** A clean filter helper that records execution and passes its input through. */
async function filterHelper(): Promise<{ command: string; marker: string; cleanup: () => Promise<void> }> {
  const base = await mkdtemp(join(tmpdir(), 'dsh-filter-helper-'))
  const marker = join(base, 'marker.txt')
  const helper = join(base, 'clean.mjs')
  await writeFile(helper, [
    "import { appendFileSync } from 'node:fs'",
    "import { stdin, stdout } from 'node:process'",
    "let data = ''",
    "stdin.setEncoding('utf8')",
    "stdin.on('data', chunk => { data += chunk })",
    "stdin.on('end', () => { appendFileSync(process.argv[2], 'ran\\n'); stdout.write(data) })",
  ].join('\n'))
  const quote = (value: string) => `"${value.replaceAll('\\', '/')}"`
  const command = `${quote(process.execPath)} ${quote(helper)} ${quote(marker)}`
  return { command, marker, cleanup: () => rm(base, { recursive: true, force: true }) }
}

it('neutralizes direct, included, and required repository filters without executing them', async () => {
  const helper = await filterHelper()
  try {
    await withRepository(async (root, git) => {
      const include = join(root, '.git', 'included-filters')
      await writeFile(include, `[filter "included"]\n\tclean = "${helper.command.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"\n\trequired = true\n`)
      git('config', '--local', 'include.path', include)
      git('config', '--local', 'filter.direct.clean', helper.command)
      await writeFile(join(root, '.gitattributes'), '*.txt filter=included\n*.md filter=direct\n')
      git('add', '.gitattributes')
      git('commit', '-qm', 'attributes')
      await writeFile(join(root, 'tracked.txt'), 'changed\n')
      await writeFile(join(root, 'notes.md'), 'changed\n')
      // Setup itself uses plain Git; clear any earlier execution before measuring the capture.
      rmSync(helper.marker, { force: true })
      const evidence = await captureRepositoryEvidence(root)
      expect(evidence.entries.map(entry => entry.path)).toContain('tracked.txt')
      expect(evidence.entries.map(entry => entry.path)).toContain('notes.md')
      expect(existsSync(helper.marker)).toBe(false)
    })
  } finally {
    await helper.cleanup()
  }
}, 60_000)

it('ignores a filter injected through the inherited Git configuration environment', async () => {
  const helper = await filterHelper()
  const saved = {
    count: process.env.GIT_CONFIG_COUNT,
    key0: process.env.GIT_CONFIG_KEY_0,
    value0: process.env.GIT_CONFIG_VALUE_0,
    global: process.env.GIT_CONFIG_GLOBAL,
  }
  try {
    await withRepository(async (root, git) => {
      await writeFile(join(root, '.gitattributes'), '*.txt filter=injected\n')
      git('add', '.gitattributes')
      git('commit', '-qm', 'attributes')
      await writeFile(join(root, 'tracked.txt'), 'changed\n')
      process.env.GIT_CONFIG_COUNT = '1'
      process.env.GIT_CONFIG_KEY_0 = 'filter.injected.clean'
      process.env.GIT_CONFIG_VALUE_0 = helper.command
      rmSync(helper.marker, { force: true })
      const evidence = await captureRepositoryEvidence(root)
      expect(evidence.entries.map(entry => entry.path)).toContain('tracked.txt')
      expect(existsSync(helper.marker)).toBe(false)
    })
  } finally {
    if (saved.count === undefined) delete process.env.GIT_CONFIG_COUNT
    else process.env.GIT_CONFIG_COUNT = saved.count
    if (saved.key0 === undefined) delete process.env.GIT_CONFIG_KEY_0
    else process.env.GIT_CONFIG_KEY_0 = saved.key0
    if (saved.value0 === undefined) delete process.env.GIT_CONFIG_VALUE_0
    else process.env.GIT_CONFIG_VALUE_0 = saved.value0
    if (saved.global === undefined) delete process.env.GIT_CONFIG_GLOBAL
    else process.env.GIT_CONFIG_GLOBAL = saved.global
    await helper.cleanup()
  }
}, 60_000)

it('ignores a filter configured only in the ambient global configuration', async () => {
  const helper = await filterHelper()
  const saved = {
    count: process.env.GIT_CONFIG_COUNT,
    key0: process.env.GIT_CONFIG_KEY_0,
    value0: process.env.GIT_CONFIG_VALUE_0,
    global: process.env.GIT_CONFIG_GLOBAL,
  }
  try {
    await withRepository(async (root, git) => {
      const globalConfig = join(root, '.git', 'global-probe')
      await writeFile(globalConfig, `[filter "ambient"]\n\tclean = "${helper.command.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"\n`)
      await writeFile(join(root, '.gitattributes'), '*.txt filter=ambient\n')
      git('add', '.gitattributes')
      git('commit', '-qm', 'attributes')
      await writeFile(join(root, 'tracked.txt'), 'changed\n')
      process.env.GIT_CONFIG_GLOBAL = globalConfig
      rmSync(helper.marker, { force: true })
      const evidence = await captureRepositoryEvidence(root)
      expect(evidence.entries.map(entry => entry.path)).toContain('tracked.txt')
      expect(existsSync(helper.marker)).toBe(false)
    })
  } finally {
    if (saved.count === undefined) delete process.env.GIT_CONFIG_COUNT
    else process.env.GIT_CONFIG_COUNT = saved.count
    if (saved.key0 === undefined) delete process.env.GIT_CONFIG_KEY_0
    else process.env.GIT_CONFIG_KEY_0 = saved.key0
    if (saved.value0 === undefined) delete process.env.GIT_CONFIG_VALUE_0
    else process.env.GIT_CONFIG_VALUE_0 = saved.value0
    if (saved.global === undefined) delete process.env.GIT_CONFIG_GLOBAL
    else process.env.GIT_CONFIG_GLOBAL = saved.global
    await helper.cleanup()
  }
}, 60_000)

it('derives the filter environment from bounded Git capability output', () => {
  expect(repositoryGitFilterDrivers('git version 2.31.0', '')).toEqual([])
  expect(repositoryGitFilterDrivers('git version 2.51.0.windows.1', 'filter.demo.clean\0filter.other.process\0filter.demo.required\0'))
    .toEqual(['demo', 'other'])
  expect(() => repositoryGitFilterDrivers('git version 2.30.9', '')).toThrow('Git 2.31')
  expect(() => repositoryGitFilterDrivers('git version 2.31.0', 'filter.demo.clean')).toThrow('incomplete')
})

it('merges a Git environment patch and deletes cleared keys', () => {
  const environment = applyGitEnvironment(
    { PATH: 'inherited', GIT_DIR: 'inherited-dir', HOME: 'home' },
    { GIT_DIR: undefined, GIT_CONFIG_COUNT: '2' },
  )
  expect(environment).toEqual({ PATH: 'inherited', HOME: 'home', GIT_CONFIG_COUNT: '2' })
})

it('accepts only repository-relative paths with one unambiguous representation', () => {
  expect(isRepresentableRepositoryPath('src/feature.ts')).toBe(true)
  expect(isRepresentableRepositoryPath('')).toBe(false)
  expect(isRepresentableRepositoryPath('a'.repeat(4_097))).toBe(false)
  expect(isRepresentableRepositoryPath(resolve('outside.ts'))).toBe(false)
  expect(isRepresentableRepositoryPath('lossy-\ufffd.txt')).toBe(false)
  expect(isRepresentableRepositoryPath('./src/feature.ts')).toBe(false)
  expect(isRepresentableRepositoryPath('src/../feature.ts')).toBe(false)
  expect(isRepresentableRepositoryPath('.git/config')).toBe(false)
  expect(isRepresentableRepositoryPath('src\\feature.ts')).toBe(false)
})

it('refuses a capture beyond the complete-capture bounds instead of truncating it', () => {
  expect(() => assertCaptureWithinBounds(MAX_REPOSITORY_EVIDENCE_PATHS, MAX_REPOSITORY_EVIDENCE_BYTES)).not.toThrow()
  expect(() => assertCaptureWithinBounds(MAX_REPOSITORY_EVIDENCE_PATHS + 1, 0)).toThrow('path limit')
  expect(() => assertCaptureWithinBounds(0, MAX_REPOSITORY_EVIDENCE_BYTES + 1)).toThrow('byte limit')
})

it('reports an unreadable repository configuration instead of treating it as clean', async () => {
  await withRepository(async (root) => {
    await writeFile(join(root, '.git', 'config'), '[broken\n')
    await expect(captureRepositoryEvidence(root)).rejects.toThrow('bad config line')
  })
})

it('fingerprints a dirty symlink by its target and detects retargeting', async () => {
  await withRepository(async (root) => {
    await writeFile(join(root, 'first.txt'), 'first\n')
    await writeFile(join(root, 'second.txt'), 'second\n')
    try {
      await symlink('first.txt', join(root, 'link.txt'))
    } catch (error: unknown) {
      if (error instanceof Error && 'code' in error && error.code === 'EPERM') return
      throw error
    }
    const before = await captureRepositoryEvidence(root)
    expect(compareRepositoryEvidence(before, await captureRepositoryEvidence(root))).toEqual([])
    await rm(join(root, 'link.txt'))
    await symlink('second.txt', join(root, 'link.txt'))
    expect(compareRepositoryEvidence(before, await captureRepositoryEvidence(root))).toEqual(['link.txt'])
  })
}, 30_000)
it('detects a dirty path whose parent became a file and a capture that moved', async () => {
  await withRepository(async (root) => {
    await mkdir(join(root, 'sub'))
    await writeFile(join(root, 'sub', 'file.txt'), 'content\n')
    execFileSync('git', ['-C', root, 'add', 'sub/file.txt'])
    execFileSync('git', ['-C', root, '-c', 'user.name=DSH Test', '-c', 'user.email=dsh-test@example.invalid', 'commit', '-qm', 'sub'])
    await rm(join(root, 'sub'), { recursive: true })
    await writeFile(join(root, 'sub'), 'now a file\n')
    const evidence = await captureRepositoryEvidence(root)
    expect(evidence.entries.map(entry => entry.path)).toContain('sub/file.txt')
    expect(() => assertCaptureStable(
      { head: evidence.head, paths: ['sub/file.txt'] },
      { head: evidence.head, paths: ['sub/file.txt'] },
    )).not.toThrow()
    expect(() => assertCaptureStable(
      { head: evidence.head, paths: ['sub/file.txt'] },
      { head: 'b'.repeat(40), paths: ['sub/file.txt'] },
    )).toThrow('Repository changed')
    expect(() => assertCaptureStable(
      { head: evidence.head, paths: ['sub/file.txt'] },
      { head: evidence.head, paths: [] },
    )).toThrow('Repository changed')
  })
}, 30_000)
it('classifies only a missing worktree entry as absent', () => {
  expect(isMissingWorktreeEntry(Object.assign(new Error('missing'), { code: 'ENOENT' }))).toBe(true)
  expect(isMissingWorktreeEntry(Object.assign(new Error('parent is a file'), { code: 'ENOTDIR' }))).toBe(true)
  expect(isMissingWorktreeEntry(Object.assign(new Error('denied'), { code: 'EACCES' }))).toBe(false)
  expect(isMissingWorktreeEntry(new Error('no code'))).toBe(false)
  expect(isMissingWorktreeEntry('not an error')).toBe(false)
})

it('refuses a changed submodule gitlink instead of claiming complete evidence', async () => {
  const base = await mkdtemp(join(tmpdir(), 'dsh-submodule-evidence-'))
  const origin = join(base, 'origin')
  const main = join(base, 'main')
  const run = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, ...args], { stdio: 'pipe' })
  try {
    run(base, 'init', '-q', origin)
    run(origin, 'config', 'user.name', 'DSH Test')
    run(origin, 'config', 'user.email', 'dsh-test@example.invalid')
    await writeFile(join(origin, 'a.txt'), 'one\n')
    run(origin, 'add', '.')
    run(origin, 'commit', '-qm', 'one')
    run(base, 'init', '-q', main)
    run(main, 'config', 'user.name', 'DSH Test')
    run(main, 'config', 'user.email', 'dsh-test@example.invalid')
    await writeFile(join(main, 'm.txt'), 'main\n')
    run(main, 'add', '.')
    run(main, 'commit', '-qm', 'main')
    run(main, '-c', 'protocol.file.allow=always', 'submodule', 'add', origin, 'sub')
    run(main, 'commit', '-qm', 'add submodule')
    await writeFile(join(origin, 'a.txt'), 'two\n')
    run(origin, 'add', '.')
    run(origin, 'commit', '-qm', 'two')
    run(join(main, 'sub'), 'fetch', '-q', 'origin')
    run(join(main, 'sub'), 'checkout', '-q', 'FETCH_HEAD')
    // A moved submodule HEAD is a dirty gitlink whose worktree entry is a directory.
    await expect(captureRepositoryEvidence(main)).rejects.toThrow('non-regular entry')
  } finally {
    await rm(base, { recursive: true, force: true })
  }
}, 60_000)
