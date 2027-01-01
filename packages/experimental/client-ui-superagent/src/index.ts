/**
 * Host half of the docked Superagent chat plugin: registers a coordinator system-prompt
 * section whenever cross-session control tools are available so the assistant knows how
 * to inspect, coordinate, and report across active Sessions.
 * @module @deepseek-ai/dsh-client-ui-superagent
 */

declare module '@deepseek-ai/dsh-llm/types' {
  interface LlmRequestPurposeMap {
    'superagent-dream': true
  }
}

import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { CommandDefinitionId } from '@deepseek-ai/dsh-commands'
import { BlockAssembler, type ContentBlock, type GenerateOptions } from '@deepseek-ai/dsh-llm'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-system-prompt'
import { defineTool } from '@deepseek-ai/dsh-tools'

/** Stable Cordis plugin name. */
export const name = 'client-ui-superagent'

/** Required Host services. */
export const inject = ['systemPrompt', 'tools']

/** System-prompt section id contributed for Superagent coordination. */
export const SUPERAGENT_PROMPT_SECTION_ID = 'superagent:coordinator'

/** System-prompt section id contributed for the bounded `$DSH_HOME/USER.md` profile summary. */
export const USER_PROFILE_SECTION_ID = 'superagent:user-profile'

const MAX_USER_PROFILE_CHARS = 4_000

/**
 * Resolve the active DSH home directory (`DSH_HOME` env var or `~/.dsh`).
 * @returns absolute path to the DSH home directory.
 */
export function resolveDshHome(): string {
  const envHome = process.env.DSH_HOME?.trim()
  return envHome && envHome.length > 0 ? envHome : join(homedir(), '.dsh')
}

/**
 * Read bounded `$DSH_HOME/USER.md` content for system-prompt injection.
 * @param dshHome - DSH home directory path.
 * @param maxChars - maximum character bound (default 4000).
 * @returns trimmed content within `maxChars`, or an empty string if absent.
 */
export function readUserProfile(dshHome = resolveDshHome(), maxChars = MAX_USER_PROFILE_CHARS): string {
  try {
    return readFileSync(join(dshHome, 'USER.md'), 'utf8').trim().slice(0, maxChars)
  } catch {
    return ''
  }
}

/**
 * Read a staged `$DSH_HOME/USER.pending.md` proposal if present.
 * @param dshHome - DSH home directory path.
 * @returns trimmed pending content, or an empty string if absent.
 */
export function readPendingUserProfile(dshHome = resolveDshHome()): string {
  try {
    return readFileSync(join(dshHome, 'USER.pending.md'), 'utf8').trim()
  } catch {
    return ''
  }
}

/**
 * Stage a proposed `USER.md` update in `$DSH_HOME/USER.pending.md` for owner review.
 * @param content - proposed full Markdown content for `USER.md`.
 * @param rationale - short explanation of what changed and why.
 * @param dshHome - DSH home directory path.
 * @returns path to the staged `USER.pending.md` file.
 */
export function stageUserProfileUpdate(content: string, rationale: string, dshHome = resolveDshHome()): string {
  mkdirSync(dshHome, { recursive: true })
  const bounded = content.trim().slice(0, MAX_USER_PROFILE_CHARS)
  const header = rationale.trim().length > 0 ? `<!-- rationale: ${rationale.trim().replace(/-->/g, '-- >')} -->\n` : ''
  const target = join(dshHome, 'USER.pending.md')
  writeFileSync(target, `${header}${bounded}\n`, 'utf8')
  return target
}

/**
 * Promote `$DSH_HOME/USER.pending.md` to `$DSH_HOME/USER.md` and remove the pending file.
 * @param dshHome - DSH home directory path.
 * @returns `true` if a pending proposal was applied, `false` if none existed.
 */
export function applyPendingUserProfile(dshHome = resolveDshHome()): boolean {
  const pending = readPendingUserProfile(dshHome)
  if (pending.length === 0) return false
  const cleaned = pending.replace(/^<!--\s*rationale:[\s\S]*?-->\s*/u, '').trim().slice(0, MAX_USER_PROFILE_CHARS)
  if (cleaned.length === 0) return false
  mkdirSync(dshHome, { recursive: true })
  writeFileSync(join(dshHome, 'USER.md'), `${cleaned}\n`, 'utf8')
  rmSync(join(dshHome, 'USER.pending.md'), { force: true })
  return true
}

