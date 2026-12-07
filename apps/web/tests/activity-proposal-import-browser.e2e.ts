/**
 * The owner-facing structured proposal workflow in the assembled Web product: a
 * model-authored proposal is imported into the real dialog, edited, given an
 * explicit target, saved as advisory, and separately confirmed and dispatched.
 */
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Browser, Page } from 'playwright'
import { chromium } from 'playwright'
import { afterAll, beforeAll, describe, expect, it, onTestFailed } from 'vitest'
import { Peer } from '@deepseek-ai/dsh-client-connection'
import { LlmAdapter, resolveRetryPolicy } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, LlmModelInfo, LlmResolvedModelInfo, StreamChunk } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { launchWebScaffold, readPersistedEvents, seedSession, type WebScaffold } from './scaffold.ts'
import { connectFreshWorkspace, newEnglishPage, saveFailureShot } from './support.ts'

const FIXTURE = fileURLToPath(new URL('../../../snapshots/web/activity-coordination-context/session.v4.jsonl', import.meta.url))
const TARGET_FIXTURE = fileURLToPath(new URL('../../../snapshots/web/autolink-cjk-punctuation/session.v4.jsonl', import.meta.url))
const PROMPT = 'Please be ready to review selected Activity Session snapshots after I add them to this conversation. Do not start work.'

/** Serve one scripted assistant reply per model request through the real transport. */
class ScriptedAdapter extends LlmAdapter {
  readonly steps: Array<(options: GenerateOptions) => readonly StreamChunk[]> = []

  override retryPolicy(): ReturnType<typeof resolveRetryPolicy> {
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
  const id = 'call_' + String(Math.random()).slice(2)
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
    conflictingWork: [],
  },
}
const EDITED_TASK = 'Summarize the Auteur Session history and name exactly what remains unresolved.'

function structuredMessage(payload: unknown): string {
  return ['I recommend this bounded responsibility.', '', '```dsh-activity-responsibility-proposal',
    JSON.stringify(payload), '```'].join('\n')
}

