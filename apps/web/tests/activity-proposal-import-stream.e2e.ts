import { randomUUID } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { Peer } from '@deepseek-ai/dsh-client-connection'
import { LlmAdapter, resolveRetryPolicy } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, LlmModelInfo, LlmResolvedModelInfo, StreamChunk } from '@deepseek-ai/dsh-llm'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import type { SessionCreateValue, SessionPromptValue } from '@deepseek-ai/dsh-api-session-controller/types'
import { launchWebScaffold, readPersistedEvents, webSnapshotMode, type WebScaffold } from './scaffold.ts'
// The parser lives in Client source, which the Host type program must not include; load it at run time.
const surfaceModule: string = '../../../packages/client/ui-activity-coordination/src/client/surface.ts'
/** The parsed import outcome the stream assertions read. */
type ProposalImport = {
  readonly status: 'none' | 'imported' | 'rejected'
  readonly reason?: string
  readonly draft?: Record<string, unknown>
  readonly targetHint?: string
}
type ProposalSource = { id: string; eventSeq: number; text: string; truncated: boolean }
const { readProposalImport } = await import(surfaceModule) as {
  readonly readProposalImport: (source: ProposalSource | null) => ProposalImport
}

/** Emit one scripted assistant reply per model request through the real transport. */
class StructuredAdapter extends LlmAdapter {
  readonly requests: GenerateOptions[] = []
  readonly steps: Array<(options: GenerateOptions) => readonly StreamChunk[]> = []

  override providerRetryPolicy(_provider: string): ReturnType<typeof resolveRetryPolicy> {
    return resolveRetryPolicy({ mode: 'normal', maxRetries: 0 }, 'structured proposal import candidate')
  }

  override listModels(provider: string): Promise<readonly LlmModelInfo[]> {
    return Promise.resolve([{ provider, id: 'fixture', name: 'Structured fixture' }])
  }

  override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    return Promise.resolve({ provider, id: model, name: 'Structured fixture', contextWindow: 128_000 })
  }

  override async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.requests.push(options)
    const step = this.steps.shift()
    if (step === undefined) throw new Error('Unscripted structured model request')
    for (const chunk of step(options)) {
      options.signal?.throwIfAborted()
      yield chunk
    }
  }
}

function reply(text: string): readonly StreamChunk[] {
  return [
    { type: 'block-start', index: 0, blockType: 'text' },
    { type: 'text-delta', index: 0, text },
    { type: 'block-end', index: 0, block: { type: 'text', text } },
    { type: 'usage', usage: { inputTokens: 10, outputTokens: text.length } },
    { type: 'finish', reason: { kind: 'stop' } },
  ]
}

const PROPOSAL = {
  recordType: 'activity-responsibility-proposal',
  schemaVersion: 1,
  target: 'Auteur',
  proposal: {
    task: 'Summarize the latest recorded work in the Auteur Session and cite the source event.',
    inScope: ['Read the recorded Session evidence.', 'Report a bounded summary with uncertainty.'],
    outOfScope: ['Do not modify repository files.', 'Do not delegate further work.'],
    expectedOutcome: 'A source-attributed summary that names what remains unresolved.',
    prerequisites: ['The coordinator has the selected Session evidence in this conversation.'],
    conflictingWork: [],
  },
}

function structuredReply(payload: unknown): string {
  return [
    'I recommend the following bounded responsibility. This remains a recommendation and authorizes nothing.',
    '',
    '```dsh-activity-responsibility-proposal',
    JSON.stringify(payload),
    '```',
  ].join('\n')
}

describe('web e2e: structured advisory proposal through the real model stream', () => {
  it('persists the approved block and imports all six fields from the recorded message', async () => {
    expect(webSnapshotMode()).toBe('replay')
    const scaffold: WebScaffold = await launchWebScaffold({ compareReplaySession: false })
    try {
      const ctx = scaffold.ctx
      const peer = new Peer(ctx, { principal: { kind: 'owner' } })
      async function invoke<T>(namespace: string, method: string, request: object): Promise<T> {
        return await ctx.typertGateway.invoke({ peer, namespace, method, args: { request } }) as T
      }
      const provider = 'activity-structured-import'
      const adapter = new StructuredAdapter()
      ctx.llm.registerAdapter([provider], adapter)
      const workspace = await ctx.workspaceRegistry.create(scaffold.workspaceCwd, 'Coordinator')
      const { sessionId } = await invoke<SessionCreateValue>('session', 'create', { workspaceId: workspace.id })
      await invoke('session', 'selectModel', { sessionId, provider, model: 'fixture' })
      adapter.steps.push(() => reply(structuredReply(PROPOSAL)))
      const receipt = await invoke<SessionPromptValue>('session', 'prompt', {
        sessionId, requestId: randomUUID(), mode: 'queue',
        content: [{ type: 'text', text: 'Recommend one bounded responsibility.' }],
      })
      expect(receipt.accepted).toBe(true)
      await expect.poll(async () => (await readPersistedEvents(scaffold, sessionId))
        .filter(event => event.type === 'turn/end').length, { timeout: 30_000 }).toBe(1)
      const events = await readPersistedEvents(scaffold, sessionId)
      const assistant = events.filter((event): event is Extract<SessionEvent, { type: 'assistant/message' }> =>
        event.type === 'assistant/message').at(-1)
      if (assistant === undefined) throw new Error('The reply was not persisted')
      const text = assistant.data.message.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('')
      // The persisted message, not a borrowed fixture, is what the importer consumes.
      expect(text).toContain('```dsh-activity-responsibility-proposal')

      const imported = readProposalImport({ id: assistant.data.message.id, eventSeq: assistant.seq, text, truncated: false })
      expect(imported.status).toBe('imported')
      expect(imported.targetHint).toBe('Auteur')
      expect(imported.draft).toEqual({
        targetKey: null,
        task: PROPOSAL.proposal.task,
        inScopeText: PROPOSAL.proposal.inScope.join('\n'),
        outOfScopeText: PROPOSAL.proposal.outOfScope.join('\n'),
        expectedOutcome: PROPOSAL.proposal.expectedOutcome,
        prerequisitesText: PROPOSAL.proposal.prerequisites.join('\n'),
        conflictingWorkText: '',
      })

      // A malformed block is rejected rather than silently yielding an empty form.
      expect(readProposalImport({
        id: assistant.data.message.id, eventSeq: assistant.seq,
        text: structuredReply({ ...PROPOSAL, proposal: { task: 'only one field' } }), truncated: false,
      })).toEqual({ status: 'rejected', reason: 'unsupported' })

      // A plain recommendation keeps the manual path available.
      expect(readProposalImport({
        id: assistant.data.message.id, eventSeq: assistant.seq,
        text: 'A plain recommendation with no structured block.', truncated: false,
      })).toEqual({ status: 'none' })
    } finally {
      await scaffold.close()
    }
  }, 180_000)
})