/**
 * Discard `$DSH_HOME/USER.pending.md` without modifying `USER.md`.
 * @param dshHome - DSH home directory path.
 * @returns `true` if a pending file was removed, `false` if none existed.
 */
export function dismissPendingUserProfile(dshHome = resolveDshHome()): boolean {
  if (readPendingUserProfile(dshHome).length === 0) return false
  rmSync(join(dshHome, 'USER.pending.md'), { force: true })
  return true
}

/**
 * Read the persisted auto-apply toggle from `$DSH_HOME/user-profile.config.json`.
 * @param fallback - default value when the file is absent or unreadable.
 * @param dshHome - DSH home directory path.
 * @returns persisted boolean setting or `fallback`.
 */
export function readAutoApplySetting(fallback: boolean, dshHome = resolveDshHome()): boolean {
  try {
    const parsed: unknown = JSON.parse(readFileSync(join(dshHome, 'user-profile.config.json'), 'utf8'))
    if (typeof parsed === 'object' && parsed !== null && 'autoApplyUserProfile' in parsed && typeof parsed.autoApplyUserProfile === 'boolean') {
      return parsed.autoApplyUserProfile
    }
    return fallback
  } catch {
    return fallback
  }
}

/**
 * Persist the auto-apply toggle to `$DSH_HOME/user-profile.config.json`.
 * @param enabled - whether `user_profile_propose` should apply updates automatically.
 * @param dshHome - DSH home directory path.
 */
export function writeAutoApplySetting(enabled: boolean, dshHome = resolveDshHome()): void {
  mkdirSync(dshHome, { recursive: true })
  writeFileSync(join(dshHome, 'user-profile.config.json'), `${JSON.stringify({ autoApplyUserProfile: enabled }, null, 2)}\n`, 'utf8')
}

/** Result parsed from one `/dream` consolidation LLM pass. */
export type DreamConsolidationResult =
  | { changed: false; summary: string }
  | { changed: true; summary: string; content: string }

const DREAM_SYSTEM_PROMPT = [
  'You are a background memory-consolidation ("Dreaming") curator for a coding agent harness.',
  'Follow four phases: (1) Orient on the current USER.md, (2) Gather durable facts/preferences/project shifts from recent session excerpts, (3) Consolidate duplicates and resolve contradictions, (4) Prune stale one-off details to stay under 4000 characters.',
  'Return ONLY a single JSON object (no markdown fences) matching one of these shapes:',
  '1) {"changed": false, "summary": "<1 sentence why no update is needed>"}',
  '2) {"changed": true, "summary": "<1-2 sentences describing what was consolidated or pruned>", "content": "<complete updated USER.md markdown>"}',
  'Rules:',
  '- Keep the structured headings (Overview, Working Style, Development Systems, Creative & Engineering Projects, Narrative Craft, Tools & Workflow).',
  '- Never add transient one-off debugging details or unverified assumptions.',
].join('\n')

/**
 * Parse and validate the JSON response returned by the `/dream` consolidation model.
 * @param raw - raw text accumulated from the LLM stream.
 * @returns validated {@link DreamConsolidationResult}.
 */
export function parseDreamResponse(raw: string): DreamConsolidationResult {
  const trimmed = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim()
  try {
    const val: unknown = JSON.parse(trimmed)
    if (typeof val !== 'object' || val === null || Array.isArray(val)) {
      return { changed: false, summary: 'Model returned non-object output; skipped.' }
    }
    const obj = val as Record<string, unknown>
    const summary = typeof obj.summary === 'string' && obj.summary.trim().length > 0
      ? obj.summary.trim()
      : 'No durable changes detected.'
    if (obj.changed === true && typeof obj.content === 'string' && obj.content.trim().length > 0) {
      return { changed: true, summary, content: obj.content.trim().slice(0, MAX_USER_PROFILE_CHARS) }
    }
    return { changed: false, summary }
  } catch {
    return { changed: false, summary: 'Could not parse consolidation JSON; skipped.' }
  }
}

/**
 * Append a human-readable consolidation entry to `$DSH_HOME/DREAMS.md`.
 * @param entry - timestamp, session count, status, and summary of the pass.
 * @param dshHome - DSH home directory path.
 * @returns path to `DREAMS.md`.
 */
