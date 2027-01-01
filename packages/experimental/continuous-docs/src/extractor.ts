declare module '@deepseek-ai/dsh-llm/types' {
  interface LlmRequestPurposeMap {
    'continuous-docs-extract': true
  }
}

import type { Context } from '@deepseek-ai/cordis'
import { BlockAssembler } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions } from '@deepseek-ai/dsh-llm'
import type { ExtractionInput, ExtractionResult, TurnExcerptMessage } from './types.ts'
import { isAllowedProposalTarget, sanitizeSlug } from './inbox.ts'

const CORRECTION_HINT_PATTERN = new RegExp([
  String.raw`\b(?:no(?=\s*[,:;.!?])|nope|don'?t|do not|never|instead|wrong|mistake|actually|remember`,
  String.raw`|always use|prefer|stop doing|should have|not like that)\b`,
].join(''), 'i')

const EXTRACTOR_SYSTEM_PROMPT = [
  'You are a continuous-documentation analyzer for a coding agent harness.',
  'Inspect the conversation excerpt (including any TOOL-ERROR or TURN-ERROR diagnostics) and decide whether:',
  '- the user corrected a mistake, stated a durable repo convention, or taught a reusable multi-step workflow, OR',
  '- a failed tool call, verification failure, or errored turn revealed a durable project invariant, command requirement, or recovery workflow.',
  'Return ONLY a single JSON object (no markdown fences) matching one of these shapes:',
  '1) {"shouldSuggest": false}',
  '2) {"shouldSuggest": true, "kind": "doc-rule" | "skill", "target": "<workspace-relative-path>", "slug": "<kebab-case-slug>", "rationale": "<1-2 sentences>", "content": "<markdown to append or full SKILL.md>"}',
  'Rules:',
  '- Choose "doc-rule" (target: "AGENTS.md" or a package-local AGENTS.md) for concise invariants, commands, or conventions.',
  '- Choose "skill" (target: ".agents/skills/<slug>/SKILL.md") for reusable multi-step workflows; include YAML frontmatter with name and description.',
  '- Return {"shouldSuggest": false} for one-off task instructions, typos, transient network/timeout errors, or anything already covered by the existing instruction content or skills.',
  '- Record only the correction or workflow the user explicitly stated, or the concrete failure lesson evidenced in TOOL-ERROR / TURN-ERROR diagnostics; do not add unrequested extra guidance, examples, or adjacent rules.',
].join('\n')

/**
 * Cheap local pre-filter to avoid calling the LLM on turns that cannot contain a user correction.
 * Requires at least one prior assistant message followed by a user message with correction cues.
 * @param messages - chronological excerpt messages.
 * @returns `true` when the excerpt is worth sending to the LLM extractor.
 */
export function hasUserCorrectionCandidate(messages: readonly TurnExcerptMessage[]): boolean {
  let seenAssistant = false
  for (const msg of messages) {
    if (msg.role === 'assistant') {
      seenAssistant = true
      continue
    }
    if (msg.role === 'user' && seenAssistant && CORRECTION_HINT_PATTERN.test(msg.text)) {
      return true
    }
  }
  return false
}

/**
 * Cheap local pre-filter to detect whether an excerpt contains failed tool calls or turn errors.
 * @param messages - chronological excerpt messages.
 * @returns `true` when at least one failure diagnostic is present.
 */
export function hasFailureCandidate(messages: readonly TurnExcerptMessage[]): boolean {
  return messages.some(msg => msg.role === 'tool-error' || msg.role === 'turn-error')
}

/**
 * Parse and validate the raw JSON text returned by the extraction model.
 * @param raw - raw text accumulated from the LLM stream.
 * @returns validated {@link ExtractionResult}; falls back to `{ shouldSuggest: false }` on invalid output.
 */
