/**
 * The owner-facing review-to-correction transition: an independently assigned
 * review responsibility returns a finding derived from real tool results, the
 * owner shares that report into the coordinator conversation through the product's
 * report control, the coordinator recommends a correction from the delivered
 * evidence, and the owner authorizes it through the assembled dialog.
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Browser, Page } from 'playwright'
import { chromium } from 'playwright'
import { afterAll, beforeAll, describe, expect, it, onTestFailed } from 'vitest'
import { Peer } from '@deepseek-ai/dsh-client-connection'
import { LlmAdapter, ToolCallId, resolveRetryPolicy } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, LlmModelInfo, LlmResolvedModelInfo, StreamChunk } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { ActivityId } from '@deepseek-ai/dsh-home-activity'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { launchWebScaffold, readPersistedEvents, type WebScaffold } from './scaffold.ts'
import { newEnglishPage, saveFailureShot } from './support.ts'

/** Poll one condition with real waiting; Vitest's expect.poll is test-scoped only. */
async function waitUntil(check: () => Promise<boolean>, timeoutMs: number, label: string): Promise<void> {
  const until = Date.now() + timeoutMs
  while (Date.now() < until) {
    if (await check()) return
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  throw new Error('Timed out waiting for ' + label)
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', ...args], { cwd, encoding: 'utf8' })
}

function consumerSource(expected: number): string {
  return [
    "import { readFileSync } from 'node:fs'",
    "const limits = JSON.parse(readFileSync(new URL('../contract/limits.json', import.meta.url), 'utf8'))",
    'const expectedRetries = ' + String(expected),
    'if (limits.maxRetries !== expectedRetries) throw new Error("retry contract mismatch")',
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
    '  throw new Error("published configuration inconsistent: advertised " + published.dsh.limits.maxRetries',
    '    + ", contract " + limits.maxRetries)',
    '}',
    '',
  ].join('\n')
}

class ScriptedAdapter extends LlmAdapter {
  readonly steps: Array<(options: GenerateOptions) => readonly StreamChunk[]> = []
  override providerRetryPolicy(_provider: string): ReturnType<typeof resolveRetryPolicy> {
    return resolveRetryPolicy({ mode: 'normal', maxRetries: 0 }, 'evidence-driven supervision candidate')
  }

  override listModels(provider: string): Promise<readonly LlmModelInfo[]> {
    return Promise.resolve([{ provider, id: 'fixture', name: 'Supervision fixture' }])
  }

  override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    return Promise.resolve({ provider, id: model, name: 'Supervision fixture', context: { contextWindow: 128_000 } })
  }

  override async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    const step = this.steps.shift()
    if (step === undefined) throw new Error('Unscripted supervision model request')
    for (const chunk of step(options)) {
      options.signal?.throwIfAborted()
      yield chunk
    }
  }
}

function textChunks(text: string): readonly StreamChunk[] {
  return [
    { type: 'block-start', index: 0, blockType: 'text' },
    { type: 'text-delta', index: 0, text },
    { type: 'block-end', index: 0, block: { type: 'text', text } },
    { type: 'usage', usage: { inputTokens: 10, outputTokens: text.length } },
    { type: 'finish', reason: { kind: 'stop' } },
  ]
}

function toolChunks(name: string, args: object): readonly StreamChunk[] {
  const id = ToolCallId('call_' + randomUUID().replaceAll('-', ''))
  const argumentsJson = JSON.stringify(args)
  return [
    { type: 'block-start', index: 0, blockType: 'tool-call' },
    { type: 'tool-call-delta', index: 0, id, name, argumentsDelta: argumentsJson },
    { type: 'block-end', index: 0, block: { type: 'tool-call', id, name, arguments: argumentsJson } },
    { type: 'usage', usage: { inputTokens: 10, outputTokens: 5 } },
    { type: 'finish', reason: { kind: 'tool-calls' } },
  ]
}

function structuredMessage(payload: unknown): string {
  return ['I recommend this bounded correction.', '', '```dsh-activity-responsibility-proposal',
    JSON.stringify(payload), '```'].join('\n')
}