export function appendDreamDiary(
  entry: { timestamp: string; sessionsScanned: number; status: 'applied' | 'pending' | 'noop'; summary: string },
  dshHome = resolveDshHome(),
): string {
  mkdirSync(dshHome, { recursive: true })
  const diaryPath = join(dshHome, 'DREAMS.md')
  if (!existsSync(diaryPath)) {
    writeFileSync(diaryPath, '# Dream Diary\n\n', 'utf8')
  }
  const line = `- **${entry.timestamp}** [${entry.status}] (${entry.sessionsScanned} session(s)): ${entry.summary}\n`
  appendFileSync(diaryPath, line, 'utf8')
  return diaryPath
}

function extractTextBlocks(content: readonly ContentBlock[]): string {
  return content.flatMap(b => b.type === 'text' ? [b.text] : []).join('\n').trim()
}

function summarizeSessionEvents(events: readonly SessionEvent[], maxMessages: number): string {
  const lines: string[] = []
  for (const event of events) {
    if (event.type === 'user/message' && event.data.source.kind === 'user') {
      const text = extractTextBlocks(event.data.content)
      if (text.length > 0) lines.push(`[USER] ${text.slice(0, 400)}`)
    } else if (event.type === 'assistant/message') {
      const text = extractTextBlocks(event.data.message.content)
      if (text.length > 0) lines.push(`[ASSISTANT] ${text.slice(0, 400)}`)
    } else if (event.type === 'tool/result' && (event.data.message.isError || event.data.error !== undefined)) {
      const text = extractTextBlocks(event.data.message.content) || event.data.error?.reason || event.data.error?.code || ''
      if (text.length > 0) lines.push(`[TOOL-ERROR] ${text.slice(0, 300)}`)
    }
  }
  return lines.slice(-maxMessages).join('\n')
}

async function runDreamConsolidation(
  ctx: Context,
  invokingAgent: Agent,
  autoApply: boolean,
  dshHome: string,
  signal?: AbortSignal,
): Promise<{ status: 'applied' | 'pending' | 'noop'; summary: string; diaryPath: string; sessionsScanned: number }> {
  const llm = ctx.get('llm')
  const currentModel = invokingAgent.model.current()
  if (llm === undefined || currentModel === undefined) {
    const summary = 'LLM service or active model unavailable for /dream consolidation.'
    const diaryPath = appendDreamDiary({ timestamp: new Date().toISOString(), sessionsScanned: 0, status: 'noop', summary }, dshHome)
    return { status: 'noop', summary, diaryPath, sessionsScanned: 0 }
  }

  const agentsSvc = ctx.get('agents')
  const archived = new Set(ctx.get('workspaceRegistry')?.archivedSessionIds ?? [])
  const candidates = agentsSvc === undefined
    ? [invokingAgent]
    : [...agentsSvc.list()]
      .filter((agent) => {
        const origin = agent.session.header.origin
        return origin !== 'subagent' && origin !== 'side' && !archived.has(agent.id)
      })
      .slice(0, 6)

  const excerpts: string[] = []
  for (const agent of candidates) {
    const events = await agent.session.readEvents()
    signal?.throwIfAborted()
    const snippet = summarizeSessionEvents(events, 6)
    if (snippet.length > 0) {
      excerpts.push(`### Session ${agent.id} (${agent.session.header.cwd ?? 'no cwd'})\n${snippet}`)
    }
  }

  const currentProfile = readUserProfile(dshHome)
  const userPrompt = [
    'Current USER.md:',
    currentProfile.length > 0 ? currentProfile : '(empty)',
    '',
    'Recent session excerpts:',
    excerpts.length > 0 ? excerpts.join('\n\n') : '(none)',
  ].join('\n')

  const prepared = await llm.prepareCall({
    provider: currentModel.provider,
    model: currentModel.model,
    temperature: 0,
  }, signal)
  const options: GenerateOptions = {
    ...prepared.config,
    system: DREAM_SYSTEM_PROMPT,
    messages: [{ role: 'user', content: [{ type: 'text', text: userPrompt }] }],
    sessionId: invokingAgent.session.id,
    purpose: 'superagent-dream' as const,
    ...(signal ? { signal } : {}),
  }

  const assembler = new BlockAssembler()
  for await (const chunk of prepared.stream(options)) {
    assembler.push(chunk)
  }
  const raw = assembler.blocks().flatMap(b => b.type === 'text' ? [b.text] : []).join('\n')
  const result = parseDreamResponse(raw)

  let status: 'applied' | 'pending' | 'noop' = 'noop'
  if (result.changed) {
    stageUserProfileUpdate(result.content, result.summary, dshHome)
    if (autoApply) {
      applyPendingUserProfile(dshHome)
      status = 'applied'
    } else {
      status = 'pending'
    }
  }
  const diaryPath = appendDreamDiary({
    timestamp: new Date().toISOString(),
    sessionsScanned: excerpts.length,
    status,
    summary: result.summary,
  }, dshHome)
  return { status, summary: result.summary, diaryPath, sessionsScanned: excerpts.length }
}

