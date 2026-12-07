/**
 * Persisted developmental work across a real Host restart: completed
 * implementation responsibilities, their recovered reports, and a saved but
 * unconfirmed corrective responsibility survive replacement of the Host
 * process, and only the outstanding correction executes afterwards.
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { executeActivityCommand, hostRpc, RestartableServer, type HostRpc } from './support/restartable-host.ts'

type Script = readonly Record<string, unknown>[]

const CONTRACT_LIMIT = 3

interface History {
  readonly id: string
  readonly facts: readonly { readonly kind: string; readonly proposal?: { readonly task: string; readonly prerequisites: readonly string[] } }[]
}

interface ReconcileResult {
  readonly reportState: string
  readonly report?: {
    readonly id: string
    readonly summary: string
    readonly targetSessionId: string
    readonly sourceEventSeqs: readonly number[]
  }
}

interface WaitValue {
  readonly reason: string
  readonly output: { readonly records: readonly { readonly event: { readonly type: string; readonly seq: number; readonly data?: { readonly message?: { readonly source?: { readonly kind?: string } } } } }[] }
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', [
    '-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', ...args,
  ], { cwd, encoding: 'utf8' })
}

function consumerSource(expected: number): string {
  return [
    "import { readFileSync } from 'node:fs'",
    "const limits = JSON.parse(readFileSync(new URL('../contract/limits.json', import.meta.url), 'utf8'))",
    'const expectedRetries = ' + String(expected),
    'if (limits.maxRetries !== expectedRetries) throw new Error("retry contract mismatch")',
    'export const retries = limits.maxRetries',
    '',
  ].join('\n')
}

function consumerPackage(maxRetries: number): string {
  return ['{', '  "name": "consumer",', '  "dsh": {', '    "limits": {', '      "maxRetries": ' + String(maxRetries), '    }', '  }', '}', ''].join('\n')
}

function verifierSource(): string {
  return [
    "import { readFileSync } from 'node:fs'",
    "const limits = JSON.parse(readFileSync(new URL('../contract/limits.json', import.meta.url), 'utf8'))",
    "const published = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'))",
    'if (published.dsh.limits.maxRetries !== limits.maxRetries) {',
    '  throw new Error(',
    '    "published configuration inconsistent: advertised " + published.dsh.limits.maxRetries',
    '      + ", contract " + limits.maxRetries,',
    '  )',
    '}',
    '',
  ].join('\n')
}

/** One Anthropic-dialect assistant message carrying a single tool call. */
function toolUseScript(name: string, args: object): Script {
  const id = 'toolu_' + randomUUID().replaceAll('-', '')
  return [
    { type: 'message_start', message: { id: 'restart-' + id, model: 'mock-model', usage: { input_tokens: 3, output_tokens: 0 } } },
    { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id, name, input: {} } },
    { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: JSON.stringify(args) } },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 1 } },
    { type: 'message_stop' },
  ]
}

/** One Anthropic-dialect assistant message carrying text. */
function textScript(text: string): Script {
  return [
    { type: 'message_start', message: { id: 'restart-text', model: 'mock-model', usage: { input_tokens: 3, output_tokens: 0 } } },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text } },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 1 } },
    { type: 'message_stop' },
  ]
}

/** Address one durable Session through the product read surface. */
function address(sessionId: string): { kind: 'session'; sessionId: string } {
  return { kind: 'session', sessionId }
}

/** Read the log cursor of one Session without activating it. */
async function cursorOf(rpc: HostRpc, sessionId: string): Promise<number> {
  const page = await rpc<{ cursor: number }>('session/events', { request: { address: address(sessionId), maxMessages: 1 } })
  return page.cursor
}

/** Submit one prompt and return the model-authored assistant message it produced. */
async function ask(rpc: HostRpc, sessionId: string, text: string): Promise<{ seq: number }> {
  const afterSeq = await cursorOf(rpc, sessionId)
  const receipt = await rpc<{ accepted?: boolean }>('session/prompt', {
    request: { sessionId, requestId: randomUUID(), mode: 'queue', content: [{ type: 'text', text }] },
  })
  expect(receipt.accepted).toBe(true)
  const waited = await rpc<WaitValue>('session/wait', {
    request: { sessionId, afterSeq, maxMessages: 20, timeoutMs: 120_000 },
  })
  expect(waited.reason).toBe('idle')
  const authored = waited.output.records.find(record => record.event.type === 'assistant/message'
    && record.event.data?.message?.source?.kind === 'model')
  if (authored === undefined) throw new Error('The Session recorded no model-authored assistant message')
  return { seq: authored.event.seq }
}