export function parseExtractionResponse(raw: string): ExtractionResult {
  const trimmed = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim()
  let parsed: Record<string, unknown>
  try {
    const value: unknown = JSON.parse(trimmed)
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      return { shouldSuggest: false }
    }
    parsed = value as Record<string, unknown>
  } catch {
    // Malformed model JSON is treated as no suggestion rather than crashing the turn.
    return { shouldSuggest: false }
  }

  if (parsed.shouldSuggest !== true) {
    return { shouldSuggest: false }
  }

  const kind = parsed.kind
  const target = parsed.target
  const slug = parsed.slug
  const rationale = parsed.rationale
  const content = parsed.content

  if (kind !== 'doc-rule' && kind !== 'skill') return { shouldSuggest: false }
  if (typeof target !== 'string' || target.trim().length === 0) return { shouldSuggest: false }
  if (!isAllowedProposalTarget(kind, target.trim())) return { shouldSuggest: false }
  if (typeof slug !== 'string' || slug.trim().length === 0) return { shouldSuggest: false }
  if (typeof rationale !== 'string' || rationale.trim().length === 0) return { shouldSuggest: false }
  if (typeof content !== 'string' || content.trim().length === 0) return { shouldSuggest: false }

  return {
    shouldSuggest: true,
    kind,
    target: target.trim(),
    slug: sanitizeSlug(slug),
    rationale: rationale.trim(),
    content: content.trim(),
  }
}

/**
 * Run the LLM extractor on a turn excerpt through a prepared `ctx.llm` call without mutating the session log.
 * @param ctx - Cordis context providing `ctx.llm`.
 * @param input - excerpt messages, existing docs/skills metadata, and model routing.
 * @returns validated extraction result.
 */
export async function extractProposal(
  ctx: Context,
  input: ExtractionInput,
): Promise<ExtractionResult> {
  if (!input.provider || !input.model) {
    return { shouldSuggest: false }
  }

  const excerptText = input.messages
    .map(m => `[${m.role.toUpperCase()}]\n${m.text}`)
    .join('\n\n')

  const userPrompt = [
    `Trigger: ${input.trigger}`,
    `Existing skills: ${input.existingSkills.length > 0 ? input.existingSkills.join(', ') : '(none)'}`,
    'Existing workspace instructions (AGENTS.md and AGENTS.local.md when present; bounded; may be truncated):',
    input.existingDocContent.length > 0 ? input.existingDocContent : '(not present)',
    '',
    'Conversation excerpt:',
    excerptText,
  ].join('\n')

  const messages: GenerateOptions['messages'] = [{
    role: 'user',
    content: [{ type: 'text', text: userPrompt }],
  }]
  const prepared = await ctx.llm.prepareCall({
    provider: input.provider,
    model: input.model,
    temperature: 0,
  }, input.signal, input.configure)
  const options: GenerateOptions = {
    ...prepared.config,
    system: EXTRACTOR_SYSTEM_PROMPT,
    messages,
    sessionId: input.sessionId,
    purpose: 'continuous-docs-extract' as const,
    ...(input.signal ? { signal: input.signal } : {}),
  }

  const assembler = new BlockAssembler()
  let finished = false
  for await (const chunk of prepared.stream(options)) {
    if (finished) throw new Error('continuous-docs: extractor emitted data after its terminal finish')
    assembler.push(chunk)
    if (chunk.type === 'finish') {
      finished = true
      if (chunk.reason.kind === 'error' || chunk.reason.kind === 'aborted') {
        const { code, message } = chunk.reason.failure
        throw new Error(`continuous-docs: extractor failed with ${code}: ${message}`)
      }
      if (chunk.reason.kind !== 'stop') {
        throw new Error(`continuous-docs: extractor ended with ${chunk.reason.kind}`)
      }
    }
  }
  if (!finished) throw new Error('continuous-docs: extractor emitted no terminal finish')
  const output = assembler.blocks()
    .flatMap(block => block.type === 'text' ? [block.text] : [])
    .join('\n')
  return parseExtractionResponse(output)
}