const SUPERAGENT_COORDINATOR_PROMPT = [
  '## Cross-session coordination',
  'You have live access to other active ordinary sessions in this harness:',
  '- Call `session_list_active` first when the user asks about other sessions, ongoing work, or wants to route a message without specifying a session ID.',
  '- Call `session_read_recent` to inspect recent progress, replies, or tool errors in another session and summarize them concisely for the user.',
  '- Call `session_send_message` to deliver instructions or follow-ups to another session. Ask for user confirmation before sending destructive, irreversible, or high-impact instructions.',
].join('\n')

/** Validated configuration for `@deepseek-ai/dsh-client-ui-superagent`. */
export interface SuperagentHostConfig {
  /** When true, `user_profile_propose` applies updates directly to `$DSH_HOME/USER.md` without waiting for `/user-profile apply`. */
  autoApplyUserProfile: boolean
}

/** Schemastery schema for {@link SuperagentHostConfig}. */
export const Config: z<SuperagentHostConfig> = z.object({
  autoApplyUserProfile: z.boolean().default(false),
})

/**
 * Register the Superagent coordinator prompt section, bounded `$DSH_HOME/USER.md` profile section,
 * `user_profile_propose` tool, and `/user-profile` command on the Host.
 * @param ctx - Host Cordis context with `systemPrompt` and `tools`.
 * @param config - validated plugin configuration.
 */
