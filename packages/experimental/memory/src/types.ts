/** One transparent, workspace-scoped memory entry stored in `.agents/memory.md`. */
export interface MemoryEntry {
  /** Stable kebab-case identifier. */
  id: string
  /** Optional lowercase tags for lexical recall weighting. */
  tags: string[]
  /** ISO-8601 UTC timestamp of the last update. */
  updatedAt: string
  /** Originating session id when recorded from a session. */
  sessionId?: string
  /** Concise memory text. */
  content: string
}

/** Scored lexical recall match returned by {@link searchEntries}. */
export interface MemoryRecallMatch {
  /** Matched memory entry. */
  entry: MemoryEntry
  /** Deterministic positive lexical relevance score. */
  score: number
}

/** Deterministic status summary for what the last prefetch injected. */
export interface RecallStatus {
  /** Number of entries injected. */
  count: number
  /** Ids of the injected entries. */
  ids: string[]
}

/** Validated configuration for `@deepseek-ai/dsh-memory`. */
export interface MemoryConfig {
  /** Workspace-relative path to the Markdown memory file. */
  memoryFile: string
  /** Whether to automatically prefetch relevant memories on `agent/pre-step`. */
  prefetchEnabled: boolean
  /** Maximum entries injected by one automatic prefetch. */
  maxPrefetchItems: number
  /** Maximum total characters injected by one automatic prefetch. */
  maxPrefetchChars: number
  /** Maximum total entries retained in `.agents/memory.md`. */
  maxEntries: number
}
