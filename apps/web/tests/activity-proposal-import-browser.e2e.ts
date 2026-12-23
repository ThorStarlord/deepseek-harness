/**
 * The owner-facing structured responsibility journey in the assembled Web product:
 * a model-authored proposal is imported into the real dialog, given an explicit
 * target, saved as advisory, separately confirmed, dispatched, and executed by the
 * target Session, whose attributed report is then recovered.
 */
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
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
import { launchWebScaffold, type WebScaffold } from './scaffold.ts'
import { connectFreshWorkspace, newEnglishPage, saveFailureShot } from './support.ts'


/** Serve one scripted assistant reply per model request through the real transport. */
class ScriptedAdapter extends LlmAdapter {
  readonly steps: Array<(options: GenerateOptions) => readonly StreamChunk[]> = []

  override providerRetryPolicy(_provider: string): ReturnType<typeof resolveRetryPolicy> {
    return resolveRetryPolicy({ mode: 'normal', maxRetries: 0 }, 'structured proposal browser candidate')
  }

  override listModels(provider: string): Promise<readonly LlmModelInfo[]> {
    return Promise.resolve([{ provider, id: 'fixture', name: 'Structured fixture' }])
  }

  override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    return Promise.resolve({ provider, id: model, name: 'Structured fixture', context: { contextWindow: 128_000 } })
  }

  override async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    const step = this.steps.shift()
    if (step === undefined) throw new Error('Unscripted structured model request')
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
    conflictingWork: ['An earlier summary request on the same Session is still unresolved.'],
    conflictingWorkNote: 'Confirm with the owner before re-dispatching the same Session.',
  },
}
const EDITED_TASK = 'Summarize the Auteur Session history and name exactly what remains unresolved.'

function structuredMessage(payload: unknown): string {
  return ['I recommend this bounded responsibility.', '', '```dsh-activity-responsibility-proposal',
    JSON.stringify(payload), '```'].join('\n')
}