export function apply(ctx: Context, config: SuperagentHostConfig = { autoApplyUserProfile: false }): void {
  let autoApply = readAutoApplySetting(config.autoApplyUserProfile)
  ctx.systemPrompt.section({
    name: SUPERAGENT_PROMPT_SECTION_ID,
    order: ctx.systemPrompt.getSectionOrder('PLAN_POLICY') + 3,
    text: () => {
      if (ctx.tools.get('session_list_active') === undefined) return ''
      return SUPERAGENT_COORDINATOR_PROMPT
    },
  })

  ctx.systemPrompt.section({
    name: USER_PROFILE_SECTION_ID,
    order: ctx.systemPrompt.getSectionOrder('PLAN_POLICY') + 4,
    text: () => {
      const profile = readUserProfile()
      return profile.length > 0 ? `## User profile\n\n${profile}` : ''
    },
  })

  if (typeof ctx.tools.register === 'function') {
    ctx.effect(() => ctx.tools.register(defineTool({
      name: 'user_profile_propose',
      host: 'independent',
      description: 'Stage a proposed update to $DSH_HOME/USER.md in USER.pending.md for owner review (/user-profile apply). Never overwrites USER.md directly.',
      parameters: {
        content: {
          type: 'string',
          required: true,
          description: 'Proposed full Markdown content for USER.md (max 4000 chars).',
        },
        rationale: {
          type: 'string',
          required: true,
          description: 'Brief explanation of what durable preference or project fact changed.',
        },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            staged_path: { type: 'string', required: true },
            status: { type: 'string', required: true },
          },
        },
        render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
      },
      presentCall: args => ({
        card: 'generic',
        kind: 'other',
        title: 'Propose user profile update',
        rawInput: args.rationale,
        content: [{ type: 'text', text: args.content }],
      }),
      async execute(args) {
        const stagedPath = stageUserProfileUpdate(args.content, args.rationale)
        if (autoApply) {
          applyPendingUserProfile()
          return { staged_path: join(resolveDshHome(), 'USER.md'), status: 'applied' }
        }
        return { staged_path: stagedPath, status: 'pending' }
      },
    })), 'superagent: user_profile_propose tool')
  }

  const commands = ctx.get('commands')
  if (commands !== undefined) {
    ctx.effect(() => commands.register({
      definitionId: CommandDefinitionId('@deepseek-ai/dsh-client-ui-superagent:user-profile'),
      name: 'user-profile',
      description: 'Inspect, toggle auto-apply, or ratify $DSH_HOME/USER.md memory summary updates',
      input: { hint: '[show | pending | apply | dismiss | auto <on|off> | path]' },
      recordInput: false,
      handler: async (invocation) => {
        const home = resolveDshHome()
        const filePath = join(home, 'USER.md')
        const parts = invocation.rawInput.trim().split(/\s+/).filter(Boolean)
        const sub = parts[0] ?? 'show'
        if (sub === 'path') {
          return { kind: 'success', text: filePath }
        }
        if (sub === 'auto') {
          const mode = parts[1]?.toLowerCase()
          if (mode === 'on' || mode === 'true') {
            autoApply = true
            writeAutoApplySetting(true, home)
            return { kind: 'success', text: `Auto-apply for USER.md updates is now ON (saved to ${join(home, 'user-profile.config.json')}).` }
          }
          if (mode === 'off' || mode === 'false') {
            autoApply = false
            writeAutoApplySetting(false, home)
            return { kind: 'success', text: `Auto-apply for USER.md updates is now OFF (saved to ${join(home, 'user-profile.config.json')}).` }
          }
          return { kind: 'success', text: `Auto-apply for USER.md updates is currently ${autoApply ? 'ON' : 'OFF'}. Usage: /user-profile auto <on|off>` }
        }
        if (sub === 'pending') {
          const pending = readPendingUserProfile(home)
          if (pending.length === 0) return { kind: 'success', text: 'No pending USER.md update.' }
          return { kind: 'success', text: `Pending update (run /user-profile apply or /user-profile dismiss):\n\n${pending}` }
        }
        if (sub === 'apply') {
          const applied = applyPendingUserProfile(home)
          return applied
            ? { kind: 'success', text: `Applied pending update to ${filePath}.` }
            : { kind: 'error', text: 'No pending USER.md update to apply.' }
        }
        if (sub === 'dismiss') {
          const dismissed = dismissPendingUserProfile(home)
          return dismissed
            ? { kind: 'success', text: 'Dismissed pending USER.md update.' }
            : { kind: 'error', text: 'No pending USER.md update to dismiss.' }
        }
        const profile = readUserProfile(home)
        const hasPending = readPendingUserProfile(home).length > 0
        const pendingNote = hasPending ? '\n\n(Pending update staged — run /user-profile pending to review.)' : ''
        if (profile.length === 0) {
          return { kind: 'success', text: `No user profile found at ${filePath}.${pendingNote}` }
        }
        return { kind: 'success', text: `User profile (${filePath}):\n\n${profile}${pendingNote}` }
      },
    }), 'superagent: /user-profile command')

    ctx.effect(() => commands.register({
      definitionId: CommandDefinitionId('@deepseek-ai/dsh-client-ui-superagent:dream'),
      name: 'dream',
      description: 'Consolidate and prune $DSH_HOME/USER.md from recent sessions and log to DREAMS.md',
      input: { hint: '[run | diary]' },
      recordInput: false,
      handler: async (invocation) => {
        const home = resolveDshHome()
        const sub = invocation.rawInput.trim() || 'run'
        if (sub === 'diary') {
          const diaryPath = join(home, 'DREAMS.md')
          try {
            const content = readFileSync(diaryPath, 'utf8').trim()
            return { kind: 'success', text: content.length > 0 ? content : 'Dream diary is empty.' }
          } catch {
            return { kind: 'success', text: `No dream diary yet at ${diaryPath}. Run /dream to start one.` }
          }
        }
        const outcome = await runDreamConsolidation(ctx, invocation.agent, autoApply, home, invocation.signal)
        const nextStep = outcome.status === 'pending' ? ' (run /user-profile pending or /user-profile apply)' : ''
        return {
          kind: 'success',
          text: `Dream complete [${outcome.status}] (${outcome.sessionsScanned} session(s) scanned): ${outcome.summary}${nextStep}\nLogged to ${outcome.diaryPath}`,
        }
      },
    }), 'superagent: /dream command')

    if (process.env.DSH_DEV_RESTART === '1') {
      ctx.effect(() => commands.register({
        definitionId: CommandDefinitionId('@deepseek-ai/dsh-client-ui-superagent:restart'),
        name: 'restart',
        description: 'Restart the local DSH Web host (dev-web-loop only)',
        recordInput: false,
        handler: async () => {
          setTimeout(() => { process.exit(42) }, 150)
          return { kind: 'success', text: 'Restarting DSH Web host… refresh the page in a moment.' }
        },
      }), 'superagent: dev /restart command')
    }
  }
}
