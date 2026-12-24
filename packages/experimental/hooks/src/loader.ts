import { readFile } from 'node:fs/promises'
import { isAbsolute, relative, resolve } from 'node:path'
import { parse as parseYaml } from 'yaml'
import type { HookAction, HookEventName, HookMatcher, HookRule } from './types.ts'

const VALID_EVENTS = new Set<HookEventName>([
  'agent/pre-step',
  'tools/post-execute',
  'agent/turn-stopping',
])

const SAFE_ID_PATTERN = /^[a-z0-9][a-z0-9-_]*$/i

/**
 * Resolve a workspace-relative path and reject any path that escapes `workspaceRoot`.
 * @param workspaceRoot - absolute workspace directory.
 * @param relPath - relative path inside the workspace.
 * @returns normalized absolute path inside `workspaceRoot`.
 */
export function resolveWithinWorkspace(workspaceRoot: string, relPath: string): string {
  if (relPath.trim().length === 0 || isAbsolute(relPath)) {
    throw new Error(`Expected a non-empty workspace-relative path, got "${relPath}"`)
  }
  const root = resolve(workspaceRoot)
  const resolved = resolve(root, relPath)
  const rel = relative(root, resolved)
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) {
    throw new Error(`Path "${relPath}" escapes workspace root`)
  }
  return resolved
}

function asRecord(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`Expected an object for ${label}`)
  }
  return value as Record<string, unknown>
}

function isUnknownArray(value: unknown): value is readonly unknown[] {
  return Array.isArray(value)
}

function parseMatcher(raw: unknown, ruleId: string): HookMatcher {
  if (raw === undefined) return {}
  const obj = asRecord(raw, `hook "${ruleId}".match`)
  const matcher: HookMatcher = {}

  if (obj.tool !== undefined) {
    const rawTools = obj.tool
    if (typeof rawTools === 'string' && rawTools.trim().length > 0) {
      matcher.tool = [rawTools.trim()]
    } else if (isUnknownArray(rawTools) && rawTools.every(tool => typeof tool === 'string' && tool.trim().length > 0)) {
      matcher.tool = rawTools.flatMap(tool => typeof tool === 'string' ? [tool.trim()] : [])
    } else {
      throw new Error(`hook "${ruleId}".match.tool must be a non-empty string or string[]`)
    }
  }

  if (obj.pathPrefix !== undefined) {
    if (typeof obj.pathPrefix !== 'string' || obj.pathPrefix.trim().length === 0) {
      throw new Error(`hook "${ruleId}".match.pathPrefix must be a non-empty string`)
    }
    matcher.pathPrefix = obj.pathPrefix.trim().replace(/\\/g, '/')
  }

  if (obj.succeeded !== undefined) {
    if (typeof obj.succeeded !== 'boolean') {
      throw new Error(`hook "${ruleId}".match.succeeded must be a boolean`)
    }
    matcher.succeeded = obj.succeeded
  }

  if (obj.minPriorFailuresInTurn !== undefined) {
    if (
      typeof obj.minPriorFailuresInTurn !== 'number'
      || !Number.isSafeInteger(obj.minPriorFailuresInTurn)
      || obj.minPriorFailuresInTurn < 1
    ) {
      throw new Error(`hook "${ruleId}".match.minPriorFailuresInTurn must be a positive integer`)
    }
    matcher.minPriorFailuresInTurn = obj.minPriorFailuresInTurn
  }

  if (obj.userMessagePattern !== undefined) {
    if (typeof obj.userMessagePattern !== 'string' || obj.userMessagePattern.trim().length === 0) {
      throw new Error(`hook "${ruleId}".match.userMessagePattern must be a non-empty string`)
    }
    try {
      matcher.userMessagePattern = new RegExp(obj.userMessagePattern, 'i')
      matcher.userMessagePatternSource = obj.userMessagePattern
    } catch (error) {
      throw new Error(`hook "${ruleId}".match.userMessagePattern is invalid regex: ${String(error)}`)
    }
  }

  return matcher
}

