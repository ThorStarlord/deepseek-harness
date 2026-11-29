import { describe, expect, it } from 'vitest'
import {
  readOnlyGitEnvironment, readOnlyGitFilterDrivers, readOnlyGitConfigCountSupported,
} from '../src/read-only-git-environment.ts'

describe('read-only Git subprocess environment', () => {
  it('ignores an empty or non-executing filter listing', () => {
    expect(readOnlyGitFilterDrivers('')).toEqual([])
    expect(readOnlyGitFilterDrivers('filter.demo.smudge\0filter.demo.required\0')).toEqual([])
  })

  it('disables ambient Git configuration and repository selection on Windows', () => {
    expect(readOnlyGitEnvironment('win32')).toEqual({
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: 'NUL',
      GIT_CONFIG: undefined,
      GIT_CONFIG_PARAMETERS: undefined,
      GIT_CONFIG_COUNT: '2',
      GIT_CONFIG_KEY_0: 'core.fsmonitor',
      GIT_CONFIG_VALUE_0: 'false',
      GIT_CONFIG_KEY_1: 'core.hooksPath',
      GIT_CONFIG_VALUE_1: 'NUL',
      GIT_OPTIONAL_LOCKS: '0',
      GIT_TERMINAL_PROMPT: '0',
      GIT_PAGER: 'NUL',
      GIT_DIR: undefined,
      GIT_WORK_TREE: undefined,
      GIT_INDEX_FILE: undefined,
      GIT_COMMON_DIR: undefined,
      GIT_PREFIX: undefined,
      GIT_OBJECT_DIRECTORY: undefined,
      GIT_ALTERNATE_OBJECT_DIRECTORIES: undefined,
      GIT_NO_REPLACE_OBJECTS: '1',
    })
  })

  it('uses the POSIX null device without inheriting process state', () => {
    expect(readOnlyGitEnvironment('linux')).toMatchObject({
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG: undefined,
      GIT_CONFIG_PARAMETERS: undefined,
      GIT_CONFIG_VALUE_1: '/dev/null',
      GIT_PAGER: '/dev/null',
      GIT_DIR: undefined,
      GIT_WORK_TREE: undefined,
      GIT_OBJECT_DIRECTORY: undefined,
      GIT_ALTERNATE_OBJECT_DIRECTORIES: undefined,
      GIT_NO_REPLACE_OBJECTS: '1',
    })
  })

  it('disables configured clean and process helpers without losing filter subsection names', () => {
    const drivers = readOnlyGitFilterDrivers('filter.demo.clean\0filter.some.nested.driver.process\0filter.x=y.clean\0filter.demo.clean\0')
    const env = readOnlyGitEnvironment('linux', drivers)
    const overrides = Array.from({ length: Number(env.GIT_CONFIG_COUNT) }, (_, index) => [
      env[`GIT_CONFIG_KEY_${index}`], env[`GIT_CONFIG_VALUE_${index}`],
    ])

    expect(drivers).toEqual(['demo', 'some.nested.driver', 'x=y'])
    expect(overrides).toEqual([
      ['core.fsmonitor', 'false'],
      ['core.hooksPath', '/dev/null'],
      ['filter.demo.clean', ''],
      ['filter.demo.process', ''],
      ['filter.demo.required', 'false'],
      ['filter.some.nested.driver.clean', ''],
      ['filter.some.nested.driver.process', ''],
      ['filter.some.nested.driver.required', 'false'],
      ['filter.x=y.clean', ''],
      ['filter.x=y.process', ''],
      ['filter.x=y.required', 'false'],
    ])
  })

  it.each(['filter.demo.clean', 'filter.demo.process'])('rejects incomplete filter listings after %s', (key) => {
    expect(() => readOnlyGitFilterDrivers(key)).toThrow('Git filter configuration listing was incomplete')
  })

  it('rejects malformed filter listing keys', () => {
    expect(() => readOnlyGitFilterDrivers('core.fsmonitor\0')).toThrow('Git filter configuration listing contained an invalid key')
    expect(() => readOnlyGitFilterDrivers('filter..clean\0')).toThrow('Git filter configuration listing contained an empty driver')
  })

  it('requires a Git version that honors indexed configuration overrides', () => {
    expect(readOnlyGitConfigCountSupported('git version 2.31.0.windows.1')).toBe(true)
    expect(readOnlyGitConfigCountSupported('git version 2.39.5 (Apple Git-154)')).toBe(true)
    expect(readOnlyGitConfigCountSupported('git version 3.0.0')).toBe(true)
    expect(readOnlyGitConfigCountSupported('git version 2.30.9')).toBe(false)
    expect(readOnlyGitConfigCountSupported('git version 2.31.0garbage')).toBe(false)
    expect(readOnlyGitConfigCountSupported('git version 2.31.0.rc1')).toBe(false)
    expect(readOnlyGitConfigCountSupported('git version 999999999999999999999.31.0')).toBe(false)
    expect(readOnlyGitConfigCountSupported('unknown')).toBe(false)
  })
})