describe('web e2e: structured responsibility journey through the assembled product', () => {
  let scaffold: WebScaffold
  let browser: Browser
  let page: Page
  let scratchRoot: string | undefined
  let activityId: ActivityId
  let coordinator: { workspaceId: WorkspaceId; sessionId: SessionId }
  let auteur: { workspaceId: string; id: SessionId; title: string }
  const coordinatorAdapter = new ScriptedAdapter()
  const targetAdapter = new ScriptedAdapter()

  beforeAll(async () => {
    scaffold = await launchWebScaffold({ compareReplaySession: false })
    const ctx = scaffold.ctx
    const peer = new Peer(ctx, { principal: { kind: 'owner' } })
    const invoke = async <T>(namespace: string, method: string, request: object): Promise<T> =>
      await ctx.typertGateway.invoke({ peer, namespace, method, args: { request } }) as T

    scratchRoot = await mkdtemp(join(tmpdir(), 'dsh-proposal-browser-'))
    const auteurPath = join(scratchRoot, 'auteur')
    const otherPath = join(scratchRoot, 'sensemaking')
    await mkdir(auteurPath)
    await mkdir(otherPath)

    // Every Workspace, Session and link exists before the client boots.
    const coordinatorWorkspace = await ctx.workspaceRegistry.create(scaffold.workspaceCwd, 'Coordinator')
    coordinator = {
      workspaceId: coordinatorWorkspace.id,
      sessionId: (await invoke<{ sessionId: SessionId }>('session', 'create', { workspaceId: coordinatorWorkspace.id })).sessionId,
    }
    await coordinatorWorkspace.attachSession(coordinator.sessionId as SessionId)
    ctx.llm.registerAdapter(['structured-target'], targetAdapter as never)
    const auteurWorkspace = await ctx.workspaceRegistry.create(auteurPath, 'Auteur')
    const auteurId = (await invoke<{ sessionId: SessionId }>('session', 'create', { workspaceId: auteurWorkspace.id })).sessionId
    await invoke('session', 'selectModel', { sessionId: auteurId, provider: 'structured-target', model: 'fixture' })
    await auteurWorkspace.attachSession(auteurId as SessionId)
    auteur = { workspaceId: auteurWorkspace.id, id: auteurId as SessionId, title: 'Auteur' }
    const otherWorkspace = await ctx.workspaceRegistry.create(otherPath, 'Sensemaking Skills')
    const otherId = (await invoke<{ sessionId: SessionId }>('session', 'create', { workspaceId: otherWorkspace.id })).sessionId
    await invoke('session', 'selectModel', { sessionId: otherId, provider: 'structured-target', model: 'fixture' })
    await otherWorkspace.attachSession(otherId as SessionId)

    const activity = await ctx.homeActivities.create({
      name: 'Structured advisory proposal',
      objective: 'Review selected Session reports and record one bounded next step.',
      boundaries: { inScope: ['Inspect explicitly selected Session evidence.'], outOfScope: ['Do not start work.'] },
    })
    activityId = activity.id
    for (const [workspaceId, sessionId] of [
      [coordinator.workspaceId, coordinator.sessionId],
      [auteurWorkspace.id, auteurId],
      [otherWorkspace.id, otherId],
    ] as const) {
      await ctx.homeActivityAssociations.linkWorkspace(activityId, workspaceId)
      await ctx.homeActivityAssociations.linkSession(activityId, sessionId)
    }

    // The model-authored recommendation arrives through the real transport.
    ctx.llm.registerAdapter(['structured-coordinator'], coordinatorAdapter as never)
    await invoke('session', 'selectModel', { sessionId: coordinator.sessionId, provider: 'structured-coordinator', model: 'fixture' })
    coordinatorAdapter.steps.push(() => textChunks(structuredMessage(PROPOSAL)))
    const receipt = await invoke<{ accepted?: boolean }>('session', 'prompt', {
      sessionId: coordinator.sessionId, requestId: randomUUID(), mode: 'queue',
      content: [{ type: 'text', text: 'Recommend one bounded responsibility.' }],
    })
    expect(receipt.accepted).toBe(true)
    const recordedBy = Date.now() + 30_000
    while (Date.now() < recordedBy) {
      const events = ctx.agents.get(coordinator.sessionId as SessionId)?.session.snapshotEvents() ?? []
      if (JSON.stringify(events).includes('dsh-activity-responsibility-proposal')) break
      await new Promise(resolve => setTimeout(resolve, 100))
    }
    const recorded = ctx.agents.get(coordinator.sessionId as SessionId)?.session.snapshotEvents() ?? []
    expect(JSON.stringify(recorded)).toContain('dsh-activity-responsibility-proposal')
    browser = await chromium.launch()
    page = await newEnglishPage(browser)
    await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
    await page.waitForSelector('[class*="frame"]', { timeout: 30_000 })
    await connectFreshWorkspace(page, scaffold.workspaceCwd)

    // Open the coordinating Session through the product's own navigation.
    const showsRecommendation = async (): Promise<boolean> =>
      (await page.locator('body').innerText()).includes('I recommend this bounded responsibility.')
    const until = Date.now() + 20_000
    while (!await showsRecommendation() && Date.now() < until) {
      const entry = page.getByText(/Recommend one bounded responsibility/u).first()
      if (await entry.count() > 0) await entry.click().catch(() => undefined)
      await new Promise(resolve => setTimeout(resolve, 250))
    }
  }, 180_000)

  afterAll(async () => {
    await browser?.close()
    await scaffold?.close()
    if (scratchRoot !== undefined) await rm(scratchRoot, { recursive: true, force: true })
  })

  it('imports, edits, saves, confirms, dispatches and recovers an owner responsibility', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-structured-proposal'))
    const ctx = scaffold.ctx

    // The imported recommendation is present in the assembled product.
    const action = page.getByRole('button', { name: 'Review proposed responsibility', exact: true }).last()
    await action.waitFor({ timeout: 30_000 })
    await action.click()

    const dialog = page.getByRole('dialog', { name: 'Create from this recommendation' })
    await dialog.waitFor({ timeout: 10_000 })

    // The Activity and the advisory target resolve without any further selection.
    await expect.poll(async () => await dialog.getByLabel('Task').inputValue(), { timeout: 20_000 })
      .toBe(PROPOSAL.proposal.task)
    const suggestion = dialog.getByText(/Suggested target:/u).first()
    await suggestion.waitFor({ timeout: 20_000 })
    expect(await suggestion.innerText()).toContain('Auteur')

    // All six fields arrive from the model's structured block.
    expect(await dialog.getByLabel('In scope (one item per line)').inputValue())
      .toBe(PROPOSAL.proposal.inScope.join('\n'))
    expect(await dialog.getByLabel('Out of scope (one item per line)').inputValue())
      .toBe(PROPOSAL.proposal.outOfScope.join('\n'))
    expect(await dialog.getByLabel('Expected outcome').inputValue()).toBe(PROPOSAL.proposal.expectedOutcome)
    expect(await dialog.getByLabel('Prerequisites (one item per line)').inputValue())
      .toBe(PROPOSAL.proposal.prerequisites.join('\n'))
    expect(await dialog.getByLabel('Conflicting work to account for (one item per line)').inputValue())
      .toBe(PROPOSAL.proposal.conflictingWork.join('\n'))

    // Nothing is selected or authorized on the owner's behalf.
    expect(await dialog.getByRole('radio').count()).toBe(2)
    for (const radio of await dialog.getByRole('radio').all()) expect(await radio.isChecked()).toBe(false)
    const save = dialog.getByRole('button', { name: 'Save advisory proposal' })
    expect(await save.isDisabled()).toBe(true)

    // The owner edits the imported task and chooses the target explicitly.
    await dialog.getByLabel('Task').fill(EDITED_TASK)
    await dialog.getByRole('radio', { name: `Select Session ${auteur.id} in Workspace Auteur` }).check()
    expect(await save.isEnabled()).toBe(true)
    await save.click()

    // A separate confirmation shows exactly what will be dispatched.
    await dialog.getByRole('heading', { name: 'Confirm exact responsibility' }).waitFor({ timeout: 10_000 })
    const confirmation = dialog.locator('section[aria-label="Confirm exact responsibility"]')
    const confirmationText = await confirmation.innerText()
    expect(confirmationText).toContain(EDITED_TASK)
    expect(confirmationText).toContain(String(auteur.id))
    expect(confirmationText).not.toContain(PROPOSAL.proposal.task)

    const saved = scaffold.ctx.homeActivityResponsibilities.list(activityId)[0]
    if (saved === undefined) throw new Error('The advisory proposal was not saved')
    expect(saved.proposal.proposal.task).toBe(EDITED_TASK)
    expect(saved.proposal.proposal.target).toEqual({ workspaceId: auteur.workspaceId, sessionId: auteur.id })
    expect(saved.facts.map(fact => fact.kind)).toEqual(['proposed'])

    // The target answers with a native status report.
    targetAdapter.steps.push((options) => {
      const delivered = JSON.stringify(options.messages)
      if (!delivered.includes(EDITED_TASK)) throw new Error('The target did not receive the edited task')
      return toolChunks('report_activity_responsibility_status', {
        activityId,
        responsibilityId: saved.proposal.responsibilityId,
        status: 'ready',
        summary: 'Summarized the Auteur Session history and named what remains unresolved.',
      })
    })
    targetAdapter.steps.push(() => textChunks('Reported the requested summary.'))

    const targetEventsBefore = (ctx.agents.get(auteur.id)?.session.snapshotEvents() ?? []).length
    await dialog.getByRole('button', { name: 'Confirm and send to this Session' }).click()

    const history = () => ctx.homeActivityResponsibilities.get(activityId, saved.proposal.responsibilityId)
    await expect.poll(() => history()?.facts.map(fact => fact.kind), { timeout: 60_000 })
      .toEqual(['proposed', 'confirmed', 'dispatch-attempted', 'dispatch-settled'])
    const settledFact = history()?.facts.find(fact => fact.kind === 'dispatch-settled')
    const targetTrace = (ctx.agents.get(auteur.id)?.session.snapshotEvents() ?? [])
      .map(event => event.type === 'tool/call' ? 'tool/call:' + event.data.name
        : event.type === 'tool/result' ? 'tool/result:' + String(event.data.message.isError)
          : event.type === 'turn/end' ? 'turn/end:' + JSON.stringify(event.data.reason)
            : event.type)
    console.log('DISPATCH_TRACE', JSON.stringify({ settled: settledFact, target: targetTrace }))
    await expect.poll(() => (ctx.agents.get(auteur.id)?.session.snapshotEvents() ?? [])
      .map(event => event.type === 'turn/end' ? 'turn/end:' + JSON.stringify(event.data.reason) : event.type)
      .join(','), { timeout: 60_000 }).toContain('turn/end:')
    const reports = ctx.homeActivityResponsibilities.listTargetStatusReports(activityId, saved.proposal.responsibilityId)
    await expect.poll(() => reports.length, { timeout: 30_000 }).toBe(1)
    expect(reports[0]?.summary).toContain('named what remains unresolved')
    expect(reports[0]?.sourceEventSeq).toBeGreaterThan(0)

    // The delivered work is the owner's edited responsibility, executed by the target.
    const targetEvents = ctx.agents.get(auteur.id)?.session.snapshotEvents() ?? []
    expect(targetEvents.length).toBeGreaterThan(targetEventsBefore)
    const deliveredInputs = targetEvents.filter(event => event.type === 'user/message'
      && event.data.source.kind === 'user')
    expect(JSON.stringify(deliveredInputs.at(-1))).toContain(EDITED_TASK)
    expect(targetEvents.filter(event => event.type === 'tool/call').map(event => event.data.name))
      .toEqual(['report_activity_responsibility_status'])
    for (const result of targetEvents.filter(event => event.type === 'tool/result')) {
      expect(result.data.message.isError).toBe(false)
    }
  }, 240_000)

  it('rejects a malformed recommendation and keeps the manual path available', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-structured-proposal-rejected'))
    // The previous journey leaves its confirmation open; close it before the next one.
    await page.keyboard.press('Escape')
    await page.getByRole('dialog', { name: 'Create from this recommendation' }).waitFor({ state: 'hidden', timeout: 10_000 }).catch(() => undefined)
    const ctx = scaffold.ctx
    const peer = new Peer(ctx, { principal: { kind: 'owner' } })
    const promptCoordinator = async (text: string): Promise<void> => {
      await ctx.typertGateway.invoke({
        peer, namespace: 'session', method: 'prompt',
        args: {
          request: {
            sessionId: coordinator.sessionId, requestId: randomUUID(), mode: 'queue',
            content: [{ type: 'text', text }],
          },
        },
      } as never)
    }

    coordinatorAdapter.steps.push(() => textChunks(structuredMessage({
      recordType: 'activity-responsibility-proposal',
      schemaVersion: 1,
      proposal: { task: 'incomplete' },
    })))
    await promptCoordinator('Recommend the next bounded responsibility.')
    const rejected = page.getByRole('button', { name: 'Proposal could not be read — open manually', exact: true }).last()
    await rejected.waitFor({ timeout: 30_000 })
    await rejected.click({ force: true, timeout: 10_000 })

    const dialog = page.getByRole('dialog', { name: 'Create from this recommendation' })
    await dialog.waitFor({ timeout: 10_000 })
    // A rejected block yields an empty, editable form rather than partial content.
    expect(await dialog.getByLabel('Task').inputValue()).toBe('')
    expect(await dialog.getByLabel('Expected outcome').inputValue()).toBe('')
    const notice = await dialog.getByRole('alert').allTextContents()
    expect(notice.join(' ')).toContain('could not be imported')
    await dialog.getByRole('button', { name: 'Cancel' }).click()

    // A plain-text recommendation keeps the ordinary manual proposal action.
    coordinatorAdapter.steps.push(() => textChunks('No structured proposal accompanies this recommendation.'))
    await promptCoordinator('Recommend the next bounded responsibility in prose.')
    await page.getByRole('button', { name: 'Propose responsibility', exact: true }).last()
      .waitFor({ timeout: 30_000 })
  }, 240_000)
})