function parseAction(raw: unknown, ruleId: string): HookAction {
  const obj = asRecord(raw, `hook "${ruleId}".action`)
  if (obj.type === 'inject-skill') {
    if (typeof obj.skill !== 'string' || obj.skill.trim().length === 0) {
      throw new Error(`hook "${ruleId}".action.skill must be a non-empty string`)
    }
    return { type: 'inject-skill', skill: obj.skill.trim() }
  }
  if (obj.type === 'capture-docs') {
    if (obj.trigger !== undefined) {
      if (typeof obj.trigger !== 'string' || obj.trigger.trim().length === 0) {
        throw new Error(`hook "${ruleId}".action.trigger must be a non-empty string`)
      }
      return { type: 'capture-docs', trigger: obj.trigger.trim() }
    }
    return { type: 'capture-docs' }
  }
  throw new Error(`hook "${ruleId}".action.type must be "inject-skill" or "capture-docs"`)
}

/**
 * Validate a parsed `.agents/hooks.yml` object into normalized {@link HookRule} entries.
 * @param raw - parsed YAML root value.
 * @returns validated list of hook rules.
 */
export function parseHooksDocument(raw: unknown): HookRule[] {
  const doc = asRecord(raw, 'hooks document')
  if (doc.version !== 1) {
    throw new Error(`Unsupported hooks file version: ${String(doc.version)} (expected 1)`)
  }
  if (doc.hooks === undefined) return []
  if (!Array.isArray(doc.hooks)) {
    throw new Error('Expected "hooks" to be an array')
  }

  const seenIds = new Set<string>()
  const rules: HookRule[] = []
  for (let i = 0; i < doc.hooks.length; i += 1) {
    const entry = asRecord(doc.hooks[i], `hooks[${i}]`)
    const id = entry.id
    if (typeof id !== 'string' || !SAFE_ID_PATTERN.test(id)) {
      throw new Error(`hooks[${i}].id must be a non-empty alphanumeric/kebab identifier`)
    }
    if (seenIds.has(id)) {
      throw new Error(`Duplicate hook id "${id}"`)
    }
    seenIds.add(id)

    const on = entry.on
    if (typeof on !== 'string' || !VALID_EVENTS.has(on as HookEventName)) {
      throw new Error(`hook "${id}".on must be one of: ${[...VALID_EVENTS].join(', ')}`)
    }

    const enabled = entry.enabled === undefined ? true : Boolean(entry.enabled)
    const oncePerTurn = entry.oncePerTurn === undefined ? true : Boolean(entry.oncePerTurn)
    const oncePerSession = entry.oncePerSession === undefined ? false : Boolean(entry.oncePerSession)
    const includeSubagents = entry.includeSubagents === undefined ? false : Boolean(entry.includeSubagents)

    let cooldownMs: number | undefined
    if (entry.cooldownMs !== undefined) {
      if (typeof entry.cooldownMs !== 'number' || !Number.isFinite(entry.cooldownMs) || entry.cooldownMs < 0) {
        throw new Error(`hook "${id}".cooldownMs must be a non-negative number`)
      }
      cooldownMs = entry.cooldownMs
    }

    rules.push({
      id,
      enabled,
      on: on as HookEventName,
      match: parseMatcher(entry.match, id),
      oncePerTurn,
      oncePerSession,
      ...(cooldownMs === undefined ? {} : { cooldownMs }),
      includeSubagents,
      action: parseAction(entry.action, id),
    })
  }

  return rules
}

/**
 * Load and validate hook rules from `<workspaceRoot>/<hooksFile>`.
 * Missing files (`ENOENT`) return an empty rule list; malformed files throw.
 * @param workspaceRoot - absolute workspace directory.
 * @param hooksFile - workspace-relative path (e.g. `.agents/hooks.yml`).
 * @returns validated hook rules.
 */
export async function loadHooksFile(workspaceRoot: string, hooksFile: string): Promise<HookRule[]> {
  const filePath = resolveWithinWorkspace(workspaceRoot, hooksFile)
  let raw: string
  try {
    raw = await readFile(filePath, 'utf8')
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
  const parsed: unknown = parseYaml(raw)
  return parseHooksDocument(parsed)
}
