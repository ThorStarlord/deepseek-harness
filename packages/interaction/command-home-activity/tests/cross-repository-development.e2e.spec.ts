import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { randomUUID } from 'node:crypto'
import { Context } from '@deepseek-ai/cordis'
import { SessionId } from '@deepseek-ai/dsh-session'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import * as ToolFs from '@deepseek-ai/dsh-tool-fs'
import Storage from '@deepseek-ai/dsh-storage'
import * as StorageDomain from '@deepseek-ai/dsh-storage-domain'
import * as StorageJson from '@deepseek-ai/dsh-storage-json'
import HomeActivityService from '@deepseek-ai/dsh-home-activity'
import HomeActivityResponsibilities from '@deepseek-ai/dsh-home-activity/responsibilities'
import { activityResponsibilityRequestId } from '@deepseek-ai/dsh-home-activity/responsibilities'
import type { ActivityResponsibilityRequestId } from '@deepseek-ai/dsh-home-activity/responsibility-types'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace/types'
import { afterAll, describe, expect, it } from 'vitest'
import { MockAdapter, textResponse, toolCallResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'

const exec = promisify(execFile)
const roots: string[] = []

async function git(cwd: string, args: readonly string[]): Promise<string> {
  const result = await exec('git', ['-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', ...args], { cwd })
  return result.stdout
}

/** Two disposable repositories sharing one configuration contract and its consumer. */
async function repositories(): Promise<{ contract: string; consumer: string }> {
  const root = await mkdtemp(join(tmpdir(), 'dsh-cross-repository-'))
  roots.push(root)
  const contract = join(root, 'contract')
  const consumer = join(root, 'consumer')
  await mkdir(contract)
  await mkdir(consumer)
  await writeFile(join(contract, 'limits.json'), `${JSON.stringify({ maxRetries: 2 }, null, 2)}\n`)
  await writeFile(join(consumer, 'read-limits.mjs'), [
    "import { readFileSync } from 'node:fs'",
    "const limits = JSON.parse(readFileSync(new URL('../contract/limits.json', import.meta.url), 'utf8'))",
    'export const retries = limits.maxRetries',
    '',
  ].join('\n'))
  for (const repo of [contract, consumer]) {
    await git(repo, ['init', '-q'])
    await git(repo, ['add', '.'])
    await git(repo, ['commit', '-q', '-m', 'fixture baseline'])
  }
  return { contract, consumer }
}

/** Boot the production loop, the native filesystem tools, and the Activity stores. */
async function harness() {
  const home = await mkdtemp(join(tmpdir(), 'dsh-cross-repository-home-'))
  roots.push(home)
  const ctx = new Context()
  await mountAgentLoopTestDependencies(ctx, { workingDirectory: true })
  await ctx.plugin(AgentLoop, { agents: [] })
  await ctx.plugin(ToolFs)
  await ctx.plugin(Storage)
  await ctx.plugin(StorageJson, { root: join(home, 'activity') })
  await ctx.plugin(StorageDomain, { backend: 'json' })
  await ctx.plugin(HomeActivityService)
  await ctx.plugin(HomeActivityResponsibilities)
  return ctx
}

/** Brand a fresh responsibility request identity. */
function requestId(): ActivityResponsibilityRequestId {
  return activityResponsibilityRequestId(randomUUID())
}

/** Brand a disposable Workspace identity used only for attribution records. */
function workspaceId(): WorkspaceId {
  return randomUUID() as WorkspaceId
}

// Component integration only: the direct Agent followup below deliberately precedes the ledger exercise.
// This is not confirmation-driven dispatch or target-report tool evidence.
describe('native repository tool execution and separately exercised responsibility ledger', () => {
  afterAll(async () => {
    await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
  })

  it('raises a repository contract value through a direct Agent turn and separately exercises the responsibility ledger', async () => {
    const repos = await repositories()
    const ctx = await harness()
    const adapter = new MockAdapter([
      toolCallResponse('call-read-contract', 'read', { file_path: 'limits.json' }, 'Reading the shared contract.'),
      toolCallResponse('call-write-contract', 'write', {
        file_path: 'limits.json',
        content: `${JSON.stringify({ maxRetries: 3 }, null, 2)}\n`,
      }, 'Raising the shared retry limit.'),
      textResponse('The shared contract now allows three retries.'),
    ])
    ctx.llm.registerAdapter(['mock'], adapter as never)

    const activity = await ctx.homeActivities.create({
      name: 'Raise the shared retry limit',
      objective: 'Raise the shared retry limit to 3 in the contract repository and keep its consumer compatible.',
      boundaries: {
        inScope: ['Change the shared contract value.', 'Keep the consumer reading that value.'],
        outOfScope: ['Do not change unrelated behaviour.'],
      },
    })
    const contractAgent = await ctx.agentLoop.create(SessionId(`cross-repo-contract-${randomUUID()}`), {
      provider: 'mock', model: 'mock',
    }, { cwd: repos.contract })

    contractAgent.followup(createUserMessage({
      content: [{ type: 'text', text: 'Read limits.json, raise maxRetries to 3, and report the result.' }],
      source: { kind: 'user' },
    }))
    await contractAgent.whenIdle()

    // The model-facing schema of the first request exposed the tools the turn then used.
    const firstRequest = adapter.requests[0]
    const exposed = (firstRequest?.tools ?? []).map(tool => tool.name)
    expect(exposed).toEqual(expect.arrayContaining(['read', 'write']))

    const events = contractAgent.session.snapshotEvents()
    const calls = events.filter(event => event.type === 'tool/call')
    expect(calls.map(call => call.type === 'tool/call' ? call.data.name : '')).toEqual(['read', 'write'])
    const results = events.filter(event => event.type === 'tool/result')
    expect(results).toHaveLength(2)
    for (const result of results) {
      expect(result.type === 'tool/result' ? result.data.message.isError : true).toBe(false)
    }

    // Independent inspection of the real change.
    const contractAfter = JSON.parse(await readFile(join(repos.contract, 'limits.json'), 'utf8')) as { maxRetries: number }
    expect(contractAfter.maxRetries).toBe(3)
    expect(await git(repos.contract, ['diff', '--unified=0'])).toContain('+  "maxRetries": 3')
    expect(await git(repos.consumer, ['diff'])).toBe('')

    // Separately exercise ledger persistence with a reference to an existing real write event.
    // Do not interpret this retrospective record as authorization, dispatch, or target-tool reporting.
    const writeCall = calls[1]
    if (writeCall?.type !== 'tool/call') throw new Error('the target Session did not log its write call')
    const proposal = await ctx.homeActivityResponsibilities.createProposal({
      activityId: activity.id,
      requestId: requestId(),
      coordinatingSessionId: SessionId(`cross-repo-coordinator-${randomUUID()}`),
      sourceEventSeq: 0,
      target: { workspaceId: workspaceId(), sessionId: contractAgent.session.id },
      task: 'Raise maxRetries to 3 in limits.json.',
      inScope: ['Change the shared contract value.'],
      outOfScope: ['Do not change unrelated behaviour.'],
      expectedOutcome: 'limits.json allows three retries.',
      prerequisites: [],
      conflictingWork: [],
    })
    // Exercise the store-level confirmation binding, not the authenticated Gateway route.
    await ctx.homeActivityResponsibilities.confirm({
      activityId: activity.id,
      responsibilityId: proposal.responsibilityId,
      requestId: requestId(),
      proposalFactId: proposal.id,
      proposal: proposal.proposal,
      principal: { kind: 'owner' },
    })
    // Exercise attempt/settlement persistence only; this does not deliver any prompt.
    const promptRequestId = requestId()
    await ctx.homeActivityResponsibilities.beginDispatch({
      activityId: activity.id,
      responsibilityId: proposal.responsibilityId,
      promptRequestId,
    })
    await ctx.homeActivityResponsibilities.settleDispatch({
      activityId: activity.id,
      responsibilityId: proposal.responsibilityId,
      promptRequestId,
      outcome: 'accepted',
    })
    const report = await ctx.homeActivityResponsibilities.recordTargetStatusReport({
      activityId: activity.id,
      responsibilityId: proposal.responsibilityId,
      callerSessionId: contractAgent.session.id,
      sourceEventSeq: writeCall.seq,
      status: 'ready',
      summary: 'Raised maxRetries to 3 in limits.json.',
    })
    expect(report.status).toBe('ready')
    const history = ctx.homeActivityResponsibilities.get(activity.id, proposal.responsibilityId)
    expect(history?.facts.map(fact => fact.kind)).toEqual([
      'proposed', 'confirmed', 'dispatch-attempted', 'dispatch-settled',
    ])
    expect(history?.facts.filter(fact => fact.kind === 'dispatch-attempted')).toHaveLength(1)
    const reports = ctx.homeActivityResponsibilities.listTargetStatusReports(activity.id, proposal.responsibilityId)
    expect(reports).toHaveLength(1)
    expect(reports[0]?.sourceEventSeq).toBe(writeCall.seq)
    expect(reports[0]?.summary).toContain('Raised maxRetries to 3')

  }, 120_000)
})
