import type { ScheduleTiming } from '@deepseek-ai/dsh-schedule'

/** Recurring timing accepted by the Schedule service and supported by hook rules. */
export type HookScheduleTiming = Extract<
  ScheduleTiming,
  { kind: 'every' | 'daily' | 'weekly' | 'cron' }
>

/** Supported Cordis lifecycle events that a declarative hook can bind to. */
export type HookEventName =
  | 'agent/pre-step'
  | 'tools/post-execute'
  | 'agent/turn-stopping'
  | 'schedule'

/** Declarative match criteria evaluated when an event fires. */
export interface HookMatcher {
  /** Tool name or list of tool names (`tools/post-execute`). */
  tool?: readonly string[]
  /** Workspace-relative path prefix matched against tool arguments (`tools/post-execute`). */
  pathPrefix?: string
  /** Whether the tool call succeeded (`tools/post-execute`). */
  succeeded?: boolean
  /** Minimum number of prior failed tool calls in the current turn (`tools/post-execute`). */
  minPriorFailuresInTurn?: number
  /** Compiled regular expression matched against the latest user message (`agent/pre-step` / `agent/turn-stopping`). */
  userMessagePattern?: RegExp
  /** Original regex source string for diagnostics and `/hooks list`. */
  userMessagePatternSource?: string
}

/** Action executed when a hook rule matches. */
export type HookAction =
  | { type: 'inject-skill'; skill: string }
  | { type: 'capture-docs'; trigger?: string }

/** Validated declarative hook rule loaded from `.agents/hooks.yml`. */
export interface HookRule {
  /** Unique rule identifier. */
  id: string
  /** Whether the rule is active. */
  enabled: boolean
  /** Lifecycle event that triggers this rule. */
  on: HookEventName
  /** Recurring timing for an `on: schedule` rule. */
  schedule?: HookScheduleTiming
  /** Match criteria. */
  match: HookMatcher
  /** Fire at most once per turn per session (default `true`). */
  oncePerTurn: boolean
  /** Fire at most once per session (default `false`). */
  oncePerSession: boolean
  /** Optional minimum milliseconds between firings for the same session and rule. */
  cooldownMs?: number
  /** Whether subagent sessions are eligible (default `false`). */
  includeSubagents: boolean
  /** Action to execute when matched. */
  action: HookAction
}

/** Runtime event context passed to {@link matchesHookRule}. */
export interface HookEventContext {
  /** Lifecycle event being evaluated. */
  event: HookEventName
  /** Rule selected by a scheduled delivery marker. */
  scheduleRuleId?: string
  /** Tool name when `event === 'tools/post-execute'`. */
  toolName?: string
  /** Candidate file paths extracted from tool arguments. */
  toolPaths?: readonly string[]
  /** Whether the tool call succeeded. */
  succeeded?: boolean
  /** Number of prior failed tool calls in the current turn. */
  priorFailuresInTurn?: number
  /** Latest human-authored user message text in the session. */
  latestUserMessage?: string
}

/** Validated configuration for `@deepseek-ai/dsh-hooks`. */
export interface HooksConfig {
  /** Workspace-relative path to the YAML hooks file. */
  hooksFile: string
  /** Maximum total hook actions allowed to fire in a single turn. */
  maxHooksPerTurn: number
  /** Master switch to enable or disable hook evaluation. */
  enabled: boolean
}