/** The highest captured number for one pattern, used as the value the target actually read. */
function lastNumber(pattern: RegExp, text: string): number {
  const matches = [...text.matchAll(new RegExp(pattern.source, 'gu'))]
  const last = matches.at(-1)?.[1]
  return last === undefined ? Number.NaN : Number(last)
}

describe('web e2e: evidence-driven review-to-correction supervision', () => {
  let scaffold: WebScaffold
  let browser: Browser
  let page: Page
  let root: string | undefined
  let activityId: ActivityId
  let coordinator: { workspaceId: WorkspaceId; sessionId: SessionId }
  let consumer: { workspaceId: WorkspaceId; sessionId: SessionId }
  let review: { workspaceId: WorkspaceId; sessionId: SessionId }
  let finding = ''
  let reviewResponsibilityId = ''
  const coordinatorAdapter = new ScriptedAdapter()
  const contractAdapter = new ScriptedAdapter()
  const consumerAdapter = new ScriptedAdapter()
  const reviewAdapter = new ScriptedAdapter()

  beforeAll(async () => {
    scaffold = await launchWebScaffold({ compareReplaySession: false })
    const ctx = scaffold.ctx
    const peer = new Peer(ctx, { principal: { kind: 'owner' } })
    const invoke = async <T>(namespace: string, method: string, request: object): Promise<T> =>
      await ctx.typertGateway.invoke({ peer, namespace, method, args: { request } }) as T

    root = await mkdtemp(join(tmpdir(), 'dsh-review-supervision-'))
    const contractPath = join(root, 'contract')
    const consumerPath = join(root, 'consumer')
    await mkdir(contractPath)
    await mkdir(consumerPath)
    await writeFile(join(contractPath, 'limits.json'), '{\n  "maxRetries": 2\n}\n')
    await writeFile(join(consumerPath, 'read-limits.mjs'), consumerSource(2))
    await writeFile(join(consumerPath, 'package.json'), consumerPackage(2))
    await writeFile(join(consumerPath, 'verify-published.mjs'), verifierSource())
    for (const path of [contractPath, consumerPath]) {
      git(path, 'init', '-q')
      git(path, 'add', '.')
      git(path, 'commit', '-q', '-m', 'fixture baseline')
    }

    expect(execFileSync(process.execPath, ['verify-published.mjs'], { cwd: consumerPath, encoding: 'utf8' })).toBe('')

    const stage = async (path: string, title: string, provider: string, adapter: ScriptedAdapter) => {
      ctx.llm.registerAdapter([provider], adapter as never)
      const workspace = await ctx.workspaceRegistry.create(path, title)
      const created = await invoke<{ sessionId: SessionId }>('session', 'create', { workspaceId: workspace.id })
      await invoke('session', 'selectModel', { sessionId: created.sessionId, provider, model: 'fixture' })
      await workspace.attachSession(created.sessionId as SessionId)
      return { workspaceId: workspace.id, sessionId: created.sessionId as SessionId, path }
    }
    const coordinatorPath = join(root, 'coordinator')
    await mkdir(coordinatorPath)
    const contract = await stage(contractPath, 'Contract', 'supervision-contract', contractAdapter)
    consumer = await stage(consumerPath, 'Consumer', 'supervision-consumer', consumerAdapter)
    review = await stage(consumerPath, 'Consumer', 'supervision-review', reviewAdapter)
    // Staged last so the assembled product restores the coordinating Session.
    coordinator = await stage(coordinatorPath, 'Coordinator', 'supervision-coordinator', coordinatorAdapter)

    const activity = await ctx.homeActivities.create({
      name: 'Published retry configuration',
      objective: 'Keep the consumer published configuration consistent with the shared contract.',
      boundaries: { inScope: ['Update the contract, runtime check and published configuration.'], outOfScope: ['Do not change permissions.'] },
    })
    activityId = activity.id
    for (const target of [coordinator, contract, consumer, review]) {
      await ctx.homeActivityAssociations.linkWorkspace(activityId, target.workspaceId)
      await ctx.homeActivityAssociations.linkSession(activityId, target.sessionId)
    }

    coordinatorAdapter.steps.push(() => textChunks('Recommend the next bounded change for this Activity.'))
    await invoke('session', 'prompt', {
      sessionId: coordinator.sessionId, requestId: randomUUID(), mode: 'queue',
      content: [{ type: 'text', text: 'Recommend the next bounded change.' }],
    })
    await waitUntil(async () => (ctx.agents.get(coordinator.sessionId)?.session.snapshotEvents() ?? [])
      .some(event => event.type === 'assistant/message'), 90_000, 'the coordinator recommendation')
    const recommendationSeq = (ctx.agents.get(coordinator.sessionId)?.session.snapshotEvents() ?? [])
      .findLast(event => event.type === 'assistant/message')?.seq
    if (recommendationSeq === undefined) throw new Error('The coordinator recorded no recommendation')

    const propose = async (target: { workspaceId: WorkspaceId; sessionId: SessionId }, task: string, prerequisite?: string) =>
      await invoke<{ id: string; responsibilityId: string; proposal: object }>('homeActivityCoordination', 'propose', {
        activityId, requestId: randomUUID(),
        coordinatingSessionId: coordinator.sessionId, coordinatingWorkspaceId: coordinator.workspaceId,
        sourceEventSeq: recommendationSeq,
        target: { sessionId: target.sessionId, workspaceId: target.workspaceId },
        task, inScope: [task], outOfScope: ['Do not change unrelated files.'],
        expectedOutcome: 'The requested change is made and reported.',
        prerequisites: prerequisite === undefined ? [] : [prerequisite], conflictingWork: [],
      })
    const dispatch = async (proposal: { id: string; responsibilityId: string; proposal: object }) =>
      await invoke<{ outcome: string }>('homeActivityCoordination', 'dispatchConfirmed', {
        activityId, responsibilityId: proposal.responsibilityId,
        proposalFactId: proposal.id, proposal: proposal.proposal, confirmationRequestId: randomUUID(),
      })
    const waitIdle = async (sessionId: SessionId): Promise<void> => {
      await waitUntil(async () => {
        const events = ctx.agents.get(sessionId)?.session.snapshotEvents() ?? []
        const lastStart = events.findLast(event => event.type === 'turn/start')?.seq ?? -1
        const lastEnd = events.findLast(event => event.type === 'turn/end')?.seq ?? -1
        return lastStart >= 0 && lastEnd > lastStart
      }, 90_000, 'the target turn to finish')
    }

    // Implementation responsibilities run for real, leaving a genuine inconsistency.
    contractAdapter.steps.push(
      () => toolChunks('read', { file_path: 'limits.json' }),
      () => toolChunks('write', { file_path: 'limits.json', content: '{\n  "maxRetries": 3\n}\n' }),
      () => textChunks('Raised the shared contract to 3.'),
    )
    await dispatch(await propose(contract, 'Raise maxRetries to 3 in limits.json.'))
    await waitIdle(contract.sessionId)
    consumerAdapter.steps.push(
      () => toolChunks('read', { file_path: 'read-limits.mjs' }),
      () => toolChunks('write', { file_path: 'read-limits.mjs', content: consumerSource(3) }),
      () => textChunks('Raised the consumer runtime check to 3.'),
    )
    await dispatch(await propose(consumer, 'Raise the consumer runtime check to 3.'))
    await waitIdle(consumer.sessionId)

    const inconsistent = spawnSync(process.execPath, ['verify-published.mjs'], { cwd: consumerPath, encoding: 'utf8' })
    expect(inconsistent.status).toBe(1)
    expect(inconsistent.stderr).toContain('published configuration inconsistent: advertised 2, contract 3')

    // An independently assigned review responsibility inspects the real files.
    const reviewProposal = await propose(review, 'Review the consumer implementation against the shared contract.')
    reviewResponsibilityId = reviewProposal.responsibilityId
    reviewAdapter.steps.push(
      () => toolChunks('read', { file_path: 'read-limits.mjs' }),
      () => toolChunks('read', { file_path: 'package.json' }),
      (options) => {
        const seen = JSON.stringify(options.messages)
        const runtime = lastNumber(/expectedRetries = (\d+)/u, seen)
        const published = lastNumber(/\\"maxRetries\\":\s*(\d+)/u, seen)
        if (!Number.isFinite(runtime) || !Number.isFinite(published)) {
          throw new Error('The review could not observe both values from its reads')
        }
        finding = 'Finding: the published configuration advertises maxRetries=' + String(published)
          + ' while the runtime check requires ' + String(runtime) + '.'
        const id = /Responsibility ID: ([0-9a-f-]{36})/u.exec(seen)?.[1]
        if (id !== reviewProposal.responsibilityId) throw new Error('Review assignment identity missing or incorrect')
        return toolChunks('report_activity_responsibility_status', {
          activityId, responsibilityId: id, status: 'ready', summary: finding,
        })
      },
      () => textChunks(finding),
    )
    await dispatch(reviewProposal)
    await waitIdle(review.sessionId)
    expect(finding).toContain('advertises maxRetries=2')

    browser = await chromium.launch()
    page = await newEnglishPage(browser)
    await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
    await page.waitForSelector('[class*="frame"]', { timeout: 30_000 })
    // Ordinary sidebar navigation to the exact coordinating Session.
    const workspaceRow = page.locator('[data-row-key="workspace:' + coordinator.workspaceId + '"]')
    await workspaceRow.waitFor({ timeout: 30_000 })
    if (await workspaceRow.getAttribute('aria-expanded') !== 'true') await workspaceRow.click()
    const sessionRow = page.locator('[data-row-key="session:' + coordinator.sessionId + '"]')
    await sessionRow.waitFor({ timeout: 30_000 })
    await sessionRow.click()
    await waitUntil(async () => await sessionRow.getAttribute('aria-selected') === 'true', 20_000, 'the coordinator Session selection')
    await waitUntil(async () => (await page.locator('body').innerText()).includes('Recommend the next bounded change for this Activity.'),
      30_000, 'the recorded coordinator message')
  }, 240_000)

  afterAll(async () => {
    await browser?.close()
    await scaffold?.close()
    if (root !== undefined) await rm(root, { recursive: true, force: true })
  })

  it('shares the returned review finding and authorizes the correction it implies', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-review-correction'))
    const ctx = scaffold.ctx
    // The coordinator records one recommendation so the dialog can open from a message.
    coordinatorAdapter.steps.push(() => textChunks('Recommend one bounded next step for this Activity.'))
    await ctx.typertGateway.invoke({
      peer: new Peer(ctx, { principal: { kind: 'owner' } }),
      namespace: 'session', method: 'prompt',
      args: {
        request: {
          sessionId: coordinator.sessionId, requestId: randomUUID(), mode: 'queue',
          content: [{ type: 'text', text: 'Recommend one bounded next step.' }],
        },
      },
    } as never)
    await expect.poll(async () => JSON.stringify(await readPersistedEvents(scaffold, coordinator.sessionId)), { timeout: 30_000 })
      .toContain('Recommend one bounded next step for this Activity.')

    const action = page.getByRole('button', { name: 'Propose responsibility', exact: true }).last()
    await action.waitFor({ timeout: 30_000 })
    await action.click()
    const dialog = page.getByRole('dialog', { name: 'Create from this recommendation' })
    await dialog.waitFor({ timeout: 10_000 })
    await dialog.getByRole('combobox', { name: 'Activity' }).selectOption(activityId)

    // The returned review finding appears in the Activity history with its attribution.
    const reviewHistory = ctx.homeActivityResponsibilities.list(activityId).find(history => history.id === reviewResponsibilityId)
    if (reviewHistory === undefined) throw new Error('Review responsibility history missing')
    const reports = ctx.homeActivityResponsibilities.listTargetStatusReports(activityId, reviewHistory.id)
    expect(reports).toHaveLength(1)
    const returnedReport = reports[0]
    if (returnedReport === undefined) throw new Error('Review report missing')
    expect(returnedReport).toMatchObject({ targetSessionId: review.sessionId, responsibilityId: reviewHistory.id, summary: finding })
    const responsibility = dialog.locator('details').filter({ hasText: reviewHistory.id })
    await responsibility.waitFor({ timeout: 30_000 })
    expect(await responsibility.count()).toBe(1)
    await responsibility.locator('summary').click()
    await responsibility.getByText(finding, { exact: true }).waitFor({ timeout: 20_000 })
    // One deliberate sharing path. The coordinator's corrective step is queued
    // before the share so the delivered report is what the model reasons over.
    coordinatorAdapter.steps.push((options) => {
      const delivered = options.messages
        .flatMap(message => message.role === 'user' ? message.content.flatMap(block =>
          block.type === 'text' && block.text.includes('user-selected-activity-responsibility-history') ? [block.text] : []) : [])
        .at(-1)
      if (delivered === undefined) throw new Error('No delivered report evidence')
      const start = delivered.lastIndexOf('\n{')
      if (start < 0) throw new Error('No report payload')
      const payload = JSON.parse(delivered.slice(start + 1)) as { statusReports: Array<{ summary: string }> }
      expect(payload).toMatchObject({
        recordType: 'user-selected-activity-responsibility-history',
        coordinatorSessionId: coordinator.sessionId,
        activity: { id: activityId },
        responsibility: { id: reviewHistory.id },
        statusReports: [{
          id: returnedReport.id, targetSessionId: review.sessionId, sourceEventSeq: returnedReport.sourceEventSeq, summary: finding,
        }],
      })
      const deliveredFinding = payload.statusReports[0]?.summary
      if (deliveredFinding === undefined) throw new Error('No delivered finding')
      const published = lastNumber(/advertises maxRetries=(\d+)/u, deliveredFinding)
      const required = lastNumber(/requires (\d+)/u, deliveredFinding)
      if (!Number.isFinite(published) || !Number.isFinite(required)) {
        throw new Error('The delivered report carried no observed values')
      }
      return textChunks(structuredMessage({
        recordType: 'activity-responsibility-proposal',
        schemaVersion: 1,
        target: 'Consumer',
        proposal: {
          task: 'Update the consumer published configuration to maxRetries=' + String(required) + '.',
          inScope: ['Change the published retry limit only.'],
          outOfScope: ['Do not change the contract or the runtime check.'],
          expectedOutcome: 'The published configuration matches the shared contract.',
          prerequisites: ['Review finding: ' + deliveredFinding],
          conflictingWork: [],
        },
      }))
    })
    // Exercise ordinary pointer actionability; never hide a UI defect with force.
    await responsibility.getByRole('button', { name: 'Ask coordinator to review this target report' }).click()

    // Exactly one report-sharing message reaches the coordinator, with identity and attribution.
    const shareCount = async (): Promise<number> => (await readPersistedEvents(scaffold, coordinator.sessionId))
      .flatMap(event => event.type === 'user/message' ? event.data.content.flatMap(block =>
        block.type === 'text' && block.text.includes('user-selected-activity-responsibility-history') ? [block.text] : []) : [])
      .length
    await waitUntil(async () => await shareCount() === 1, 30_000, 'the shared review report')
    await new Promise(resolve => setTimeout(resolve, 500))
    expect(await shareCount()).toBe(1)
    const shared = (await readPersistedEvents(scaffold, coordinator.sessionId))
      .flatMap(event => event.type === 'user/message' ? event.data.content.flatMap(block =>
        block.type === 'text' && block.text.includes('user-selected-activity-responsibility-history') ? [block.text] : []) : [])
      .join('\n')
    const payloadStart = shared.lastIndexOf('\n{')
    expect(payloadStart).toBeGreaterThanOrEqual(0)
    expect(JSON.parse(shared.slice(payloadStart + 1))).toMatchObject({
      recordType: 'user-selected-activity-responsibility-history',
      coordinatorSessionId: coordinator.sessionId,
      activity: { id: activityId },
      responsibility: {
        id: reviewHistory.id,
        proposal: { proposal: { target: { workspaceId: review.workspaceId, sessionId: review.sessionId } } },
      },
      statusReports: [{
        id: returnedReport.id, targetSessionId: review.sessionId, sourceEventSeq: returnedReport.sourceEventSeq, summary: finding,
      }],
    })

    // Close the dialog so the coordinator's new recommendation is actionable in the timeline.
    await dialog.getByRole('button', { name: 'Cancel' }).click()

    // The coordinator's structured correction renders in the timeline.
    const correctiveAction = page.getByRole('button', { name: 'Review proposed responsibility', exact: true }).last()
    await expect.poll(async () => await correctiveAction.count(), { timeout: 30_000 }).toBeGreaterThan(0)
    await correctiveAction.click()
    const correctiveDialog = page.getByRole('dialog', { name: 'Create from this recommendation' })
    await correctiveDialog.waitFor({ timeout: 10_000 })
    const task = 'Update the consumer published configuration to maxRetries=3.'
    await expect.poll(async () => await correctiveDialog.getByLabel('Task').inputValue(), { timeout: 20_000 }).toBe(task)
    expect(await correctiveDialog.getByLabel('In scope (one item per line)').inputValue())
      .toBe('Change the published retry limit only.')
    expect(await correctiveDialog.getByLabel('Out of scope (one item per line)').inputValue())
      .toBe('Do not change the contract or the runtime check.')
    expect(await correctiveDialog.getByLabel('Expected outcome').inputValue())
      .toBe('The published configuration matches the shared contract.')
    expect(await correctiveDialog.getByLabel('Prerequisites (one item per line)').inputValue())
      .toBe('Review finding: ' + finding)
    expect(await correctiveDialog.getByLabel('Conflicting work to account for (one item per line)').inputValue()).toBe('')

    // No target is authorized on the owner's behalf, and the exact Session is chosen.
    for (const radio of await correctiveDialog.getByRole('radio').all()) expect(await radio.isChecked()).toBe(false)
    const save = correctiveDialog.getByRole('button', { name: 'Save advisory proposal' })
    expect(await save.isDisabled()).toBe(true)
    await correctiveDialog.getByRole('radio', { name: new RegExp(String(consumer.sessionId), 'u') }).check()
    expect(await save.isEnabled()).toBe(true)
    await save.click()
    await correctiveDialog.getByRole('heading', { name: 'Confirm exact responsibility' }).waitFor({ timeout: 10_000 })
    const confirmation = correctiveDialog.locator('section[aria-label="Confirm exact responsibility"]')
    expect(await confirmation.innerText()).toContain(String(consumer.sessionId))

    const savedCorrection = ctx.homeActivityResponsibilities.list(activityId)
      .find(history => history.proposal?.proposal?.task === task)
    if (savedCorrection === undefined) throw new Error('The corrective responsibility was not saved')
    // The corrected value comes from the responsibility the owner actually authorized.
    const requiredValue = Number(/maxRetries=(\d+)/u.exec(savedCorrection.proposal.proposal.task)?.[1])
    expect(requiredValue).toBe(3)
    expect(savedCorrection.facts.map(fact => fact.kind)).toEqual(['proposed'])
    expect(await readFile(join(root ?? '', 'consumer', 'package.json'), 'utf8')).toBe(consumerPackage(2))

    // The target performs the correction with native tools and reports it natively.
    consumerAdapter.steps.push(
      () => toolChunks('read', { file_path: 'package.json' }),
      () => toolChunks('write', { file_path: 'package.json', content: consumerPackage(requiredValue) }),
      () => toolChunks('report_activity_responsibility_status', {
        activityId, responsibilityId: savedCorrection.id,
        status: 'ready', summary: 'Corrected the published configuration to maxRetries=3.',
      }),
      () => textChunks('Corrected the published configuration.'),
    )
    await correctiveDialog.getByRole('button', { name: 'Confirm and send to this Session' }).click()

    await waitUntil(async () => ctx.homeActivityResponsibilities
      .listTargetStatusReports(activityId, savedCorrection.id).length === 1, 90_000, 'the corrective report')
    expect(ctx.homeActivityResponsibilities.get(activityId, savedCorrection.id)?.facts.map(fact => fact.kind))
      .toEqual(['proposed', 'confirmed', 'dispatch-attempted', 'dispatch-settled'])

    // Independent functional verification of the corrected repository pair.
    const consumerPath = join(root ?? '', 'consumer')
    expect(JSON.parse(await readFile(join(consumerPath, 'package.json'), 'utf8')))
      .toEqual({ name: 'consumer', dsh: { limits: { maxRetries: 3 } } })
    expect(execFileSync(process.execPath, ['verify-published.mjs'], { cwd: consumerPath, encoding: 'utf8' })).toBe('')
    expect(JSON.parse(await readFile(join(root ?? '', 'contract', 'limits.json'), 'utf8'))).toEqual({ maxRetries: 3 })
    expect(git(consumerPath, 'diff', '--unified=0')).toContain('+      "maxRetries": 3')
  }, 240_000)
})