describe('web e2e: structured proposal import through the assembled product', () => {
  let scaffold: WebScaffold
  let browser: Browser
  let page: Page
  let scratchRoot: string | undefined
  let activityId: string
  let coordinatorSessionId: string
  let auteur: { workspaceId: string; id: SessionId; title: string }
  const provider = 'structured-proposal-browser'
  const adapter = new ScriptedAdapter()

  beforeAll(async () => {
    scaffold = await launchWebScaffold({ replayFixture: FIXTURE, paceMs: 5, compareReplaySession: false })
    // Target Workspaces and the Activity exist before the client boots, so its
    // Workspace snapshot already contains the coordination candidates.
    scratchRoot = await mkdtemp(join(tmpdir(), 'dsh-proposal-browser-'))
    const ctx = scaffold.ctx
    const auteurPath = join(scratchRoot, 'auteur')
    const otherPath = join(scratchRoot, 'sensemaking')
    await mkdir(auteurPath)
    await mkdir(otherPath)
    const targetFixture = await readFile(TARGET_FIXTURE, 'utf8')
    const auteurWorkspace = await ctx.workspaceRegistry.create(auteurPath, 'Auteur')
    const auteurId = await seedSession(scaffold, targetFixture, 'structured-import-auteur', undefined, { cwd: auteurPath })
    await auteurWorkspace.attachSession(auteurId)
    auteur = { workspaceId: auteurWorkspace.id, id: auteurId, title: 'Auteur' }
    const otherWorkspace = await ctx.workspaceRegistry.create(otherPath, 'Sensemaking Skills')
    const otherId = await seedSession(scaffold, targetFixture, 'structured-import-sensemaking', undefined, { cwd: otherPath })
    await otherWorkspace.attachSession(otherId)
    const activity = await ctx.homeActivities.create({
      name: 'Structured advisory proposal',
      objective: 'Review selected Session reports and record one bounded next step.',
      boundaries: { inScope: ['Inspect explicitly selected Session evidence.'], outOfScope: ['Do not start work.'] },
    })
    activityId = activity.id
    await ctx.homeActivityAssociations.linkWorkspace(activityId, auteurWorkspace.id)
    await ctx.homeActivityAssociations.linkSession(activityId, auteurId)
    await ctx.homeActivityAssociations.linkWorkspace(activityId, otherWorkspace.id)
    await ctx.homeActivityAssociations.linkSession(activityId, otherId)

    browser = await chromium.launch()
    page = await newEnglishPage(browser)
    await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
    await page.waitForSelector('[class*="frame"]', { timeout: 30_000 })
    await connectFreshWorkspace(page, scaffold.workspaceCwd)

    // One ordinary coordinator turn from the recorded fixture.
    const input = page.locator('[data-composer-input]').first()
    const settled = scaffold.whenTurnSettled()
    await input.fill(PROMPT)
    await input.press('Enter')
    coordinatorSessionId = await settled
    await page.getByText('Ready to review the selected Session snapshots after you add them. I will not start work.', { exact: true })
      .waitFor({ timeout: 15_000 })
    // A second ordinary turn consumes the remainder of the recorded fixture.
    const settledAgain = scaffold.whenTurnSettled()
    await input.fill('Understood. Wait for the snapshots.')
    await input.press('Enter')
    await settledAgain

    const coordinatorWorkspace = ctx.workspaceRegistry.list()
      .find(item => item.sessionIds.includes(coordinatorSessionId as SessionId))
    if (coordinatorWorkspace === undefined) throw new Error('The coordinating Session has no Workspace')
    await ctx.homeActivityAssociations.linkWorkspace(activityId, coordinatorWorkspace.id)
    await ctx.homeActivityAssociations.linkSession(activityId, coordinatorSessionId as SessionId)
  }, 180_000)

  afterAll(async () => {
    await browser?.close()
    await scaffold?.close()
    if (scratchRoot !== undefined) await rm(scratchRoot, { recursive: true, force: true })
  })

  it('imports, edits, saves and separately dispatches an owner-confirmed proposal', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-structured-proposal'))
    const ctx = scaffold.ctx
    ctx.llm.registerAdapter([provider], adapter as never)
    await ctx.typertGateway.invoke({
      peer: new Peer(ctx, { principal: { kind: 'owner' } }),
      namespace: 'session',
      method: 'selectModel',
      args: { request: { sessionId: coordinatorSessionId, provider, model: 'fixture' } },
    } as never)

    adapter.steps.push(() => textChunks(structuredMessage(PROPOSAL)))
    await ctx.typertGateway.invoke({
      peer: new Peer(ctx, { principal: { kind: 'owner' } }),
      namespace: 'session',
      method: 'prompt',
      args: {
        request: {
          sessionId: coordinatorSessionId, requestId: randomUUID(), mode: 'queue',
          content: [{ type: 'text', text: 'Recommend one bounded responsibility.' }],
        },
      },
    } as never)

    await expect.poll(async () => JSON.stringify(await readPersistedEvents(scaffold, coordinatorSessionId as SessionId)), { timeout: 30_000 })
      .toContain('I recommend this bounded responsibility.')
    // Reload so the client observes Workspaces and Activity links created after it booted.
    await page.reload({ waitUntil: 'load' })
    await page.waitForSelector('[class*="frame"]', { timeout: 30_000 })
    await expect.poll(async () => await page.locator('body').innerText(), { timeout: 30_000 })
      .toContain('I recommend this bounded responsibility.')
    // The imported recommendation renders in the timeline with its own action.
    const action = page.getByRole('button', { name: 'Review proposed responsibility', exact: true }).last()
    await action.waitFor({ timeout: 30_000 })
    await action.click()

    const dialog = page.getByRole('dialog', { name: 'Create from this recommendation' })
    await dialog.waitFor({ timeout: 10_000 })
    await dialog.getByRole('combobox', { name: 'Activity' }).selectOption(activityId)

    // All six fields arrive from the model's structured block.
    await expect.poll(async () => await dialog.getByLabel('Task').inputValue()).toBe(PROPOSAL.proposal.task)
    expect(await dialog.getByLabel('In scope (one item per line)').inputValue())
      .toBe(PROPOSAL.proposal.inScope.join('\n'))
    expect(await dialog.getByLabel('Out of scope (one item per line)').inputValue())
      .toBe(PROPOSAL.proposal.outOfScope.join('\n'))
    expect(await dialog.getByLabel('Expected outcome').inputValue()).toBe(PROPOSAL.proposal.expectedOutcome)
    expect(await dialog.getByLabel('Prerequisites (one item per line)').inputValue())
      .toBe(PROPOSAL.proposal.prerequisites.join('\n'))
    expect(await dialog.getByLabel('Conflicting work to account for (one item per line)').inputValue()).toBe('')

    // The Workspace name is advisory only: nothing is selected or authorized.
    const suggestion = dialog.getByText(/Suggested target:/u);
    await suggestion.first().waitFor({ timeout: 15_000 })
    expect(await suggestion.first().innerText()).toContain('Auteur')
    for (const radio of await dialog.getByRole('radio').all()) expect(await radio.isChecked()).toBe(false)
    const save = dialog.getByRole('button', { name: 'Save advisory proposal' })
    expect(await save.isDisabled()).toBe(true)

    // The owner edits the imported task and chooses the target explicitly.
    await dialog.getByLabel('Task').fill(EDITED_TASK)
    await dialog.getByRole('radio', { name: `Select Session ${auteur.id} in Workspace Auteur` }).check()
    expect(await save.isEnabled()).toBe(true)
    await save.click()

    // A separate confirmation step shows exactly what will be dispatched.
    await dialog.getByRole('heading', { name: 'Confirm exact responsibility' }).waitFor({ timeout: 10_000 })
    const confirmation = dialog.locator('section[aria-label="Confirm exact responsibility"]')
    const confirmationText = await confirmation.innerText()
    expect(confirmationText).toContain(EDITED_TASK)
    expect(confirmationText).toContain(String(auteur.id))
    expect(confirmationText).not.toContain(PROPOSAL.proposal.task)

    const saved = ctx.homeActivityResponsibilities.list(activityId)
    expect(saved).toHaveLength(1)
    expect(saved[0]?.proposal.task).toBe(EDITED_TASK)
    expect(saved[0]?.proposal.target).toEqual({ workspaceId: auteur.workspaceId, sessionId: auteur.id })
    expect(saved[0]?.facts.map(fact => fact.kind)).toEqual(['proposed'])

    // Dispatch is a separate, explicit owner action.
    const targetBefore = (await readFile(join(scaffold.workspaceCwd, 'unused'), 'utf8').catch(() => ''))
    expect(targetBefore).toBe('')
    await dialog.getByRole('button', { name: 'Confirm and send to this Session' }).click()
    const confirmed = await expect.poll(() => ctx.homeActivityResponsibilities.get(activityId, saved[0]?.responsibilityId ?? '')
      ?.facts.map(fact => fact.kind), { timeout: 30_000 })
    void confirmed
    await expect.poll(() => ctx.homeActivityResponsibilities.get(activityId, saved[0]?.responsibilityId ?? '')
      ?.facts.filter(fact => fact.kind === 'dispatch-attempted').length, { timeout: 30_000 }).toBe(1)
  }, 240_000)
})