/** Wait for a dispatched target turn to complete, proving it through the Session log. */
async function completedTurn(rpc: HostRpc, sessionId: string, afterSeq: number): Promise<void> {
  const waited = await rpc<WaitValue>('session/wait', {
    request: { sessionId, afterSeq, maxMessages: 20, timeoutMs: 120_000 },
  })
  expect(waited.reason).toBe('idle')
  expect(waited.output.records.some(record => record.event.type === 'assistant/message')).toBe(true)
}

it('recovers completed and outstanding developmental work across a real Host restart', async () => {
  const world = await mkdtemp(join(tmpdir(), 'dsh-activity-restart-'))
  onTestFinished(() => rm(world, { recursive: true, force: true }))
  const contractPath = join(world, 'contract')
  const consumerPath = join(world, 'consumer')
  const coordinatorPath = join(world, 'coordinator')
  await Promise.all([contractPath, consumerPath, coordinatorPath].map(path => mkdir(path, { recursive: true })))
  await writeFile(join(contractPath, 'limits.json'), '{\n  "maxRetries": 2\n}\n')
  await writeFile(join(consumerPath, 'read-limits.mjs'), consumerSource(2))
  await writeFile(join(consumerPath, 'package.json'), consumerPackage(2))
  await writeFile(join(consumerPath, 'verify-published.mjs'), verifierSource())
  for (const path of [contractPath, consumerPath]) {
    git(path, 'init', '-q')
    git(path, 'add', '.')
    git(path, 'commit', '-q', '-m', 'fixture baseline')
  }
  const runVerifier = () => spawnSync(process.execPath, ['verify-published.mjs'], { cwd: consumerPath, encoding: 'utf8' })
  const runConsumer = () => spawnSync(process.execPath, ['read-limits.mjs'], { cwd: consumerPath, encoding: 'utf8' })
  expect(runVerifier().status).toBe(0)
  expect(runConsumer().status).toBe(0)

  // Script per responsibility, selected by the task the Host actually delivers, so
  // unrelated model traffic cannot shift the tool-call sequence.
  const buckets = new Map<string, Script[]>([
    ['coordinator', [
      textScript('Recommend raising the shared retry contract to ' + String(CONTRACT_LIMIT) + '.'),
      textScript('Recommend raising the consumer runtime check to ' + String(CONTRACT_LIMIT) + '.'),
      textScript('Recommend correcting the published configuration to match the contract.'),
    ]],
    ['contract', [
      toolUseScript('read', { file_path: 'limits.json' }),
      toolUseScript('write', { file_path: 'limits.json', content: '{\n  "maxRetries": ' + String(CONTRACT_LIMIT) + '\n}\n' }),
      textScript('Raised the shared contract to ' + String(CONTRACT_LIMIT) + '.'),
    ]],
    ['consumer', [
      toolUseScript('read', { file_path: 'read-limits.mjs' }),
      toolUseScript('write', { file_path: 'read-limits.mjs', content: consumerSource(CONTRACT_LIMIT) }),
      textScript('Raised the consumer runtime check to ' + String(CONTRACT_LIMIT) + '.'),
    ]],
    ['correction', [
      toolUseScript('read', { file_path: 'package.json' }),
      toolUseScript('write', { file_path: 'package.json', content: consumerPackage(CONTRACT_LIMIT) }),
      textScript('Corrected the published configuration to ' + String(CONTRACT_LIMIT) + '.'),
    ]],
  ])
  const bucketFor = (body: string): string => {
    if (body.includes('Raise maxRetries to ')) return 'contract'
    if (body.includes('Raise the consumer runtime check')) return 'consumer'
    if (body.includes('Update the consumer published configuration')) return 'correction'
    return 'coordinator'
  }
  const model = createServer((request, response) => {
    const chunks: Buffer[] = []
    request.on('data', (chunk: Buffer) => chunks.push(chunk))
    request.once('end', () => {
      const script = buckets.get(bucketFor(Buffer.concat(chunks).toString('utf8')))?.shift()
      if (script === undefined) {
        response.writeHead(500)
        response.end('unscripted model request')
        return
      }
      response.writeHead(200, { 'content-type': 'text/event-stream' })
      response.end(script.map(event => 'data: ' + JSON.stringify(event) + '\n\n').join(''))
    })
  })
  onTestFinished(() => new Promise<void>((resolve, reject) => {
    model.close((error) => { if (error) reject(error); else resolve() })
    model.closeAllConnections()
  }))
  await new Promise<void>((resolve, reject) => {
    model.once('error', reject)
    model.listen(0, '127.0.0.1', resolve)
  })
  const modelUrl = 'http://127.0.0.1:' + String((model.address() as AddressInfo).port)

  const server = new RestartableServer(world, modelUrl)
  onTestFinished(() => server.stop())

  /** Read one responsibility history through the coordination surface. */
  async function history(rpc: HostRpc, activityId: string, responsibilityId: string): Promise<History> {
    return await rpc<History>('homeActivityCoordination/responsibility', { request: { activityId, responsibilityId } })
  }

  /** Save an advisory proposal citing one recorded recommendation. */
  async function propose(
    rpc: HostRpc,
    activityId: string,
    coordinator: { workspaceId: string; sessionId: string },
    target: { workspaceId: string; sessionId: string },
    sourceEventSeq: number,
    task: string,
    prerequisite?: string,
  ) {
    return await rpc<{ id: string; responsibilityId: string; proposal: object }>('homeActivityCoordination/propose', {
      request: {
        activityId, requestId: randomUUID(),
        coordinatingSessionId: coordinator.sessionId, coordinatingWorkspaceId: coordinator.workspaceId,
        sourceEventSeq,
        target: { sessionId: target.sessionId, workspaceId: target.workspaceId },
        task, inScope: [task], outOfScope: ['Do not change unrelated files or permissions.'],
        expectedOutcome: 'The requested repository change is made and reported.',
        prerequisites: prerequisite === undefined ? [] : [prerequisite], conflictingWork: [],
      },
    })
  }

  /** Confirm and dispatch one saved proposal. */
  async function dispatch(
    rpc: HostRpc,
    activityId: string,
    proposal: { id: string; responsibilityId: string; proposal: object },
  ) {
    return await rpc<{ outcome: string; promptRequestId: string; recorded: boolean }>('homeActivityCoordination/dispatchConfirmed', {
      request: {
        activityId, responsibilityId: proposal.responsibilityId,
        proposalFactId: proposal.id, proposal: proposal.proposal, confirmationRequestId: randomUUID(),
      },
    })
  }

  /** Recover the attributed report a target wrote for its own responsibility. */
  async function reconcile(
    rpc: HostRpc,
    activityId: string,
    responsibilityId: string,
    target: { workspaceId: string; sessionId: string },
  ): Promise<ReconcileResult> {
    return await rpc<ReconcileResult>('homeActivityCoordination/reconcileResponsibility', {
      request: { activityId, responsibilityId, workspaceId: target.workspaceId, sessionId: target.sessionId },
    })
  }

  // First Host process: build the developmental state.
  const url = await server.start(0)
  const port = Number(new URL(url).port)
  const rpc = await hostRpc(url)
  const stage = async (path: string, title: string): Promise<{ workspaceId: string; sessionId: string }> => {
    const workspace = await rpc<{ workspace?: { workspaceId: string } }>('workspace/create', { request: { path, title } })
    const workspaceId = workspace.workspace?.workspaceId
    if (workspaceId === undefined) throw new Error('workspace/create returned no identity')
    const created = await rpc<{ sessionId: string }>('session/create', { request: { workspaceId } })
    return { workspaceId, sessionId: created.sessionId }
  }
  const coordinator = await stage(coordinatorPath, 'Coordinator')
  const contract = await stage(contractPath, 'Contract')
  const consumer = await stage(consumerPath, 'Consumer')

  const activityName = 'Persistent retry contract evolution'
  await executeActivityCommand(rpc, coordinator.sessionId, '/activity create ' + JSON.stringify({
    name: activityName,
    objective: 'Raise the shared retry contract and keep its consumer consistent.',
    boundaries: { inScope: ['Update the contract, consumer and published configuration.'], outOfScope: ['Do not change permissions.'] },
  }))
  const catalog = await rpc<readonly { activity?: { id: string; name: string } }[]>('homeActivityCoordination/activities', {})
  const listed = catalog.map(item => ({ id: item.activity?.id, name: item.activity?.name }))
  const created = listed.find(item => item.name === activityName)
  if (created?.id === undefined) throw new Error('The created Activity is not in the catalog')
  const activityId: string = created.id
  for (const target of [coordinator, contract, consumer]) {
    await executeActivityCommand(rpc, coordinator.sessionId, '/activity link ' + activityId + ' workspace ' + target.workspaceId)
    await executeActivityCommand(rpc, coordinator.sessionId, '/activity link ' + activityId + ' session ' + target.sessionId)
  }

  // Each materially distinct responsibility cites its own recorded recommendation.
  const first = await ask(rpc, coordinator.sessionId, 'Recommend the contract change for this Activity.')
  const contractProposal = await propose(rpc, activityId, coordinator, contract, first.seq,
    'Raise maxRetries to ' + String(CONTRACT_LIMIT) + ' in limits.json.')
  const contractAfter = await cursorOf(rpc, contract.sessionId)
  const contractDispatch = await dispatch(rpc, activityId, contractProposal)
  expect(contractDispatch).toMatchObject({ outcome: 'accepted', recorded: true })
  await completedTurn(rpc, contract.sessionId, contractAfter)
  const contractReconcile = await reconcile(rpc, activityId, contractProposal.responsibilityId, contract)
  expect(contractReconcile.reportState).toBe('reported')
  expect(contractReconcile.report?.summary.length).toBeGreaterThan(0)
  expect(contractReconcile.report?.targetSessionId).toBe(contract.sessionId)

  const second = await ask(rpc, coordinator.sessionId, 'Recommend the consumer change that follows from the contract report.')
  expect(second.seq).toBeGreaterThan(first.seq)
  const consumerProposal = await propose(rpc, activityId, coordinator, consumer, second.seq,
    'Raise the consumer runtime check to ' + String(CONTRACT_LIMIT) + '.')
  const consumerAfter = await cursorOf(rpc, consumer.sessionId)
  const consumerDispatch = await dispatch(rpc, activityId, consumerProposal)
  expect(consumerDispatch).toMatchObject({ outcome: 'accepted', recorded: true })
  await completedTurn(rpc, consumer.sessionId, consumerAfter)
  const consumerReconcile = await reconcile(rpc, activityId, consumerProposal.responsibilityId, consumer)
  expect(consumerReconcile.reportState).toBe('reported')
  expect(consumerReconcile.report?.targetSessionId).toBe(consumer.sessionId)

  // The implementation is real and leaves a detectable inconsistency.
  expect(JSON.parse(await readFile(join(contractPath, 'limits.json'), 'utf8'))).toEqual({ maxRetries: 3 })
  expect(await readFile(join(consumerPath, 'read-limits.mjs'), 'utf8')).toContain('const expectedRetries = 3')
  const inconsistent = runVerifier()
  expect(inconsistent.status).not.toBe(0)
  expect(inconsistent.stderr).toContain('published configuration inconsistent')

  // The finding is derived from the files the responsibilities actually produced.
  const contractValue = (JSON.parse(await readFile(join(contractPath, 'limits.json'), 'utf8')) as { maxRetries: number }).maxRetries
  const publishedValue = (JSON.parse(await readFile(join(consumerPath, 'package.json'), 'utf8')) as { dsh: { limits: { maxRetries: number } } })
    .dsh.limits.maxRetries
  const finding = 'Finding: the published configuration advertises maxRetries=' + String(publishedValue)
    + ' while the contract requires ' + String(contractValue) + '.'
  expect(finding).toContain('advertises maxRetries=2')

  const third = await ask(rpc, coordinator.sessionId, 'A review returned: ' + finding + ' Recommend the correction.')
  expect(third.seq).toBeGreaterThan(second.seq)
  const correctionProposal = await propose(rpc, activityId, coordinator, consumer, third.seq,
    'Update the consumer published configuration to maxRetries=' + String(contractValue) + '.', finding)
  expect(correctionProposal.proposal).toMatchObject({ prerequisites: [finding] })
  expect((await history(rpc, activityId, correctionProposal.responsibilityId)).facts.map(fact => fact.kind)).toEqual(['proposed'])

  const before = {
    activityId,
    contractFacts: (await history(rpc, activityId, contractProposal.responsibilityId)).facts.map(fact => fact.kind),
    consumerFacts: (await history(rpc, activityId, consumerProposal.responsibilityId)).facts.map(fact => fact.kind),
    reportIds: [contractReconcile.report?.id, consumerReconcile.report?.id],
    correction: correctionProposal.responsibilityId,
    contractDiff: git(contractPath, 'diff'),
    consumerDiff: git(consumerPath, 'diff'),
  }
  const contractCursorBefore = await cursorOf(rpc, contract.sessionId)
  const consumerCursorBefore = await cursorOf(rpc, consumer.sessionId)
  const correctionCursorBefore = await cursorOf(rpc, consumer.sessionId)

  // Replace the Host process against the same durable world.
  await server.stop()
  expect(server.processState()).toBe('no-child')
  const restarted = await server.start(port)
  expect(restarted).toBe(url)
  const after = await hostRpc(restarted)

  // Identities, histories and attributed reports survive.
  const catalogAfter = await after<readonly { activity?: { id: string } }[]>('homeActivityCoordination/activities', {})
  expect(catalogAfter.map(item => item.activity?.id)).toContain(before.activityId)
  expect((await history(after, activityId, contractProposal.responsibilityId)).facts.map(fact => fact.kind)).toEqual(before.contractFacts)
  expect((await history(after, activityId, consumerProposal.responsibilityId)).facts.map(fact => fact.kind)).toEqual(before.consumerFacts)
  const contractAgain = await reconcile(after, activityId, contractProposal.responsibilityId, contract)
  expect(contractAgain.reportState).toBe('reported')
  expect(contractAgain.report?.id).toBe(before.reportIds[0])
  expect(contractAgain.report?.sourceEventSeqs).toEqual(contractReconcile.report?.sourceEventSeqs)

  // The unconfirmed corrective proposal survives with its supporting prerequisite.
  const correctionAfter = await history(after, activityId, correctionProposal.responsibilityId)
  expect(correctionAfter.facts.map(fact => fact.kind)).toEqual(['proposed'])
  expect(correctionAfter.facts[0]?.proposal?.prerequisites).toEqual([finding])
  expect(correctionAfter.facts[0]?.proposal?.task).toBe('Update the consumer published configuration to maxRetries=' + String(contractValue) + '.')

  // Passive recovery alone runs nothing and changes nothing.
  const passiveContract = await after<WaitValue>('session/wait', {
    request: { sessionId: contract.sessionId, afterSeq: contractCursorBefore, timeoutMs: 2_000 },
  })
  expect(passiveContract.reason).toBe('timeout')
  expect(passiveContract.output.records).toEqual([])
  expect(git(contractPath, 'diff')).toBe(before.contractDiff)
  expect(git(consumerPath, 'diff')).toBe(before.consumerDiff)
  expect(runVerifier().status).not.toBe(0)

  // A replayed confirmation reuses its dispatch identity without a second target turn.
  const replayed = await dispatch(after, activityId, contractProposal)
  expect(replayed).toMatchObject({ outcome: 'accepted', promptRequestId: contractDispatch.promptRequestId })
  expect((await history(after, activityId, contractProposal.responsibilityId)).facts.filter(fact => fact.kind === 'dispatch-attempted'))
    .toHaveLength(1)
  const replayedWait = await after<WaitValue>('session/wait', {
    request: { sessionId: contract.sessionId, afterSeq: contractCursorBefore, timeoutMs: 2_000 },
  })
  expect(replayedWait.output.records).toEqual([])

  // The outstanding corrective responsibility executes through the ordinary path.
  const correctionDispatch = await dispatch(after, activityId, correctionProposal)
  expect(correctionDispatch).toMatchObject({ outcome: 'accepted', recorded: true })
  expect(correctionDispatch.promptRequestId).not.toBe(consumerDispatch.promptRequestId)
  await completedTurn(after, consumer.sessionId, correctionCursorBefore)
  expect((await history(after, activityId, correctionProposal.responsibilityId)).facts.map(fact => fact.kind))
    .toEqual(['proposed', 'confirmed', 'dispatch-attempted', 'dispatch-settled'])
  const correctionReconcile = await reconcile(after, activityId, correctionProposal.responsibilityId, consumer)
  expect(correctionReconcile.reportState).toBe('reported')
  expect(correctionReconcile.report?.summary).toContain('published configuration')

  // Independent functional verification of the improved repository pair.
  expect(JSON.parse(await readFile(join(consumerPath, 'package.json'), 'utf8')))
    .toEqual({ name: 'consumer', dsh: { limits: { maxRetries: 3 } } })
  expect(git(consumerPath, 'diff', '--unified=0')).toContain('+      "maxRetries": 3')
  expect(runVerifier().status).toBe(0)
  expect(runConsumer().status).toBe(0)
  expect(git(contractPath, 'diff')).toBe(before.contractDiff)
}, 300_000)
