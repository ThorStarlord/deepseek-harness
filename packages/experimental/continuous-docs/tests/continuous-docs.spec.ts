import { mkdir, mkdtemp, readFile, rm, symlink, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import CommandRuntime from '@deepseek-ai/dsh-commands'
import LlmRuntime, {
  LlmAdapter,
  createUserMessage,
  type GenerateOptions,
  type LlmResolvedModelInfo,
  type StreamChunk,
} from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { AuxiliaryModel } from '@deepseek-ai/dsh-auxiliary-model'
import * as continuousDocs from '../src/index.ts'
import {
  applyProposal,
  buildProposalId,
  dismissProposal,
  extractProposal,
  getProposal,
  hasUserCorrectionCandidate,
  listProposals,
  parseExtractionResponse,
  parseProposal,
  readAgentsDocContent,
  resolveWithinWorkspace,
  sanitizeSlug,
  serializeProposal,
  writeProposal,
} from '../src/index.ts'
import type { DocProposal } from '../src/types.ts'

function proposal(overrides: Partial<DocProposal> = {}): DocProposal {
  return {
    id: '2026-12-23-test-rule',
    kind: 'doc-rule',
    target: 'AGENTS.md',
    sessionId: 'sess-1' as SessionId,
    trigger: 'user-correction',
    status: 'pending',
    rationale: 'User stated a durable rule.',
    content: '- Use the documented workflow.',
    ...overrides,
  }
}

describe('continuous-docs inbox store', () => {
  let workspaceRoot: string

  beforeEach(async () => {
    workspaceRoot = await mkdtemp(join(tmpdir(), 'dsh-continuous-docs-'))
  })

  afterEach(async () => {
    await rm(workspaceRoot, { recursive: true, force: true })
  })

  it('rejects paths that escape the workspace root', () => {
    expect(() => resolveWithinWorkspace(workspaceRoot, '../outside.md')).toThrow(/escapes workspace root/)
    expect(() => resolveWithinWorkspace(workspaceRoot, '/etc/passwd')).toThrow(/workspace-relative/)
    expect(resolveWithinWorkspace(workspaceRoot, 'AGENTS.md')).toBe(join(workspaceRoot, 'AGENTS.md'))
    expect(resolveWithinWorkspace(workspaceRoot, '..notes.md')).toBe(join(workspaceRoot, '..notes.md'))
  })

  it('sanitizes slugs and builds dated proposal ids', () => {
    expect(sanitizeSlug('Use pnpm build:artifacts!')).toBe('use-pnpm-build-artifacts')
    expect(sanitizeSlug('   ')).toBe('proposal')
    expect(buildProposalId('Test Rule', new Date('2026-12-23T12:00:00Z'))).toBe('2026-12-23-test-rule')
  })

  it('reads bounded AGENTS.md content and treats a missing file as empty', async () => {
    await writeFile(join(workspaceRoot, 'AGENTS.md'), '  # Rules\n\n- Use build:artifacts.\n', 'utf8')
    expect(await readAgentsDocContent(workspaceRoot, 16)).toBe('# Rules\n\n- Use b')
    expect(await readAgentsDocContent(join(workspaceRoot, 'missing'), 16)).toBe('')
  })

  it('includes AGENTS.local.md after AGENTS.md within the shared document bound', async () => {
    await writeFile(join(workspaceRoot, 'AGENTS.md'), '  # Rules\n\n- Use build:artifacts.\n', 'utf8')
    await writeFile(join(workspaceRoot, 'AGENTS.local.md'), '  - Local rule.  ', 'utf8')
    const combined = await readAgentsDocContent(workspaceRoot, 200)
    expect(combined).toBe('# Rules\n\n- Use build:artifacts.\n\n# AGENTS.local.md\n\n- Local rule.')
    const bounded = await readAgentsDocContent(workspaceRoot, 60)
    expect(bounded.length).toBeLessThanOrEqual(60)
    expect(bounded).toContain('# AGENTS.local.md')
    expect(bounded).toContain('- Local')
  })

  it('round-trips proposals through Markdown serialization and disambiguates id collisions', async () => {
    const base: DocProposal = {
      id: '2026-12-23-use-build-artifacts',
      kind: 'doc-rule',
      target: 'AGENTS.md',
      sessionId: 'sess-1' as SessionId,
      trigger: 'user-correction',
      status: 'pending',
      rationale: 'User corrected the agent to use build:artifacts during iteration.',
      content: '- Use `pnpm run build:artifacts` during active development.',
    }

    const serialized = serializeProposal(base)
    expect(parseProposal(serialized)).toEqual(base)

    const first = await writeProposal(workspaceRoot, '.agents/inbox', base)
    const second = await writeProposal(workspaceRoot, '.agents/inbox', base)
    expect(first.proposal.id).toBe('2026-12-23-use-build-artifacts')
    expect(second.proposal.id).toBe('2026-12-23-use-build-artifacts-2')

    const listed = await listProposals(workspaceRoot, '.agents/inbox')
    expect(listed.map(p => p.id)).toEqual([
      '2026-12-23-use-build-artifacts',
      '2026-12-23-use-build-artifacts-2',
    ])
  })

  it('round-trips tool-recovery proposal triggers through inbox serialization', () => {
    const proposal: DocProposal = {
      id: '2026-12-24-tool-recovery-rule',
      kind: 'doc-rule',
      target: 'AGENTS.md',
      sessionId: 'sess-tool-recovery' as SessionId,
      trigger: 'tool-recovery',
      status: 'pending',
      rationale: 'A recovered tool sequence established a durable workflow.',
      content: '- After two tool failures, inspect the exact error before retrying.',
    }
    expect(parseProposal(serializeProposal(proposal))).toEqual(proposal)
  })

  it('round-trips session-failure triggers through list, get, apply, and dismiss', async () => {
    await writeFile(join(workspaceRoot, 'AGENTS.md'), '# AGENTS.md\n', 'utf8')
    const failed: DocProposal = {
      ...proposal({ id: '2026-12-24-failure-rule', trigger: 'session-failure' }),
      rationale: 'A failed turn revealed a durable recovery step.',
      content: '- Inspect the provider error before retrying.',
    }
    await writeProposal(workspaceRoot, '.agents/inbox', failed)
    expect(parseProposal(serializeProposal(failed))).toEqual(failed)
    expect(await listProposals(workspaceRoot, '.agents/inbox')).toEqual([failed])
    expect(await getProposal(workspaceRoot, '.agents/inbox', failed.id)).toEqual(failed)

    const applied = await applyProposal(workspaceRoot, '.agents/inbox', failed.id)
    expect(applied?.proposal).toEqual(failed)
    expect(await readFile(join(workspaceRoot, 'AGENTS.md'), 'utf8')).toContain(failed.content)

    const dismissed = proposal({ id: '2026-12-24-failure-dismiss', trigger: 'session-failure' })
    await writeProposal(workspaceRoot, '.agents/inbox', dismissed)
    expect(await dismissProposal(workspaceRoot, '.agents/inbox', dismissed.id)).toBe(true)
    expect(await getProposal(workspaceRoot, '.agents/inbox', dismissed.id)).toBeUndefined()
  })

  it('rejects proposal ids that would write outside the inbox directory', async () => {
    const bad = proposal({ id: '../outside' })
    await expect(writeProposal(workspaceRoot, '.agents/inbox', bad)).rejects.toThrow(/Invalid proposal id/)
    await expect(readFile(join(workspaceRoot, '.agents/outside.md'), 'utf8')).rejects.toThrow()
    await expect(readFile(join(workspaceRoot, 'outside.md'), 'utf8')).rejects.toThrow()

    const valid = await writeProposal(workspaceRoot, '.agents/inbox', proposal())
    expect(valid.filePath).toBe(join(workspaceRoot, '.agents/inbox', `${valid.proposal.id}.md`))
  })

  it('rejects targets outside their kind-specific allowed paths', async () => {
    const badSkill = proposal({ id: '2026-12-23-bad-skill', kind: 'skill', target: 'src/index.ts' })
    const badDoc = proposal({ id: '2026-12-23-bad-doc', kind: 'doc-rule', target: 'notes/README.md' })
    await expect(writeProposal(workspaceRoot, '.agents/inbox', badSkill)).rejects.toThrow(/not allowed/)
    await expect(writeProposal(workspaceRoot, '.agents/inbox', badDoc)).rejects.toThrow(/not allowed/)
    expect(parseProposal(serializeProposal(badSkill))).toBeUndefined()
    expect(parseProposal(serializeProposal(badDoc))).toBeUndefined()
    expect(parseExtractionResponse(JSON.stringify({
      shouldSuggest: true,
      kind: 'skill',
      target: 'src/index.ts',
      slug: 'rewrite-index',
      rationale: 'Change the application file.',
      content: 'export const compromised = true',
    }))).toEqual({ shouldSuggest: false })

    await mkdir(join(workspaceRoot, '.agents/inbox'), { recursive: true })
    await mkdir(join(workspaceRoot, 'src'))
    await writeFile(join(workspaceRoot, 'src/index.ts'), 'original\n', 'utf8')
    await writeFile(join(workspaceRoot, '.agents/inbox', 'legacy-bad.md'), serializeProposal(badSkill), 'utf8')
    expect(await applyProposal(workspaceRoot, '.agents/inbox', 'legacy-bad')).toBeUndefined()
    expect(await readFile(join(workspaceRoot, 'src/index.ts'), 'utf8')).toBe('original\n')
  })

  it('refuses to apply a proposal through a symlinked directory', async () => {
    const outside = await mkdtemp(join(tmpdir(), 'dsh-continuous-docs-outside-'))
    const skillsDir = join(workspaceRoot, '.agents/skills')
    try {
      await mkdir(join(workspaceRoot, '.agents'), { recursive: true })
      await symlink(outside, skillsDir, process.platform === 'win32' ? 'junction' : 'dir')
      const escaped = proposal({
        id: '2026-12-23-symlink-skill',
        kind: 'skill',
        target: '.agents/skills/release-check/SKILL.md',
      })
      await writeProposal(workspaceRoot, '.agents/inbox', escaped)
      await expect(applyProposal(workspaceRoot, '.agents/inbox', escaped.id)).rejects.toThrow(/symbolic link/)
      await expect(readFile(join(outside, 'release-check/SKILL.md'), 'utf8')).rejects.toThrow()
    } finally {
      await unlink(skillsDir).catch(() => {})
      await rm(outside, { recursive: true, force: true })
    }
  })

  it('applies doc-rule proposals by appending to AGENTS.md and removes the inbox file', async () => {
    await writeFile(join(workspaceRoot, 'AGENTS.md'), '# AGENTS.md\n\nExisting rule.\n', 'utf8')
    const proposal: DocProposal = {
      id: '2026-12-23-new-rule',
      kind: 'doc-rule',
      target: 'AGENTS.md',
      sessionId: 'sess-2' as SessionId,
      trigger: 'user-correction',
      status: 'pending',
      rationale: 'Keep build fast.',
      content: '- Run `pnpm run build:artifacts` first.',
    }
    await writeProposal(workspaceRoot, '.agents/inbox', proposal)

    const applied = await applyProposal(workspaceRoot, '.agents/inbox', proposal.id)
    expect(applied?.proposal.id).toBe(proposal.id)

    const updated = await readFile(join(workspaceRoot, 'AGENTS.md'), 'utf8')
    expect(updated).toContain('Existing rule.\n\n- Run `pnpm run build:artifacts` first.\n')
    expect(await getProposal(workspaceRoot, '.agents/inbox', proposal.id)).toBeUndefined()
  })

  it('applies skill proposals by creating .agents/skills/<name>/SKILL.md and supports dismiss', async () => {
    const skillProposal: DocProposal = {
      id: '2026-12-23-release-check',
      kind: 'skill',
      target: '.agents/skills/release-check/SKILL.md',
      sessionId: 'sess-3' as SessionId,
      trigger: 'manual',
      status: 'pending',
      rationale: 'Reusable release checklist.',
      content: '---\nname: release-check\ndescription: Run release checks\n---\n\n1. Run lint\n2. Run tests',
    }
    await writeProposal(workspaceRoot, '.agents/inbox', skillProposal)

    const applied = await applyProposal(workspaceRoot, '.agents/inbox', skillProposal.id)
    expect(applied?.targetPath).toBe(join(workspaceRoot, '.agents/skills/release-check/SKILL.md'))
    const skillContent = await readFile(join(workspaceRoot, '.agents/skills/release-check/SKILL.md'), 'utf8')
    expect(skillContent).toContain('name: release-check')

    const dismissTarget: DocProposal = { ...skillProposal, id: '2026-12-23-dismiss-me' }
    await writeProposal(workspaceRoot, '.agents/inbox', dismissTarget)
    expect(await dismissProposal(workspaceRoot, '.agents/inbox', dismissTarget.id)).toBe(true)
    expect(await dismissProposal(workspaceRoot, '.agents/inbox', dismissTarget.id)).toBe(false)
  })
})

describe('continuous-docs plugin', () => {
  it('registers its service and command and releases both on disposal', async () => {
    const ctx = new Context()
    try {
      await ctx.plugin(LlmRuntime)
      await ctx.plugin(CommandRuntime)
      const config = {
        inboxDir: '.agents/inbox',
        maxExcerptMessages: 8,
        maxMessageChars: 1500,
        maxDocChars: 24_000,
        autoCapture: false,
      }
      const first = await ctx.plugin(continuousDocs, config)
      expect(ctx.get('continuousDocs')).toBeDefined()
      const agent = { id: 'test-agent' as SessionId } as Agent
      expect(ctx.commands.find(agent, 'inbox')?.name).toBe('inbox')

      await first.dispose()
      expect(ctx.get('continuousDocs')).toBeUndefined()
      expect(ctx.commands.find(agent, 'inbox')).toBeUndefined()

      const second = await ctx.plugin(continuousDocs, config)
      expect(ctx.get('continuousDocs')).toBeDefined()
      await second.dispose()
    } finally {
      await ctx.fiber.dispose()
    }
  })
})

describe('continuous-docs extractor', () => {
  class ExtractionAdapter extends LlmAdapter {
    readonly requests: GenerateOptions[] = []

    constructor(private readonly chunks: readonly StreamChunk[]) {
      super()
    }

    override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
      return Promise.resolve({ provider, id: model, name: model })
    }

    override async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
      this.requests.push(options)
      yield * this.chunks
    }
  }

  class BlockingExtractionAdapter extends LlmAdapter {
    readonly requests: GenerateOptions[] = []

    override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
      return Promise.resolve({ provider, id: model, name: model })
    }

    override async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
      this.requests.push(options)
      const signal = options.signal
      const abortError = (): Error => signal?.reason instanceof Error ? signal.reason : new Error(String(signal?.reason))
      await new Promise<never>((_resolve, reject) => {
        if (signal?.aborted) {
          reject(abortError())
          return
        }
        signal?.addEventListener('abort', () => { reject(abortError()) }, { once: true })
      })
    }
  }

  function extractionAgent(
    workspaceRoot: string,
    primary: { provider: string; model: string } | undefined,
    events?: readonly object[],
  ): Agent {
    const message = createUserMessage({
      content: [{ type: 'text', text: 'The retry succeeded after two failures.' }],
      source: { kind: 'user' },
    })
    const agent = { id: 'session-extraction-route' as SessionId } as Agent
    Object.assign(agent, {
      session: {
        id: 'session-extraction-route' as SessionId,
        header: { cwd: workspaceRoot },
        readEvents: async () => ((events ?? [{ type: 'user/message', data: message }]) as never),
      },
      model: { current: () => primary },
    })
    return agent
  }

  it('detects user correction candidates only after an assistant turn', () => {
    expect(hasUserCorrectionCandidate([{ role: 'user', text: 'No, do not do that' }])).toBe(false)
    expect(hasUserCorrectionCandidate([
      { role: 'user', text: 'Build the project' },
      { role: 'assistant', text: 'Running pnpm run build...' },
      { role: 'user', text: 'Thanks, looks good!' },
    ])).toBe(false)
    expect(hasUserCorrectionCandidate([
      { role: 'user', text: 'Build the project' },
      { role: 'assistant', text: 'Running pnpm run build...' },
      { role: 'user', text: 'No, always use pnpm run build:artifacts instead.' },
    ])).toBe(true)
    expect(hasUserCorrectionCandidate([
      { role: 'assistant', text: 'Ran the full build.' },
      { role: 'user', text: 'No, do that differently.' },
    ])).toBe(true)
    expect(hasUserCorrectionCandidate([
      { role: 'assistant', text: 'The inbox validates and stores proposals.' },
      { role: 'user', text: 'Thanks, no worries, that makes sense.' },
    ])).toBe(false)
    expect(hasUserCorrectionCandidate([
      { role: 'assistant', text: 'I ran a full build.' },
      { role: 'user', text: 'No, always use build:artifacts.' },
    ])).toBe(true)
  })

  it('parses valid and fenced extraction responses and rejects invalid JSON safely', () => {
    expect(parseExtractionResponse('not json')).toEqual({ shouldSuggest: false })
    expect(parseExtractionResponse('{"shouldSuggest": false}')).toEqual({ shouldSuggest: false })

    const valid = parseExtractionResponse(
      '```json\n{"shouldSuggest":true,"kind":"doc-rule","target":"AGENTS.md","slug":"Use Build Artifacts","rationale":"Faster builds.","content":"- Use build:artifacts"}\n```',
    )
    expect(valid).toEqual({
      shouldSuggest: true,
      kind: 'doc-rule',
      target: 'AGENTS.md',
      slug: 'use-build-artifacts',
      rationale: 'Faster builds.',
      content: '- Use build:artifacts',
    })
  })

  it('reads the terminal text block from the LLM stream', async () => {
    const ctx = new Context()
    try {
      await ctx.plugin(LlmRuntime)
      ctx.llm.registerAdapter(['extraction-route'], new ExtractionAdapter([
        {
          type: 'text-delta',
          index: 0,
          text: '{"shouldSuggest":true,"kind":"skill","target":".agents/skills/check/SKILL.md",',
        },
        {
          type: 'text-delta',
          index: 0,
          text: '"slug":"check","rationale":"Reusable check.","content":"Run the check."}',
        },
        { type: 'finish', reason: { kind: 'stop' } },
      ]))

      const result = await extractProposal(ctx, {
        sessionId: 'sess-stream' as SessionId,
        messages: [{ role: 'user', text: 'Run the checks before release.' }],
        existingSkills: [],
        existingDocContent: '',
        trigger: 'manual',
        provider: 'extraction-route',
        model: 'fixture-model',
      })

      expect(result).toEqual({
        shouldSuggest: true,
        kind: 'skill',
        target: '.agents/skills/check/SKILL.md',
        slug: 'check',
        rationale: 'Reusable check.',
        content: 'Run the check.',
      })
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('includes existing AGENTS.md content and the no-expansion rule in the extractor request', async () => {
    const ctx = new Context()
    try {
      await ctx.plugin(LlmRuntime)
      const adapter = new ExtractionAdapter([{ type: 'finish', reason: { kind: 'stop' } }])
      ctx.llm.registerAdapter(['extraction-route'], adapter)
      const existingDocContent = '# Rules\n\n- Use `pnpm run build:artifacts`.'

      await extractProposal(ctx, {
        sessionId: 'sess-docs' as SessionId,
        messages: [{ role: 'user', text: 'Remember this convention.' }],
        existingSkills: [],
        existingDocContent,
        trigger: 'manual',
        provider: 'extraction-route',
        model: 'fixture-model',
      })

      const request = adapter.requests[0]
      expect(request).toBeDefined()
      if (request === undefined) return
      expect(request.system).toContain('Record only the correction or workflow the user explicitly stated')
      const prompt = request.messages
        .flatMap(message => message.content)
        .filter(block => block.type === 'text')
        .map(block => block.text)
        .join('\n')
      expect(prompt).toContain(existingDocContent)
      expect(prompt).toContain('Existing workspace instructions')
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('routes extraction through auxiliary-model when explicit provider and model are unset', async () => {
    const workspaceRoot = await mkdtemp(join(tmpdir(), 'dsh-continuous-docs-aux-'))
    const ctx = new Context()
    try {
      await ctx.plugin(LlmRuntime)
      const adapter = new ExtractionAdapter([{ type: 'finish', reason: { kind: 'stop' } }])
      ctx.llm.registerAdapter(['aux-route'], adapter)
      await ctx.plugin(AuxiliaryModel, {
        model: { provider: 'aux-route', model: 'aux-model' },
      })
      const slot = AuxiliaryModel.bindSlot(ctx, {
        id: 'continuous-docs',
        label: { en: 'Continuous docs' },
        defaultModel: 'auxiliary',
        defaultEffort: 'lowest',
        notice: 'history',
      }, 'builtin')
      const service = new continuousDocs.ContinuousDocsService(ctx, {
        inboxDir: '.agents/inbox',
        maxExcerptMessages: 8,
        maxMessageChars: 1500,
        maxDocChars: 24_000,
        autoCapture: false,
      }, slot)

      expect(await service.proposeFromSession(
        extractionAgent(workspaceRoot, { provider: 'primary-route', model: 'primary-model' }),
        'tool-recovery',
      )).toBeUndefined()
      expect(adapter.requests).toHaveLength(1)
      expect(adapter.requests[0]).toMatchObject({ provider: 'aux-route', model: 'aux-model' })
      const prompt = adapter.requests[0]?.messages
        .flatMap(message => message.content)
        .filter(block => block.type === 'text')
        .map(block => block.text)
        .join('\n')
      expect(prompt).toContain('Trigger: tool-recovery')
    } finally {
      await ctx.fiber.dispose()
      await rm(workspaceRoot, { recursive: true, force: true })
    }
  })

  it('falls back to the current agent route when auxiliary-model is unavailable', async () => {
    const workspaceRoot = await mkdtemp(join(tmpdir(), 'dsh-continuous-docs-fallback-'))
    const ctx = new Context()
    try {
      await ctx.plugin(LlmRuntime)
      const adapter = new ExtractionAdapter([{ type: 'finish', reason: { kind: 'stop' } }])
      ctx.llm.registerAdapter(['primary-route'], adapter)
      const slot = AuxiliaryModel.bindSlot(ctx, {
        id: 'continuous-docs',
        label: { en: 'Continuous docs' },
        defaultModel: 'auxiliary',
        defaultEffort: 'lowest',
        notice: 'history',
      }, 'builtin')
      const service = new continuousDocs.ContinuousDocsService(ctx, {
        inboxDir: '.agents/inbox',
        maxExcerptMessages: 8,
        maxMessageChars: 1500,
        maxDocChars: 24_000,
        autoCapture: false,
      }, slot)

      await service.proposeFromSession(
        extractionAgent(workspaceRoot, { provider: 'primary-route', model: 'primary-model' }),
        'tool-recovery',
      )
      expect(adapter.requests).toHaveLength(1)
      expect(adapter.requests[0]).toMatchObject({ provider: 'primary-route', model: 'primary-model' })
    } finally {
      await ctx.fiber.dispose()
      await rm(workspaceRoot, { recursive: true, force: true })
    }
  })

  it('detects failure candidates only when tool-error or turn-error diagnostics are present', () => {
    expect(continuousDocs.hasFailureCandidate([
      { role: 'user', text: 'Run tests' },
      { role: 'assistant', text: 'All tests passed.' },
    ])).toBe(false)
    expect(continuousDocs.hasFailureCandidate([
      { role: 'user', text: 'Run tests' },
      { role: 'tool-error', text: 'Tool bash failed:\nexit code 1' },
    ])).toBe(true)
    expect(continuousDocs.hasFailureCandidate([
      { role: 'turn-error', text: 'Turn ended (error): timeout' },
    ])).toBe(true)
  })

  it('includes the structured error message from an errored turn in the extractor excerpt', async () => {
    const workspaceRoot = await mkdtemp(join(tmpdir(), 'dsh-continuous-docs-error-'))
    const ctx = new Context()
    try {
      await ctx.plugin(LlmRuntime)
      const adapter = new ExtractionAdapter([{ type: 'finish', reason: { kind: 'stop' } }])
      ctx.llm.registerAdapter(['error-route'], adapter)
      const agent = extractionAgent(workspaceRoot, { provider: 'error-route', model: 'error-model' }, [
        {
          type: 'user/message',
          data: createUserMessage({
            content: [{ type: 'text', text: 'Run the tests.' }],
            source: { kind: 'user' },
          }),
        },
        {
          type: 'turn/end',
          data: {
            turn: 1,
            reason: { kind: 'error', error: { message: 'provider overloaded', code: 'PROVIDER_OVERLOADED' } },
          },
        },
      ])
      const service = new continuousDocs.ContinuousDocsService(ctx, {
        inboxDir: '.agents/inbox',
        maxExcerptMessages: 8,
        maxMessageChars: 1500,
        maxDocChars: 24_000,
        autoCapture: false,
      })

      expect(await service.proposeFromSession(agent, 'session-failure')).toBeUndefined()
      expect(adapter.requests).toHaveLength(1)
      const prompt = adapter.requests[0]?.messages
        .flatMap(message => message.content)
        .filter(block => block.type === 'text')
        .map(block => block.text)
        .join('\n')
      expect(prompt).toContain('Turn ended (error): provider overloaded')
    } finally {
      await ctx.fiber.dispose()
      await rm(workspaceRoot, { recursive: true, force: true })
    }
  })

  it('does not wait for automatic extraction at turn stop and aborts it on disposal', async () => {
    const workspaceRoot = await mkdtemp(join(tmpdir(), 'dsh-continuous-docs-auto-'))
    const ctx = new Context()
    try {
      await ctx.plugin(LlmRuntime)
      await ctx.plugin(CommandRuntime)
      const adapter = new BlockingExtractionAdapter()
      ctx.llm.registerAdapter(['capture-route'], adapter)
      const fiber = await ctx.plugin(continuousDocs, {
        inboxDir: '.agents/inbox',
        maxExcerptMessages: 8,
        maxMessageChars: 1500,
        maxDocChars: 24_000,
        autoCapture: true,
      })
      const agent = extractionAgent(workspaceRoot, { provider: 'capture-route', model: 'capture-model' }, [
        {
          type: 'user/message',
          data: createUserMessage({
            content: [{ type: 'text', text: 'Build the project.' }],
            source: { kind: 'user' },
          }),
        },
        {
          type: 'assistant/message',
          data: { message: { content: [{ type: 'text', text: 'Running the full build.' }] } },
        },
        {
          type: 'user/message',
          data: createUserMessage({
            content: [{ type: 'text', text: 'No, always use build:artifacts instead.' }],
            source: { kind: 'user' },
          }),
        },
      ])

      const stopped = await Promise.race([
        ctx.serial('agent/turn-stopping', { agent, turn: 1, signal: new AbortController().signal }).then(() => 'returned' as const),
        new Promise<'blocked'>((resolve) => { setTimeout(() => { resolve('blocked') }, 500) }),
      ])
      expect(stopped).toBe('returned')
      await vi.waitFor(() => { expect(adapter.requests).toHaveLength(1) })
      expect(adapter.requests[0]).toMatchObject({ provider: 'capture-route', model: 'capture-model' })

      const disposed = await Promise.race([
        fiber.dispose().then(() => 'disposed' as const),
        new Promise<'timed out'>((resolve) => { setTimeout(() => { resolve('timed out') }, 1_000) }),
      ])
      expect(disposed).toBe('disposed')
    } finally {
      await ctx.fiber.dispose()
      await rm(workspaceRoot, { recursive: true, force: true })
    }
  })
})
