import type { ConfigureCall } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'

/** Target artifact category for a staged continuous-docs proposal. */
export type ProposalKind = 'doc-rule' | 'skill'

/** Signal that caused a proposal to be drafted. */
export type ProposalTrigger = 'user-correction' | 'manual' | 'tool-recovery' | 'session-failure'

/** Lifecycle state recorded in a staged proposal file. */
export type ProposalStatus = 'pending'

/** Structured documentation or skill proposal staged in `.agents/inbox/`. */
export interface DocProposal {
  /** Unique filename stem (e.g. `2026-12-23-use-build-artifacts`). */
  id: string
  /** Whether the proposal updates documentation or creates/updates a skill. */
  kind: ProposalKind
  /** Workspace-relative path of the target file (e.g. `AGENTS.md` or `.agents/skills/foo/SKILL.md`). */
  target: string
  /** Originating session identifier. */
  sessionId: SessionId
  /** Signal that triggered this proposal. */
  trigger: ProposalTrigger
  /** Current staging status. */
  status: ProposalStatus
  /** Concise explanation of why the change is needed. */
  rationale: string
  /** Proposed Markdown content to append (for `doc-rule`) or write (for `skill`). */
  content: string
}

/** Compact conversation turn slice passed to the correction and failure extractor. */
export interface TurnExcerptMessage {
  /** Message author or failure diagnostic role. */
  role: 'user' | 'assistant' | 'tool-error' | 'turn-error'
  /** Plain text content extracted from the session event. */
  text: string
}

/** Input passed to the LLM extractor to decide whether to stage a proposal. */
export interface ExtractionInput {
  /** Originating session identifier. */
  sessionId: SessionId
  /** Recent messages ending with the turn being evaluated. */
  messages: readonly TurnExcerptMessage[]
  /** Existing skill names from `ctx.skills` to help avoid duplicates. */
  existingSkills: readonly string[]
  /** Bounded workspace-root `AGENTS.md` and optional `AGENTS.local.md` content, or an empty string when both are absent. */
  existingDocContent: string
  /** Signal that initiated extraction. */
  trigger: ProposalTrigger
  /** Provider to use for extraction. */
  provider?: string
  /** Model to use for extraction. */
  model?: string
  /** Reasoning-effort and model control selection returned by auxiliary-model routing. */
  configure?: ConfigureCall
  /** Cancellation signal for the extraction request. */
  signal?: AbortSignal
}

/** Validated outcome of one extraction pass. */
export type ExtractionResult =
  | { shouldSuggest: false }
  | {
    shouldSuggest: true
    kind: ProposalKind
    target: string
    slug: string
    rationale: string
    content: string
  }

/** Validated configuration for `@deepseek-ai/dsh-continuous-docs`. */
export interface ContinuousDocsConfig {
  /** Workspace-relative staging directory for pending proposals. */
  inboxDir: string
  /** Optional explicit LLM provider override; auxiliary-model routing is used only when this and `model` are unset. */
  provider?: string
  /** Optional explicit LLM model override; auxiliary-model routing is used only when this and `provider` are unset. */
  model?: string
  /** Maximum recent user/assistant messages included in the extraction prompt. */
  maxExcerptMessages: number
  /** Maximum characters retained per excerpt message. */
  maxMessageChars: number
  /** Maximum characters of workspace-root `AGENTS.md` and `AGENTS.local.md` included in the extraction prompt. */
  maxDocChars: number
  /** Whether to automatically inspect turns on `agent/turn-stopping`. */
  autoCapture: boolean
}
