/**
 * Environment for fixed, read-only Git subprocesses.
 * @module @deepseek-ai/dsh-subprocess/read-only-git-environment
 */

/**
 * Build Git settings that ignore ambient configuration, repository-selection state, and configured content filters.
 * Callers still own the Git command allowlist, sandbox policy, output bounds, and process lifecycle.
 * @param platform - Host platform used to select the null device.
 * @param filterDrivers - Driver names from a bounded `git config --null --name-only --get-regexp '^filter\\.'`
 * query in the selected repository. A filter configured after that query can still run; this environment
 * does not isolate Git from concurrent repository configuration writers.
 * @returns A fresh environment with configured clean/process filters and ambient Git selectors disabled.
 */
export function readOnlyGitEnvironment(
  platform: NodeJS.Platform,
  filterDrivers: readonly string[] = [],
): Record<string, string | undefined> {
  const nullDevice = platform === 'win32' ? 'NUL' : '/dev/null'
  const overrides: [string, string][] = [
    ['core.fsmonitor', 'false'],
    ['core.hooksPath', nullDevice],
  ]
  for (const driver of new Set(filterDrivers)) {
    overrides.push(
      [`filter.${driver}.clean`, ''],
      [`filter.${driver}.process`, ''],
      [`filter.${driver}.required`, 'false'],
    )
  }
  return {
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: nullDevice,
    GIT_CONFIG: undefined,
    GIT_CONFIG_PARAMETERS: undefined,
    GIT_CONFIG_COUNT: String(overrides.length),
    ...Object.fromEntries(overrides.flatMap(([key, value], index) => [
      [`GIT_CONFIG_KEY_${index}`, key], [`GIT_CONFIG_VALUE_${index}`, value],
    ])),
    GIT_OPTIONAL_LOCKS: '0',
    GIT_TERMINAL_PROMPT: '0',
    GIT_PAGER: nullDevice,
    GIT_DIR: undefined,
    GIT_WORK_TREE: undefined,
    GIT_INDEX_FILE: undefined,
    GIT_COMMON_DIR: undefined,
    GIT_PREFIX: undefined,
    GIT_OBJECT_DIRECTORY: undefined,
    GIT_ALTERNATE_OBJECT_DIRECTORIES: undefined,
    GIT_NO_REPLACE_OBJECTS: '1',
  }
}

/** Parse a NUL-delimited Git configuration-name listing into filter driver names.
 * @param output - Complete output from the fixed `git config` filter-name query.
 * @returns Unique drivers with a configured clean or process helper.
 * @throws when the query output is not a complete NUL-delimited filter listing.
 */
export function readOnlyGitFilterDrivers(output: string): string[] {
  if (output.length === 0) return []
  if (!output.endsWith('\0')) throw new Error('Git filter configuration listing was incomplete')
  const drivers = new Set<string>()
  for (const key of output.slice(0, -1).split('\0')) {
    if (!key.startsWith('filter.')) throw new Error('Git filter configuration listing contained an invalid key')
    const separator = key.lastIndexOf('.')
    const kind = key.slice(separator + 1)
    if (kind !== 'clean' && kind !== 'process') continue
    const driver = key.slice('filter.'.length, separator)
    if (driver.length === 0) throw new Error('Git filter configuration listing contained an empty driver')
    drivers.add(driver)
  }
  return [...drivers]
}

/** Whether a Git version accepts indexed command-line configuration environment entries.
 * @param output - Complete output from `git version`.
 * @returns Whether the version is Git 2.31.0 or newer.
 */
export function readOnlyGitConfigCountSupported(output: string): boolean {
  const match = /^git version (\d+)\.(\d+)\.(\d+)(?:\.windows\.\d+|\s+\([^)]+\))?$/iu.exec(output.trim())
  if (match === null) return false
  const major = Number(match[1])
  const minor = Number(match[2])
  const patch = Number(match[3])
  if (![major, minor, patch].every(Number.isSafeInteger)) return false
  return major > 2 || major === 2 && minor >= 31
}
