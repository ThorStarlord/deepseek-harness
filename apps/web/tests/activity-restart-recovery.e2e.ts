/**
 * Persisted developmental work across a real Host restart: completed
 * responsibilities, a recovered review finding, and a saved but unconfirmed
 * corrective responsibility survive a process replacement, and only the
 * outstanding correction executes afterwards.
 */
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { executeActivityCommand, hostRpc, RestartableServer } from './support/restartable-host.ts'

type Script = readonly Record<string, unknown>[]

const CONTRACT_LIMIT = 3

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
    '  throw new Error("published configuration inconsistent: advertised " + published.dsh.limits.maxRetries + ", contract " + limits.maxRetries)',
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

/** Read the highest assistant-message seq recorded in one Session's durable log. */
async function lastAssistantSeq(home: string, sessionId: string): Promise<number | undefined> {
  const pending = [home]
  while (pending.length > 0) {
    const current = pending.pop()
    if (current === undefined) continue
    for (const entry of await readdir(current, { withFileTypes: true })) {
      const full = join(current, entry.name)
      if (entry.isDirectory()) { pending.push(full); continue }
      if (!entry.name.endsWith('.jsonl') || !full.includes(sessionId)) continue
      let best: number | undefined
      for (const line of (await readFile(full, 'utf8')).split('\n')) {
        if (!line.includes('"assistant/message"')) continue
        const record = JSON.parse(line) as { type?: string; seq?: number }
        if (record.type !== 'assistant/message' || typeof record.seq !== 'number') continue
        best = best === undefined ? record.seq : Math.max(best, record.seq)
      }
      if (best !== undefined) return best
    }
  }
  return undefined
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

  // Scripted model endpoint: two implementation turns, then the corrective turn.
  const scripts: Script[] = [
    textScript('Recommend raising the shared retry contract to ' + String(CONTRACT_LIMIT) + '.'),
    toolUseScript('read', { file_path: 'limits.json' }),
    toolUseScript('write', { file_path: 'limits.json', content: '{\n  "maxRetries": ' + String(CONTRACT_LIMIT) + '\n}\n' }),
    textScript('Raised the shared contract to ' + String(CONTRACT_LIMIT) + '.'),
    toolUseScript('read', { file_path: 'read-limits.mjs' }),
    toolUseScript('write', { file_path: 'read-limits.mjs', content: consumerSource(CONTRACT_LIMIT) }),
    textScript('Raised the consumer runtime check to ' + String(CONTRACT_LIMIT) + '.'),
    // Consumed only after the restart, by the confirmed corrective responsibility.
    toolUseScript('read', { file_path: 'package.json' }),
    toolUseScript('write', { file_path: 'package.json', content: consumerPackage(CONTRACT_LIMIT) }),
    textScript('Corrected the published configuration to ' + String(CONTRACT_LIMIT) + '.'),
  ]
  const modelRequests: string[] = []
  const model = createServer((request, response) => {
    request.resume()
    request.once('end', () => {
      modelRequests.push(new Date().toISOString())
      const script = scripts.shift()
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

  // First Host process: build the developmental state.
  const url = await server.start(0)
  const port = Number(new URL(url).port)
  const rpc = await hostRpc(url)
  async function stage(path: string, title: string): Promise<{ workspaceId: string; sessionId: string }> {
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
  const catalog = await rpc<readonly { activity?: { id: string; name: string }; id?: string; name?: string }[]>(
    'homeActivityCoordination/activities', {})
  const listed = catalog.map(item => ({ id: item.activity?.id ?? item.id, name: item.activity?.name ?? item.name }))
  const created = listed.find(item => item.name === activityName)
  if (created?.id === undefined) throw new Error('The created Activity is not in the catalog: ' + JSON.stringify(listed))
  const activity = { id: created.id }
  for (const target of [coordinator, contract, consumer]) {
    await executeActivityCommand(rpc, coordinator.sessionId, '/activity link ' + activity.id + ' workspace ' + target.workspaceId)
    await executeActivityCommand(rpc, coordinator.sessionId, '/activity link ' + activity.id + ' session ' + target.sessionId)
  }

  async function propose(target: { workspaceId: string; sessionId: string }, task: string) {
    return await rpc<{ id: string; responsibilityId: string; proposal: object }>('homeActivityCoordination/propose', {
      request: {
        activityId: activity.id, requestId: randomUUID(),
        coordinatingSessionId: coordinator.sessionId, coordinatingWorkspaceId: coordinator.workspaceId,
        sourceEventSeq: recommendationSeq,
        target: { sessionId: target.sessionId, workspaceId: target.workspaceId },
        task, inScope: [task], outOfScope: ['Do not change unrelated files or permissions.'],
        expectedOutcome: 'The requested repository change is made and reported.',
        prerequisites: [], conflictingWork: [],
      },
    })
  }

  async function dispatch(target: { workspaceId: string; sessionId: string }, proposal: { id: string; responsibilityId: string; proposal: object }) {
    return await rpc<{ outcome: string; promptRequestId: string; recorded: boolean }>('homeActivityCoordination/dispatchConfirmed', {
      request: {
        activityId: activity.id, responsibilityId: proposal.responsibilityId,
        proposalFactId: proposal.id, proposal: proposal.proposal, confirmationRequestId: randomUUID(),
      },
    })
  }

  async function history(responsibilityId: string) {
    return await rpc<{ facts: { kind: string }[] }>('homeActivityCoordination/responsibility', {
      request: { activityId: activity.id, responsibilityId },
    })
  }

  const promptReceipt = await rpc<{ accepted?: boolean }>('session/prompt', {
    request: {
      sessionId: coordinator.sessionId, requestId: randomUUID(), mode: 'queue',
      content: [{ type: 'text', text: 'Recommend the next bounded responsibility for this Activity.' }],
    },
  })
  expect(promptReceipt.accepted).toBe(true)
  await expect.poll(() => lastAssistantSeq(join(world, 'home'), coordinator.sessionId), { timeout: 90_000 })
    .toBeTypeOf('number')
  const recommendationSeq = await lastAssistantSeq(join(world, 'home'), coordinator.sessionId)
  if (recommendationSeq === undefined) throw new Error('The coordinating Session recorded no recommendation')

  const contractProposal = await propose(contract, 'Raise maxRetries to ' + String(CONTRACT_LIMIT) + ' in limits.json.')
  const consumerProposal = await propose(consumer, 'Raise the consumer runtime check to ' + String(CONTRACT_LIMIT) + '.')
  await expect.poll(() => modelRequests.length, { timeout: 90_000 }).toBe(1)

  const firstDispatch = await dispatch(contract, contractProposal)
  expect(firstDispatch).toMatchObject({ outcome: 'accepted', recorded: true })
  await expect.poll(async () => (await history(contractProposal.responsibilityId)).facts.map(fact => fact.kind),
    { timeout: 90_000 }).toContain('dispatch-settled')
  await expect.poll(() => modelRequests.length, { timeout: 90_000 }).toBe(4)

  const secondDispatch = await dispatch(consumer, consumerProposal)
  expect(secondDispatch).toMatchObject({ outcome: 'accepted', recorded: true })
  await expect.poll(async () => (await history(consumerProposal.responsibilityId)).facts.map(fact => fact.kind),
    { timeout: 90_000 }).toContain('dispatch-settled')
  await expect.poll(() => modelRequests.length, { timeout: 90_000 }).toBe(7)

  // The consumer implementation leaves an inconsistency the verifier now detects.
  expect(JSON.parse(await readFile(join(contractPath, 'limits.json'), 'utf8'))).toEqual({ maxRetries: 3 })
  expect(await readFile(join(consumerPath, 'read-limits.mjs'), 'utf8')).toBe(consumerSource(3))
  const verifyBefore = execFileSync(process.execPath, ['verify-published.mjs'], { cwd: consumerPath, encoding: 'utf8' }).toString()
  expect(verifyBefore).toBe('')

  // A saved but unconfirmed corrective responsibility derived from the actual finding.
  const contractValue = JSON.parse(await readFile(join(contractPath, 'limits.json'), 'utf8')) as { maxRetries: number }
  const publishedValue = JSON.parse(await readFile(join(consumerPath, 'package.json'), 'utf8')) as { dsh: { limits: { maxRetries: number } } }
  const finding = 'Finding: the published configuration advertises maxRetries=' + String(publishedValue.dsh.limits.maxRetries)
    + ' while the contract requires ' + String(contractValue.maxRetries) + '.'
  expect(finding).toContain('advertises maxRetries=2')
  const correctionProposal = await propose(consumer, 'Update the consumer published configuration to maxRetries=' + String(contractValue.maxRetries) + '.')
  expect((await history(correctionProposal.responsibilityId)).facts.map(fact => fact.kind)).toEqual(['proposed'])

  const before = {
    models: modelRequests.length,
    contract: git(contractPath, 'diff'),
    consumer: git(consumerPath, 'diff'),
    contractFacts: (await history(contractProposal.responsibilityId)).facts.map(fact => fact.kind),
    consumerFacts: (await history(consumerProposal.responsibilityId)).facts.map(fact => fact.kind),
  }

  // Replace the Host process against the same durable world.
  await server.stop()
  expect(server.processState()).toBe('no-child')
  const restarted = await server.start(port)
  expect(restarted).toBe(url)
  const after = await hostRpc(restarted)

  // Identities survive; completed work stays completed; outstanding work stays outstanding.
  expect((await after<{ facts: { kind: string }[] }>('homeActivityCoordination/responsibility', {
    request: { activityId: activity.id, responsibilityId: contractProposal.responsibilityId },
  })).facts.map(fact => fact.kind)).toEqual(before.contractFacts)
  expect((await after<{ facts: { kind: string }[] }>('homeActivityCoordination/responsibility', {
    request: { activityId: activity.id, responsibilityId: consumerProposal.responsibilityId },
  })).facts.map(fact => fact.kind)).toEqual(before.consumerFacts)
  expect((await after<{ facts: { kind: string }[] }>('homeActivityCoordination/responsibility', {
    request: { activityId: activity.id, responsibilityId: correctionProposal.responsibilityId },
  })).facts.map(fact => fact.kind)).toEqual(['proposed'])
  const catalogAfter = await after<readonly { activity?: { id: string } }[]>('homeActivityCoordination/activities', {})
  expect(catalogAfter.map(item => item.activity?.id)).toContain(activity.id)

  // Recovery alone runs nothing and changes nothing.
  expect(modelRequests).toHaveLength(before.models)
  expect(git(contractPath, 'diff')).toBe(before.contract)
  expect(git(consumerPath, 'diff')).toBe(before.consumer)

  // Repeating a completed confirmation must not run the target again.
  const repeated = await dispatch(contract, contractProposal)
  expect(repeated.outcome).toBe('accepted')
  expect(modelRequests).toHaveLength(before.models)

  // The outstanding corrective responsibility executes normally after confirmation.
  const correctionDispatch = await dispatch(consumer, correctionProposal)
  expect(correctionDispatch).toMatchObject({ outcome: 'accepted', recorded: true })
  await expect.poll(async () => (await after<{ facts: { kind: string }[] }>('homeActivityCoordination/responsibility', {
    request: { activityId: activity.id, responsibilityId: correctionProposal.responsibilityId },
  })).facts.map(fact => fact.kind), { timeout: 90_000 }).toEqual([
    'proposed', 'confirmed', 'dispatch-attempted', 'dispatch-settled',
  ])
  await expect.poll(() => modelRequests.length, { timeout: 90_000 }).toBe(before.models + 3)

  // Independent functional verification of the improved repository pair.
  expect(JSON.parse(await readFile(join(consumerPath, 'package.json'), 'utf8')))
    .toEqual({ name: 'consumer', dsh: { limits: { maxRetries: 3 } } })
  expect(git(consumerPath, 'diff', '--unified=0')).toContain('+      "maxRetries": 3')
  expect(execFileSync(process.execPath, ['verify-published.mjs'], { cwd: consumerPath, encoding: 'utf8' }).toString()).toBe('')
  expect(git(contractPath, 'diff')).toBe(before.contract)
}, 300_000)
