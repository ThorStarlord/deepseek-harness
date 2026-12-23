// Keyless assembled-Web evidence for Activity-scoped discovery, confirmed delivery, and deliberate history reentry.
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { execFileSync, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { Peer } from '@deepseek-ai/dsh-client-connection'
import { LlmAdapter, ToolCallId, createAssistantMessage, createToolResultMessage, resolveRetryPolicy } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, LlmModelInfo, LlmResolvedModelInfo, StreamChunk } from '@deepseek-ai/dsh-llm'
import type { ActivityCoordinationDispatchResult, ActivityCoordinationReconcileResult } from '@deepseek-ai/dsh-home-activity/coordination-types'
import type { ActivityResponsibilityProposedFact, ActivityResponsibilityStatusReport } from '@deepseek-ai/dsh-home-activity/responsibility-types'
import type { SessionCreateValue, SessionPromptValue } from '@deepseek-ai/dsh-api-session-controller/types'
import type { SessionEvent, SessionId } from '@deepseek-ai/dsh-session'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Browser, Page } from 'playwright'
import { chromium } from 'playwright'
import { afterAll, beforeAll, describe, expect, it, onTestFailed } from 'vitest'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace/types'
import {
  launchWebScaffold, readPersistedEvents, seedSession, webSnapshotMode, type WebScaffold,
} from './scaffold.ts'
import { connectFreshWorkspace, newEnglishPage, saveFailureShot } from './support.ts'

const FIXTURE = fileURLToPath(new URL('../../../snapshots/web/activity-coordination-context/session.v4.jsonl', import.meta.url))
const TARGET_FIXTURE = fileURLToPath(new URL('../../../snapshots/web/autolink-cjk-punctuation/session.v4.jsonl', import.meta.url))
const SCREENSHOT_DIR = fileURLToPath(new URL('../../../.artifacts/ui-review', import.meta.url))
const PROMPT = 'Please be ready to review selected Activity Session snapshots after I add them to this conversation. Do not start work.'
const FOLLOW_UP = 'Based only on the selected snapshots, recommend one bounded read-only responsibility. Do not dispatch or start it.'
const RECOMMENDATION = 'The selected snapshots are historical reports. I recommend a bounded read-only request to the Auteur Session for its latest unresolved work, with its source event recorded. This remains a recommendation and does not authorize execution.'

describe('web e2e: Activity cross-Session coordination', () => {
  let scaffold: WebScaffold
  let browser: Browser
  let page: Page
  let scratchRoot: string | undefined

  beforeAll(async () => {
    scaffold = await launchWebScaffold({ replayFixture: FIXTURE, paceMs: 5, compareReplaySession: false })
    browser = await chromium.launch()
    page = await newEnglishPage(browser)
    await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
    await page.waitForSelector('[class*="frame"]', { timeout: 30_000 })
    await connectFreshWorkspace(page, scaffold.workspaceCwd)
  }, 120_000)

  afterAll(async () => {
    await browser?.close()
    await scaffold?.close()
    if (scratchRoot !== undefined) await rm(scratchRoot, { recursive: true, force: true })
  })

  it('discovers independent Sessions, confirms a bounded responsibility, and recovers it without resending', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-activity-coordination'))
    const input = page.locator('[data-composer-input]').first()
    const settled = scaffold.whenTurnSettled()
    await input.fill(PROMPT)
    await input.press('Enter')
    const coordinatorSessionId = await settled
    await page.getByText('Ready to review the selected Session snapshots after you add them. I will not start work.', { exact: true })
      .waitFor({ timeout: 15_000 })

    scratchRoot = await mkdtemp(join(tmpdir(), 'dsh-activity-coordination-'))
    using coordinatorState = await scaffold.ctx.sessionQuery.observeSession(coordinatorSessionId, { projectionMode: 'none' })
    const coordinatorCwd = coordinatorState.header.cwd
    if (coordinatorCwd === undefined) throw new Error('The coordinating Session has no repository context.')
    const workspaceRoot = scaffold.ctx.workspaceRegistry.list().find(workspace => workspace.path === coordinatorCwd)
      ?? await scaffold.ctx.workspaceRegistry.create(coordinatorCwd, 'Coordinator')
    if (!workspaceRoot.sessionIds.includes(coordinatorSessionId)) await workspaceRoot.attachSession(coordinatorSessionId)
    const activity = await scaffold.ctx.homeActivities.create({
      name: 'Cross-project coordination evidence',
      objective: 'Review selected Session reports and decide what to do next.',
      boundaries: { inScope: ['Inspect explicitly selected Session evidence.'], outOfScope: ['Do not start target work.'] },
    })
    await scaffold.ctx.homeActivityAssociations.linkWorkspace(activity.id, workspaceRoot.id)
    await scaffold.ctx.homeActivityAssociations.linkSession(activity.id, coordinatorSessionId)

    const targetSessions: Array<{ readonly title: string; readonly id: SessionId; readonly workspaceId: WorkspaceId }> = []
    const targetFixture = await readFile(TARGET_FIXTURE, 'utf8')
    for (const [title, suffix] of [['Auteur', 'auteur'], ['Sensemaking Skills', 'sensemaking']] as const) {
      const path = join(scratchRoot, suffix)
      await mkdir(path)
      const workspace = await scaffold.ctx.workspaceRegistry.create(path, title)
      const id = `activity-coordination-target-${suffix}`
      const sessionId = await seedSession(scaffold, targetFixture, id, undefined, { cwd: path })
      await workspace.attachSession(sessionId)
      await scaffold.ctx.homeActivityAssociations.linkWorkspace(activity.id, workspace.id)
      await scaffold.ctx.homeActivityAssociations.linkSession(activity.id, sessionId)
      targetSessions.push({ title, id: sessionId, workspaceId: workspace.id })
    }
    const firstTarget = targetSessions[0]
    if (firstTarget === undefined) throw new Error('The coordination demonstration requires a target Session.')
    const targetEventsBefore = await Promise.all(targetSessions.map(target =>
      readPersistedEvents(scaffold, target.id),
    ))

    await input.fill('/coo')
    const suggestions = page.getByRole('listbox').last()
    await suggestions.waitFor({ timeout: 10_000 })
    const coordinateCommand = suggestions.getByRole('option').filter({ hasText: 'Coordinate Activity' })
    await coordinateCommand.waitFor({ timeout: 10_000 })
    await coordinateCommand.click()

    const dialog = page.getByRole('dialog', { name: 'Coordinate Activity' })
    await dialog.waitFor({ timeout: 10_000 })
    await dialog.getByLabel('Activity').selectOption(activity.id)
    for (const target of targetSessions) {
      await dialog.getByRole('checkbox', {
        name: `Select Session ${target.id} in Workspace ${target.title}`,
      }).check()
    }
    expect(await dialog.getByRole('checkbox').count()).toBe(2)
    expect(await dialog.getByText(activity.objective, { exact: true }).isVisible()).toBe(true)
    await dialog.getByRole('button', { name: 'Preview selected Session snapshots' }).click()

    for (const target of targetSessions) {
      await dialog.getByText(target.title, { exact: true }).last().waitFor({ timeout: 10_000 })
      await dialog.getByText(target.id, { exact: true }).last().waitFor({ timeout: 10_000 })
    }
    await expect.poll(() => dialog.getByText(/Observation source:/).count()).toBe(2)
    await expect.poll(() => dialog.getByText(/Source: deepseek-official/u).count()).toBe(2)
    await mkdir(SCREENSHOT_DIR, { recursive: true })
    await page.screenshot({ path: join(SCREENSHOT_DIR, 'activity-coordination-preview.png'), fullPage: true })

    await page.setViewportSize({ width: 390, height: 844 })
    const narrowLayout = await dialog.evaluate(element => ({
      dialogWidth: element.getBoundingClientRect().width,
      viewportWidth: window.innerWidth,
      documentWidth: document.documentElement.scrollWidth,
    }))
    expect(narrowLayout.dialogWidth).toBeLessThanOrEqual(narrowLayout.viewportWidth)
    expect(narrowLayout.documentWidth).toBeLessThanOrEqual(narrowLayout.viewportWidth)
    const previewList = dialog.locator('[class*="previewList"]')
    const previewScroll = await previewList.evaluate(element => ({
      clientHeight: element.clientHeight,
      scrollHeight: element.scrollHeight,
    }))
    expect(previewScroll.scrollHeight).toBeGreaterThan(previewScroll.clientHeight)
    await previewList.evaluate((element) => { element.scrollTop = element.scrollHeight })
    expect(await previewList.evaluate(element => element.scrollTop)).toBeGreaterThan(0)
    const secondSnapshotIdentity = dialog.getByText(targetSessions[1]?.id ?? '', { exact: true }).last()
    await secondSnapshotIdentity.scrollIntoViewIfNeeded()
    const secondSnapshotBox = await secondSnapshotIdentity.boundingBox()
    if (secondSnapshotBox === null) throw new Error('The second selected Session snapshot did not render on the narrow screen.')
    expect(secondSnapshotBox.y).toBeGreaterThanOrEqual(0)
    expect(secondSnapshotBox.y + secondSnapshotBox.height).toBeLessThanOrEqual(844)
    await page.screenshot({ path: join(SCREENSHOT_DIR, 'activity-coordination-preview-narrow.png'), fullPage: true })
    await page.setViewportSize({ width: 1280, height: 900 })

    const targetEventsBeforeShare = await Promise.all(targetSessions.map(target =>
      readPersistedEvents(scaffold, target.id),
    ))
    expect(targetEventsBeforeShare).toEqual(targetEventsBefore)
    expect(await dialog.getByRole('button', { name: 'Add selected context to this conversation' }).isEnabled()).toBe(true)
    await dialog.getByRole('button', { name: 'Add selected context to this conversation' }).click()
    await dialog.getByRole('status').filter({
      hasText: 'Context was added to this conversation. Nothing was sent to the target Sessions.',
    }).first().waitFor({ state: 'visible' })
    await expect.poll(async () => JSON.stringify(await readPersistedEvents(scaffold, coordinatorSessionId)))
      .toContain('user-selected-activity-session-context')
    await dialog.getByRole('button', { name: 'Cancel' }).click()

    const recommendationSettled = scaffold.whenTurnSettled()
    await input.fill(FOLLOW_UP)
    await input.press('Enter')
    await recommendationSettled
    await page.getByText(RECOMMENDATION, { exact: true }).waitFor({ timeout: 15_000 })

    await page.getByRole('button', { name: 'Propose responsibility', exact: true }).last().click()
    const responsibilityDialog = page.getByRole('dialog', { name: 'Create from this recommendation' })
    await responsibilityDialog.waitFor({ timeout: 10_000 })
    const touchEmulation = await page.context().newCDPSession(page)
    await touchEmulation.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 })
    expect(await page.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(true)
    expect(await responsibilityDialog.getByLabel('Task').evaluate(element => getComputedStyle(element).fontSize)).toBe('16px')
    await responsibilityDialog.getByRole('combobox', { name: 'Activity' }).selectOption(activity.id)
    await responsibilityDialog.getByRole('radio', {
      name: `Select Session ${firstTarget.id} in Workspace ${firstTarget.title}`,
    }).check()
    const savedTask = 'Ask the selected Session for a read-only summary of its latest recorded work and unresolved items.'
    await responsibilityDialog.getByLabel('Task').fill(savedTask)
    await responsibilityDialog.getByLabel('In scope (one item per line)').fill('Summarize the latest recorded work in this Session.\nIdentify unresolved items and cite source events.')
    await responsibilityDialog.getByLabel('Out of scope (one item per line)').fill('Do not modify repository files.\nDo not delegate further work.')
    await responsibilityDialog.getByLabel('Expected outcome').fill('A source-attributed status report with uncertainty stated.')
    await page.screenshot({ path: join(SCREENSHOT_DIR, 'activity-coordination-proposal-coarse.png') })
    await touchEmulation.send('Emulation.setTouchEmulationEnabled', { enabled: false })
    await touchEmulation.detach()
    const sourceQuote = responsibilityDialog.locator('blockquote[class*="messageText"]')
    const sourceText = await sourceQuote.textContent()
    if (sourceText === null) throw new Error('The selected recommendation has no source text.')
    await sourceQuote.evaluate((element, text) => {
      element.textContent = Array.from({ length: 40 }, (_, index) => `Evidence ${index + 1}: ${text}`).join('\n')
    }, sourceText)
    await responsibilityDialog.getByRole('combobox', { name: 'Activity' }).focus()
    await page.keyboard.press('Tab')
    const keyboardScroll = await sourceQuote.evaluate(element => ({
      focused: document.activeElement === element,
      outline: getComputedStyle(element).outlineStyle,
      scrollable: element.scrollHeight > element.clientHeight,
    }))
    expect(keyboardScroll).toEqual({ focused: true, outline: 'solid', scrollable: true })
    await page.keyboard.press('Space')
    expect(await sourceQuote.evaluate(element => element.scrollTop)).toBeGreaterThan(0)
    await page.screenshot({ path: join(SCREENSHOT_DIR, 'activity-coordination-evidence-keyboard.png') })
    await sourceQuote.evaluate((element, text) => { element.textContent = text }, sourceText)
    await responsibilityDialog.getByRole('button', { name: 'Save advisory proposal' }).click()
    try {
      await responsibilityDialog.getByRole('heading', { name: 'Confirm exact responsibility' }).waitFor({ timeout: 10_000 })
    } catch (cause: unknown) {
      const alerts = await responsibilityDialog.getByRole('alert').allTextContents()
      throw new Error(`The advisory proposal was not saved: ${alerts.join(' | ') || 'no error notice appeared'}`, { cause })
    }
    const savedHistory = scaffold.ctx.homeActivityResponsibilities.list(activity.id)[0]
    if (savedHistory === undefined) throw new Error('The proposal was not saved in the Activity history.')
    const savedProposal = savedHistory.proposal
    expect(savedProposal.source.sessionId).toBe(coordinatorSessionId)
    expect(savedProposal.source.eventSeq).toBeGreaterThan(0)
    expect(savedProposal.proposal.target).toEqual({ workspaceId: firstTarget.workspaceId, sessionId: firstTarget.id })
    const confirmation = responsibilityDialog.locator('section[aria-label="Confirm exact responsibility"]')
    const confirmationText = await confirmation.innerText()
    for (const proposalText of [
      firstTarget.id,
      savedTask,
      'Summarize the latest recorded work in this Session.',
      'Identify unresolved items and cite source events.',
      'Do not modify repository files.',
      'Do not delegate further work.',
      'A source-attributed status report with uncertainty stated.',
    ]) {
      expect(confirmationText).toContain(proposalText)
    }
    expect(await responsibilityDialog.innerText()).toContain(
      'Review the complete responsibility below, then scroll to its confirmation action.',
    )
    expect(confirmationText).toContain(
      'Current target availability has not been checked. The target Session may refuse the prompt if it is busy.',
    )
    await page.screenshot({ path: join(SCREENSHOT_DIR, 'activity-coordination-confirmation.png') })
    const viewport = page.viewportSize()
    if (viewport === null) throw new Error('The browser viewport is not available for the confirmation check.')
    const confirmationScroll = await confirmation.evaluate((node) => {
      let parent = node.parentElement
      while (parent !== null && parent !== document.body) {
        const style = getComputedStyle(parent)
        if ((style.overflowY === 'auto' || style.overflowY === 'scroll') && parent.scrollHeight > parent.clientHeight) {
          const before = parent.scrollTop
          const maximum = parent.scrollHeight - parent.clientHeight
          parent.scrollTop = maximum
          return { before, after: parent.scrollTop, maximum }
        }
        parent = parent.parentElement
      }
      return null
    })
    expect(confirmationScroll).not.toBeNull()
    expect(confirmationScroll?.maximum).toBeGreaterThan(0)
    expect(confirmationScroll?.after).toBeGreaterThan(confirmationScroll?.before ?? 0)
    const confirmButton = responsibilityDialog.getByRole('button', { name: 'Confirm and send to this Session' })
    await page.setViewportSize({ width: 390, height: 844 })
    await confirmation.evaluate((node) => {
      let parent = node.parentElement
      while (parent !== null && parent !== document.body) {
        const style = getComputedStyle(parent)
        if ((style.overflowY === 'auto' || style.overflowY === 'scroll') && parent.scrollHeight > parent.clientHeight) {
          parent.scrollTop = 0
          return
        }
        parent = parent.parentElement
      }
    })
    const confirmButtonBeforeReview = await confirmButton.evaluate(button => button.getBoundingClientRect().top)
    expect(confirmButtonBeforeReview).toBeGreaterThan(844)
    const narrowOverflow = await responsibilityDialog.evaluate(dialog => ({
      content: dialog.scrollWidth - dialog.clientWidth,
    }))
    expect(narrowOverflow.content).toBeLessThanOrEqual(1)
    await page.screenshot({ path: join(SCREENSHOT_DIR, 'activity-coordination-confirmation-narrow.png') })
    const narrowScroll = await confirmation.evaluate((node) => {
      let parent = node.parentElement
      while (parent !== null && parent !== document.body) {
        const style = getComputedStyle(parent)
        if ((style.overflowY === 'auto' || style.overflowY === 'scroll') && parent.scrollHeight > parent.clientHeight) {
          const maximum = parent.scrollHeight - parent.clientHeight
          parent.scrollTop = maximum
          return { after: parent.scrollTop, maximum }
        }
        parent = parent.parentElement
      }
      return null
    })
    expect(narrowScroll).not.toBeNull()
    expect(narrowScroll?.after).toBeGreaterThan(0)
    // History follows the confirmation section, so a user scrolls to the action itself.
    await confirmButton.evaluate(button => button.scrollIntoView({ block: 'nearest' }))
    const confirmButtonBounds = await confirmButton.evaluate((button) => {
      const bounds = button.getBoundingClientRect()
      return { top: bounds.top, right: bounds.right, bottom: bounds.bottom, left: bounds.left }
    })
    await page.screenshot({ path: join(SCREENSHOT_DIR, 'activity-coordination-confirmation-narrow-bottom.png') })
    expect(confirmButtonBounds.top).toBeGreaterThanOrEqual(0)
    expect(confirmButtonBounds.left).toBeGreaterThanOrEqual(0)
    expect(confirmButtonBounds.bottom).toBeLessThanOrEqual(844)
    expect(confirmButtonBounds.right).toBeLessThanOrEqual(390)
    await page.screenshot({ path: join(SCREENSHOT_DIR, 'activity-coordination-confirmation-bottom.png') })

    await responsibilityDialog.getByRole('button', { name: 'Confirm and send to this Session' }).click()
    await responsibilityDialog.getByRole('status').filter({
      hasText: 'The target Session accepted the prompt. This confirms admission only; no completion or verification is implied.',
    }).first().waitFor({ timeout: 15_000 })
    const dispatchedHistory = scaffold.ctx.homeActivityResponsibilities.get(activity.id, savedProposal.responsibilityId)
    expect(dispatchedHistory?.facts.map(fact => fact.kind)).toEqual(['proposed', 'confirmed', 'dispatch-attempted', 'dispatch-settled'])
    const dispatchAttempt = dispatchedHistory?.facts.find(fact => fact.kind === 'dispatch-attempted')
    if (dispatchAttempt === undefined) throw new Error('The confirmed responsibility lacks its durable dispatch identity.')
    const countDeliveryInputs = (events: Awaited<ReturnType<typeof readPersistedEvents>>): number => events.filter(event =>
      event.type === 'user/message' && event.data.source.kind === 'user' && 'rpcId' in event.data.source
      && String(event.data.source.rpcId) === String(dispatchAttempt.promptRequestId),
    ).length
    await expect.poll(async () => countDeliveryInputs(await readPersistedEvents(scaffold, firstTarget.id)), { timeout: 5_000 }).toBe(1)

    // Deterministic assembled-UI fixture: the command test exercises the actual target-only tool;
    // this complete logged turn and saved report exercise Web rendering without claiming model execution.
    const targetSession = scaffold.ctx.sessions.get(firstTarget.id)
    if (targetSession === undefined) throw new Error('The dispatched target Session is not available to the isolated fixture.')
    const nextTurn = targetSession.snapshotEvents().reduce((maximum, event) =>
      event.type === 'turn/start' ? Math.max(maximum, event.data.turn) : maximum, 0) + 1
    const statusArguments = {
      activityId: String(activity.id),
      responsibilityId: String(savedProposal.responsibilityId),
      status: 'blocked',
      summary: 'Waiting for the selected dependency before continuing the read-only review.',
    }
    const statusCallId = ToolCallId('activity-coordination-status-fixture')
    targetSession.append('turn/start', { turn: nextTurn })
    targetSession.append('step/start', { turn: nextTurn, step: 1 })
    targetSession.append('assistant/message', {
      turn: nextTurn,
      step: 1,
      stream: [],
      message: createAssistantMessage({
        content: [{ type: 'tool-call', id: statusCallId, name: 'report_activity_responsibility_status', arguments: JSON.stringify(statusArguments) }],
        source: { provider: 'fixture', model: 'fixture' },
      }),
    }, { surfaceOp: 'append' })
    const statusCall = targetSession.append('tool/call', {
      turn: nextTurn,
      step: 1,
      callId: statusCallId,
      name: 'report_activity_responsibility_status',
      arguments: JSON.stringify(statusArguments),
    })
    targetSession.append('tool/result', {
      turn: nextTurn,
      step: 1,
      message: createToolResultMessage({
        callId: statusCallId,
        content: [{ type: 'text', text: 'Saved target-reported blocked status.' }],
        isError: false,
      }),
    }, { surfaceOp: 'append', sourceEventSeqs: [statusCall.seq] })
    targetSession.append('step/end', { turn: nextTurn, step: 1 })
    targetSession.append('turn/end', { turn: nextTurn, reason: { kind: 'completed' } })
    await scaffold.ctx.homeActivityResponsibilities.recordTargetStatusReport({
      activityId: activity.id,
      responsibilityId: savedProposal.responsibilityId,
      callerSessionId: firstTarget.id,
      sourceEventSeq: statusCall.seq,
      status: 'blocked',
      summary: statusArguments.summary,
    })
    const currentResponsibility = responsibilityDialog.locator('details').filter({ hasText: savedTask })
    await currentResponsibility.locator('summary').click()
    await page.setViewportSize({ width: 390, height: 844 })
    const responsibilityId = currentResponsibility.locator('summary').locator('[class*="sessionId"]')
    await responsibilityId.scrollIntoViewIfNeeded()
    expect((await responsibilityId.textContent())?.trim()).toBe(savedProposal.responsibilityId)
    expect(await responsibilityId.evaluate(element => getComputedStyle(element).overflowWrap)).toBe('break-word')
    await page.screenshot({ path: join(SCREENSHOT_DIR, 'activity-coordination-history-summary-narrow.png'), fullPage: true })
    await page.setViewportSize({ width: 1280, height: 900 })
    const reconcileAction = currentResponsibility.getByRole('button', {
      name: 'Refresh and ask coordinator to review report',
    })
    await reconcileAction.waitFor({ state: 'visible' })
    await page.setViewportSize({ width: 1280, height: 900 })
    await reconcileAction.scrollIntoViewIfNeeded()
    const desktopActionBounds = await reconcileAction.boundingBox()
    if (desktopActionBounds === null) throw new Error('The report recovery action is not visible on desktop.')
    expect(desktopActionBounds.x).toBeGreaterThanOrEqual(0)
    expect(desktopActionBounds.x + desktopActionBounds.width).toBeLessThanOrEqual(1280)
    await page.screenshot({ path: join(SCREENSHOT_DIR, 'activity-coordination-reconcile-action.png'), fullPage: true })
    await page.setViewportSize({ width: 390, height: 844 })
    await reconcileAction.scrollIntoViewIfNeeded()
    const reconcileActionBounds = await reconcileAction.boundingBox()
    if (reconcileActionBounds === null) throw new Error('The report recovery action is not visible at 390px.')
    expect(reconcileActionBounds.x).toBeGreaterThanOrEqual(0)
    expect(reconcileActionBounds.x + reconcileActionBounds.width).toBeLessThanOrEqual(390)
    await page.screenshot({ path: join(SCREENSHOT_DIR, 'activity-coordination-reconcile-action-narrow.png'), fullPage: true })
    await page.setViewportSize(viewport)
    await currentResponsibility.getByRole('status').filter({
      hasText: 'A new target report is available. Review it before adding it to the coordinator conversation.',
    }).waitFor({ timeout: 10_000 })
    await currentResponsibility.getByRole('button', {
      name: 'Ask coordinator to review this target report',
    }).waitFor({ state: 'visible' })
    await currentResponsibility.getByText(statusArguments.summary, { exact: true }).waitFor({ state: 'visible' })
    await page.setViewportSize(viewport)
    await currentResponsibility.getByRole('status').filter({
      hasText: 'A new target report is available. Review it before adding it to the coordinator conversation.',
    }).scrollIntoViewIfNeeded()
    await page.screenshot({ path: join(SCREENSHOT_DIR, 'activity-coordination-report-notice.png'), fullPage: true })
    await page.setViewportSize({ width: 390, height: 844 })
    const reportShare = currentResponsibility.getByRole('button', {
      name: 'Ask coordinator to review this target report',
    })
    await reportShare.scrollIntoViewIfNeeded()
    const narrowReportNotice = await responsibilityDialog.evaluate(dialog => ({
      dialogWidth: dialog.getBoundingClientRect().width,
      viewportWidth: window.innerWidth,
      documentWidth: document.documentElement.scrollWidth,
    }))
    expect(narrowReportNotice.dialogWidth).toBeLessThanOrEqual(narrowReportNotice.viewportWidth)
    expect(narrowReportNotice.documentWidth).toBeLessThanOrEqual(narrowReportNotice.viewportWidth)
    await page.screenshot({ path: join(SCREENSHOT_DIR, 'activity-coordination-report-notice-narrow.png'), fullPage: true })
    await reportShare.click()
    await expect.poll(async () => (await readPersistedEvents(scaffold, coordinatorSessionId)).flatMap(event =>
      event.type === 'user/message' ? event.data.content.flatMap(block => block.type === 'text'
        && block.text.includes('user-selected-activity-responsibility-history') ? [block.text] : []) : [],
    ).length, { timeout: 10_000 }).toBe(1)
    await currentResponsibility.getByRole('status').filter({
      hasText: 'Selected evidence was queued as a coordinator prompt. This does not authorize more work.',
    }).last().waitFor({ state: 'visible' })
    await page.setViewportSize(viewport)
    const coordinatorEventsAfterShare = await readPersistedEvents(scaffold, coordinatorSessionId)
    const sharedReportMessages = coordinatorEventsAfterShare.flatMap(event => event.type === 'user/message'
      ? event.data.content.flatMap(block => block.type === 'text'
        && block.text.includes('user-selected-activity-responsibility-history') ? [block.text] : [])
      : [])
    expect(sharedReportMessages).toHaveLength(1)
    expect(sharedReportMessages[0]).toContain(statusArguments.summary)
    await responsibilityDialog.getByRole('button', { name: 'Cancel' }).click()
    await page.setViewportSize(viewport)

    const existingSessionIds = new Set(scaffold.ctx.workspaceRegistry.list().flatMap(workspace => workspace.sessionIds))
    await page.getByRole('button', { name: 'New session', exact: true }).filter({ hasText: 'New Session' }).click()
    await page.getByRole('treeitem', { selected: true }).filter({ hasText: 'New Session' }).waitFor({ timeout: 10_000 })
    await expect.poll(() => scaffold.ctx.workspaceRegistry.list().flatMap(workspace => workspace.sessionIds)
      .find(sessionId => !existingSessionIds.has(sessionId))).toBeDefined()
    const freshCoordinatorSessionId = scaffold.ctx.workspaceRegistry.list().flatMap(workspace => workspace.sessionIds)
      .find(sessionId => !existingSessionIds.has(sessionId))
    if (freshCoordinatorSessionId === undefined || freshCoordinatorSessionId === coordinatorSessionId) {
      throw new Error('The recovery journey did not create an independent coordinator Session.')
    }
    await input.fill('/coo')
    const reopenSuggestions = page.getByRole('listbox').last()
    await reopenSuggestions.waitFor({ timeout: 10_000 })
    await reopenSuggestions.getByRole('option').filter({ hasText: 'Coordinate Activity' }).click()
    const historyDialog = page.getByRole('dialog', { name: 'Coordinate Activity' })
    await historyDialog.waitFor({ timeout: 10_000 })
    await historyDialog.getByLabel('Activity').selectOption(activity.id)
    const responsibility = historyDialog.locator('details').filter({ hasText: savedTask })
    await responsibility.locator('summary').click()
    await responsibility.getByText(savedProposal.responsibilityId, { exact: true }).waitFor({ state: 'visible' })
    await responsibility.getByText('Prompt admission recorded', { exact: true }).waitFor({ state: 'visible' })
    await responsibility.getByText('Target progress reports', { exact: true }).waitFor({ state: 'visible' })
    const reenteredReportShare = responsibility.getByRole('button', {
      name: 'Ask coordinator to review this target report',
    })
    await reenteredReportShare.waitFor({ state: 'visible' })
    expect(await responsibility.getByRole('status').filter({
      hasText: 'A new target report is available. Review it before adding it to the coordinator conversation.',
    }).count()).toBe(0)
    await page.setViewportSize({ width: 390, height: 844 })
    await reenteredReportShare.scrollIntoViewIfNeeded()
    const reenteredReportLayout = await historyDialog.evaluate(element => ({
      dialogWidth: element.getBoundingClientRect().width,
      viewportWidth: window.innerWidth,
      documentWidth: document.documentElement.scrollWidth,
    }))
    expect(reenteredReportLayout.dialogWidth).toBeLessThanOrEqual(reenteredReportLayout.viewportWidth)
    expect(reenteredReportLayout.documentWidth).toBeLessThanOrEqual(reenteredReportLayout.viewportWidth)
    const reenteredReportBounds = await reenteredReportShare.boundingBox()
    if (reenteredReportBounds === null) throw new Error('The reentered report action is not visible on the narrow screen.')
    expect(reenteredReportBounds.y).toBeGreaterThanOrEqual(0)
    expect(reenteredReportBounds.y + reenteredReportBounds.height).toBeLessThanOrEqual(844)
    await page.screenshot({ path: join(SCREENSHOT_DIR, 'activity-coordination-report-reentry-narrow.png'), fullPage: true })
    await page.setViewportSize(viewport)
    await responsibility.getByText('These are self-reported updates. They do not establish completion, verification, or user acceptance.', { exact: true }).waitFor({ state: 'visible' })
    await responsibility.getByText('Blocked', { exact: true }).waitFor({ state: 'visible' })
    await responsibility.getByText('Waiting for the selected dependency before continuing the read-only review.', { exact: true }).waitFor({ state: 'visible' })
    await responsibility.getByText(new RegExp(`source event ${statusCall.seq}`)).waitFor({ state: 'visible' })
    await reenteredReportShare.click()
    await responsibility.getByRole('status').filter({
      hasText: 'Selected evidence was queued as a coordinator prompt. This does not authorize more work.',
    }).waitFor({ state: 'visible' })
    await page.setViewportSize({ width: 390, height: 844 })
    const recoveredStatus = responsibility.getByText('Blocked', { exact: true })
    const selfReportNotice = responsibility.getByText(
      'These are self-reported updates. They do not establish completion, verification, or user acceptance.',
      { exact: true },
    )
    await recoveredStatus.scrollIntoViewIfNeeded()
    const recoveredStatusBounds = await recoveredStatus.boundingBox()
    if (recoveredStatusBounds === null) {
      throw new Error('The progress status or its self-report limitation did not render on the narrow screen.')
    }
    expect(recoveredStatusBounds.y).toBeGreaterThanOrEqual(0)
    expect(recoveredStatusBounds.y + recoveredStatusBounds.height).toBeLessThanOrEqual(844)
    await page.screenshot({ path: join(SCREENSHOT_DIR, 'activity-coordination-history-reentry-narrow-status.png'), fullPage: true })
    await selfReportNotice.scrollIntoViewIfNeeded()
    const selfReportNoticeBounds = await selfReportNotice.boundingBox()
    if (selfReportNoticeBounds === null) throw new Error('The report limitation did not render on the narrow screen.')
    expect(selfReportNoticeBounds.y).toBeGreaterThanOrEqual(0)
    expect(selfReportNoticeBounds.y + selfReportNoticeBounds.height).toBeLessThanOrEqual(844)
    await page.screenshot({ path: join(SCREENSHOT_DIR, 'activity-coordination-history-reentry-narrow-limitation.png'), fullPage: true })
    const recoveredSummary = responsibility.getByText(
      'Waiting for the selected dependency before continuing the read-only review.', { exact: true },
    )
    await recoveredSummary.scrollIntoViewIfNeeded()
    const narrowHistory = await historyDialog.evaluate(element => ({
      dialogWidth: element.getBoundingClientRect().width,
      viewportWidth: window.innerWidth,
      documentWidth: document.documentElement.scrollWidth,
    }))
    expect(narrowHistory.dialogWidth).toBeLessThanOrEqual(narrowHistory.viewportWidth)
    expect(narrowHistory.documentWidth).toBeLessThanOrEqual(narrowHistory.viewportWidth)
    const recoveredSummaryBounds = await recoveredSummary.boundingBox()
    if (recoveredSummaryBounds === null) throw new Error('The recovered progress report did not render on the narrow screen.')
    expect(recoveredSummaryBounds.x).toBeGreaterThanOrEqual(0)
    expect(recoveredSummaryBounds.x + recoveredSummaryBounds.width).toBeLessThanOrEqual(390)
    await page.screenshot({ path: join(SCREENSHOT_DIR, 'activity-coordination-history-reentry-narrow.png'), fullPage: true })
    await page.setViewportSize(viewport)
    await responsibility.getByRole('button', { name: 'Add this responsibility to this conversation' }).click()
    await responsibility.getByRole('status').filter({ hasText: 'Selected evidence was queued as a coordinator prompt.' }).last()
      .waitFor({ state: 'visible' })
    await page.screenshot({ path: join(SCREENSHOT_DIR, 'activity-coordination-history-reentry.png'), fullPage: true })
    await expect.poll(async () => JSON.stringify(await readPersistedEvents(scaffold, freshCoordinatorSessionId)))
      .toContain('user-selected-activity-responsibility-history')
    const recoveredCoordinatorEvents = await readPersistedEvents(scaffold, freshCoordinatorSessionId)
    const recoveredHistoryInput = recoveredCoordinatorEvents.flatMap(event => event.type === 'user/message'
      ? event.data.content.flatMap(block => block.type === 'text' ? [block.text] : [])
      : []).find(text => text.includes('user-selected-activity-responsibility-history'))
    if (recoveredHistoryInput === undefined) throw new Error('The fresh coordinator did not retain its selected responsibility evidence.')
    expect(recoveredHistoryInput).toContain(statusArguments.summary)
    expect(recoveredHistoryInput).toContain(`"sourceEventSeq": ${statusCall.seq}`)
    expect(recoveredHistoryInput.match(/Waiting for the selected dependency before continuing the read-only review\./gu)).toHaveLength(1)
    const targetEventsAfterReentry = await Promise.all(targetSessions.map(target =>
      readPersistedEvents(scaffold, target.id),
    ))
    expect(countDeliveryInputs(targetEventsAfterReentry[0] ?? [])).toBe(1)
    expect(countDeliveryInputs(targetEventsAfterReentry[1] ?? [])).toBe(0)
  }, 120_000)
})


// Candidate: deterministic provider transport only. Every Activity admission,
// Session event, file operation and target report must come from the shipped
// Host composition. This is a Gateway/runtime test, not a browser UX claim.
type DevelopmentStep = (options: GenerateOptions) => readonly StreamChunk[]

class DevelopmentAdapter extends LlmAdapter {
  readonly requests: GenerateOptions[] = []
  readonly steps: DevelopmentStep[] = []

  override providerRetryPolicy() {
    return resolveRetryPolicy({ mode: 'normal', maxRetries: 0 }, 'Activity causal execution candidate')
  }

  override listModels(provider: string): Promise<readonly LlmModelInfo[]> {
    return Promise.resolve([{ provider, id: 'fixture', name: 'Activity fixture' }])
  }

  override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    return Promise.resolve({ provider, id: model, name: 'Activity fixture', contextWindow: 128_000 })
  }

  override async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.requests.push(options)
    const step = this.steps.shift()
    if (step === undefined) throw new Error('Unscripted Activity model request: ' + options.provider)
    for (const chunk of step(options)) {
      options.signal?.throwIfAborted()
      yield chunk
    }
  }
}

function developmentText(text: string): readonly StreamChunk[] {
  return [
    { type: 'block-start', index: 0, blockType: 'text' },
    { type: 'text-delta', index: 0, text },
    { type: 'block-end', index: 0, block: { type: 'text', text } },
    { type: 'usage', usage: { inputTokens: 10, outputTokens: text.length } },
    { type: 'finish', reason: { kind: 'stop' } },
  ]
}

function developmentCall(name: string, args: object): readonly StreamChunk[] {
  const id = ToolCallId(randomUUID())
  const argumentsJson = JSON.stringify(args)
  return [
    { type: 'block-start', index: 0, blockType: 'tool-call' },
    { type: 'tool-call-delta', index: 0, id, name, argumentsDelta: argumentsJson },
    { type: 'block-end', index: 0, block: { type: 'tool-call', id, name, arguments: argumentsJson } },
    { type: 'usage', usage: { inputTokens: 10, outputTokens: 5 } },
    { type: 'finish', reason: { kind: 'tool-calls' } },
  ]
}

function developmentGit(cwd: string, ...args: string[]): string {
  return execFileSync('git', [
    '-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid',
    '-c', 'commit.gpgsign=false', ...args,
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
  return [
    '{',
    '  "name": "consumer",',
    '  "dsh": {',
    '    "limits": {',
    '      "maxRetries": ' + String(maxRetries),
    '    }',
    '  }',
    '}',
    '',
  ].join('\n')
}

function verifyPublishedSource(): string {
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

/** The last captured number for one pattern: the current turn's tool output, not an earlier replay. */
function lastCapturedNumber(pattern: RegExp, text: string): number {
  const matches = [...text.matchAll(new RegExp(pattern.source, 'gu'))]
  const last = matches.at(-1)?.[1]
  return last === undefined ? Number.NaN : Number(last)
}

function deliveredInput(events: readonly SessionEvent[], requestId: string) {
  return events.filter((event): event is Extract<SessionEvent, { type: 'user/message' }> => event.type === 'user/message'
    && event.data.source.kind === 'user' && 'rpcId' in event.data.source && String(event.data.source.rpcId) === requestId)
}

function completedTurns(events: readonly SessionEvent[]): number {
  return events.filter(event => event.type === 'turn/end').length
}

it('causally executes and recovers two dependent repository responsibilities through the real Host Gateway', async () => {
  // Run only the keyless replay lane. These three isolated provider routes
  // must be the sole model transports used; no provider credentials are needed.
  expect(webSnapshotMode()).toBe('replay')
  expect(process.env.DSH_PERMISSION_MODE ?? 'workspace-write').toBe('workspace-write')
  const scaffold = await launchWebScaffold({ compareReplaySession: false })
  const ctx = scaffold.ctx
  try {
    const coordinatorPath = join(scaffold.workspaceCwd, 'coordinator')
    const contractPath = join(scaffold.workspaceCwd, 'contract')
    const consumerPath = join(scaffold.workspaceCwd, 'consumer')
    await Promise.all([coordinatorPath, contractPath, consumerPath].map(path => mkdir(path)))
    await writeFile(join(contractPath, 'limits.json'), '{\n  "maxRetries": 2\n}\n')
    await writeFile(join(consumerPath, 'read-limits.mjs'), consumerSource(2))
    // The consumer baseline ships its published configuration and a checker that
    // compares it with the shared contract, so an implementation that updates only
    // the runtime check leaves a real, detectable inconsistency behind.
    await writeFile(join(consumerPath, 'package.json'), consumerPackage(2))
    await writeFile(join(consumerPath, 'verify-published.mjs'), verifyPublishedSource())
    for (const path of [contractPath, consumerPath]) {
      developmentGit(path, 'init', '-q')
      developmentGit(path, 'add', '.')
      developmentGit(path, 'commit', '-q', '-m', 'fixture baseline')
    }
    const runConsumer = () => spawnSync(process.execPath, ['read-limits.mjs'], { cwd: consumerPath, encoding: 'utf8' })
    const runVerifier = () => spawnSync(process.execPath, ['verify-published.mjs'], { cwd: consumerPath, encoding: 'utf8' })
    expect(runConsumer().status).toBe(0)
    expect(runVerifier().status).toBe(0)

    const peer = new Peer(ctx, { principal: { kind: 'owner' } })
    async function invoke<T>(namespace: string, method: string, request: object): Promise<T> {
      return await ctx.typertGateway.invoke({ peer, namespace, method, args: { request } }) as T
    }

    const activity = await ctx.homeActivities.create({
      name: 'Evolve shared retry contract',
      objective: 'Raise maxRetries and repair the dependent consumer.',
      boundaries: { inScope: ['Update the contract and consumer.'], outOfScope: ['Do not commit, publish or change permissions.'] },
    })

    async function newTarget(path: string, role: string) {
      const workspace = await ctx.workspaceRegistry.create(path, role)
      const provider = 'activity-causal-' + role
      const adapter = new DevelopmentAdapter()
      ctx.llm.registerAdapter([provider], adapter)
      const { sessionId } = await invoke<SessionCreateValue>('session', 'create', { workspaceId: workspace.id })
      await invoke('session', 'selectModel', { sessionId, provider, model: 'fixture' })
      if (!workspace.sessionIds.includes(sessionId)) await workspace.attachSession(sessionId)
      await ctx.homeActivityAssociations.linkWorkspace(activity.id, workspace.id)
      await ctx.homeActivityAssociations.linkSession(activity.id, sessionId)
      return { workspaceId: workspace.id, sessionId, provider, adapter, cwd: workspace.path }
    }

    const coordinator = await newTarget(coordinatorPath, 'coordinator')
    const contract = await newTarget(contractPath, 'contract')
    const consumer = await newTarget(consumerPath, 'consumer')
    type Target = typeof contract

    function currentEvents(target: Target): readonly SessionEvent[] {
      const agent = ctx.agents.get(target.sessionId)
      if (agent === undefined) throw new Error('Target Agent not available: ' + target.sessionId)
      expect(agent.session.header.cwd).toBe(target.cwd)
      return agent.session.snapshotEvents()
    }

    async function completed(target: Target, before: number) {
      await expect.poll(() => completedTurns(currentEvents(target)), { timeout: 30_000 }).toBe(before + 1)
      const agent = ctx.agents.get(target.sessionId)
      if (agent === undefined) throw new Error('Completed Agent unavailable')
      await agent.whenIdle()
      await ctx.sessions.flush(agent.session)
      const events = await readPersistedEvents(scaffold, target.sessionId)
      expect(events.filter(event => event.type === 'turn/end').at(-1)?.data).toMatchObject({ reason: { kind: 'completed' } })
      return events
    }

    async function recommend(input: string, step: DevelopmentStep) {
      const before = completedTurns(currentEvents(coordinator))
      coordinator.adapter.steps.push(step)
      const receipt = await invoke<SessionPromptValue>('session', 'prompt', {
        sessionId: coordinator.sessionId, requestId: randomUUID(), mode: 'queue',
        content: [{ type: 'text', text: input }],
      })
      expect(receipt.accepted).toBe(true)
      const events = await completed(coordinator, before)
      const source = events.findLast(event => event.type === 'assistant/message' && event.data.message.source.kind === 'model')
      if (source?.type !== 'assistant/message') throw new Error('No actual coordinator model recommendation')
      const task = source.data.message.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('')
      expect(task.length).toBeGreaterThan(0)
      return { task, seq: source.seq }
    }

    async function propose(target: Target, recommendation: { task: string; seq: number }, prerequisite?: string) {
      return await invoke<ActivityResponsibilityProposedFact>('homeActivityCoordination', 'propose', {
        activityId: activity.id, requestId: randomUUID(),
        coordinatingSessionId: coordinator.sessionId, coordinatingWorkspaceId: coordinator.workspaceId,
        sourceEventSeq: recommendation.seq,
        target: { sessionId: target.sessionId, workspaceId: target.workspaceId },
        task: recommendation.task,
        inScope: [recommendation.task], outOfScope: ['Do not change unrelated files or permissions.'],
        expectedOutcome: 'The requested repository change is made and reported.',
        prerequisites: prerequisite === undefined ? [] : [prerequisite], conflictingWork: [],
      })
    }

    /** Dispatch one consumer edit through the confirmed path, after prior work in that Session. */
    async function dispatchEdit(target: Target, proposal: ActivityResponsibilityProposedFact,
      file: string, content: string, summary: string): Promise<ActivityResponsibilityStatusReport> {
      return await dispatchAndRecover(target, proposal, file, content, summary, { priorWork: true })
    }

    /** Dispatch a review responsibility whose finding is derived from the reads it performs. */
    async function dispatchReview(target: Target, proposal: ActivityResponsibilityProposedFact,
      files: readonly string[],
      derive: (messages: unknown) => string): Promise<ActivityResponsibilityStatusReport> {
      const before = completedTurns(currentEvents(target))
      const priorRequests = target.adapter.requests.length
      const priorUserInputs = currentEvents(target).filter(event => event.type === 'user/message' && event.data.source.kind === 'user').length
      const lastSeqBefore = currentEvents(target).at(-1)?.seq ?? 0
      expect(ctx.homeActivityResponsibilities.get(activity.id, proposal.responsibilityId)?.facts.map(fact => fact.kind)).toEqual(['proposed'])
      for (const file of files) {
        target.adapter.steps.push(() => developmentCall('read', { file_path: file }))
      }
      let reported = ''
      target.adapter.steps.push((options) => {
        const summary = derive(options.messages)
        reported = summary
        return developmentCall('report_activity_responsibility_status', {
          activityId: activity.id, responsibilityId: proposal.responsibilityId, status: 'ready', summary,
        })
      })
      target.adapter.steps.push(() => developmentText(reported))
      const request = {
        activityId: activity.id, responsibilityId: proposal.responsibilityId,
        proposalFactId: proposal.id, proposal: proposal.proposal, confirmationRequestId: randomUUID(),
      }
      const admitted = await invoke<ActivityCoordinationDispatchResult>('homeActivityCoordination', 'dispatchConfirmed', request)
      expect(admitted).toMatchObject({ outcome: 'accepted', recorded: true })
      const events = await completed(target, before)
      expect(deliveredInput(events, admitted.promptRequestId)).toHaveLength(1)
      expect(events.filter(event => event.type === 'user/message' && event.data.source.kind === 'user'))
        .toHaveLength(priorUserInputs + 1)
      const calls = events.filter((event): event is Extract<SessionEvent, { type: 'tool/call' }> => event.type === 'tool/call' && event.seq > lastSeqBefore)
      expect(calls.map(call => call.data.name))
        .toEqual([...files.map(() => 'read'), 'report_activity_responsibility_status'])
      for (const call of calls) {
        const results = events.filter((event): event is Extract<SessionEvent, { type: 'tool/result' }> =>
          event.type === 'tool/result' && event.data.message.toolCallId === call.data.callId)
        expect(results).toHaveLength(1)
        expect(results[0]?.data.message.isError).toBe(false)
      }
      expect(target.adapter.requests).toHaveLength(priorRequests + files.length + 2)
      const recovered = await invoke<ActivityCoordinationReconcileResult>('homeActivityCoordination', 'reconcileResponsibility', {
        activityId: activity.id, responsibilityId: proposal.responsibilityId,
        workspaceId: target.workspaceId, sessionId: target.sessionId,
      })
      expect(recovered.reportState).toBe('reported')
      const report = recovered.statusReports?.[0]
      if (report === undefined) throw new Error('No recovered review report')
      return report
    }

    async function dispatchAndRecover(target: Target, proposal: ActivityResponsibilityProposedFact,
      file: string, content: string, summary: string,
      options: { readonly priorWork?: boolean } = {}): Promise<ActivityResponsibilityStatusReport> {
      const before = completedTurns(currentEvents(target))
      const priorRequests = target.adapter.requests.length
      const priorUserInputs = currentEvents(target).filter(event => event.type === 'user/message' && event.data.source.kind === 'user').length
      const lastSeqBefore = currentEvents(target).at(-1)?.seq ?? 0
      if (options.priorWork !== true) {
        expect(before).toBe(0)
        expect(priorRequests).toBe(0)
        expect(currentEvents(target).filter(event => event.type === 'tool/call')).toEqual([])
      }
      expect(ctx.homeActivityResponsibilities.get(activity.id, proposal.responsibilityId)?.facts.map(fact => fact.kind)).toEqual(['proposed'])
      target.adapter.steps.push(
        (options) => {
          expect(options.provider).toBe(target.provider)
          expect(options.tools?.map(tool => tool.name)).toEqual(expect.arrayContaining([
            'read', 'write', 'report_activity_responsibility_status',
          ]))
          const delivered = JSON.stringify(options.messages)
          expect(delivered).toContain(proposal.proposal.task)
          expect(delivered).toContain(proposal.responsibilityId)
          expect(delivered).toContain(activity.id)
          return developmentCall('read', { file_path: file })
        },
        () => developmentCall('write', { file_path: file, content }),
        () => developmentCall('report_activity_responsibility_status', {
          activityId: activity.id, responsibilityId: proposal.responsibilityId, status: 'ready', summary,
        }),
        () => developmentText(summary),
      )
      const request = {
        activityId: activity.id, responsibilityId: proposal.responsibilityId,
        proposalFactId: proposal.id, proposal: proposal.proposal, confirmationRequestId: randomUUID(),
      }
      // The ONLY target prompt must be the native prompt reached by this
      // authenticated confirmation. No target followup or ledger-store calls.
      const admitted = await invoke<ActivityCoordinationDispatchResult>('homeActivityCoordination', 'dispatchConfirmed', request)
      expect(admitted).toMatchObject({ outcome: 'accepted', recorded: true })
      expect(admitted.history.facts.map(fact => fact.kind)).toEqual([
        'proposed', 'confirmed', 'dispatch-attempted', 'dispatch-settled',
      ])
      const events = await completed(target, before)
      const inputs = deliveredInput(events, admitted.promptRequestId)
      expect(inputs).toHaveLength(1)
      expect(events.filter(event => event.type === 'user/message' && event.data.source.kind === 'user')).toHaveLength(priorUserInputs + 1)
      const input = inputs[0]
      if (input === undefined) throw new Error('Missing correlated delivery input')
      const calls = events.filter((event): event is Extract<SessionEvent, { type: 'tool/call' }> => event.type === 'tool/call' && event.seq > lastSeqBefore)
      expect(calls.map(call => call.data.name)).toEqual(['read', 'write', 'report_activity_responsibility_status'])
      for (const call of calls) {
        expect(call.seq).toBeGreaterThan(input.seq)
        const results = events.filter((event): event is Extract<SessionEvent, { type: 'tool/result' }> =>
          event.type === 'tool/result' && event.data.message.toolCallId === call.data.callId)
        expect(results).toHaveLength(1)
        const result = results[0]
        if (result === undefined) throw new Error('Missing result for ' + call.data.name)
        expect(result.data.message.isError).toBe(false)
        expect(result.seq).toBeGreaterThan(call.seq)
      }
      const statusCall = calls[2]
      if (statusCall === undefined) throw new Error('No actual status-tool call')
      const recovered = await invoke<ActivityCoordinationReconcileResult>('homeActivityCoordination', 'reconcileResponsibility', {
        activityId: activity.id, responsibilityId: proposal.responsibilityId,
        workspaceId: target.workspaceId, sessionId: target.sessionId,
      })
      expect(recovered.reportState).toBe('reported')
      const finalAssistant = events.findLast(event => event.type === 'assistant/message')
      const turnEnd = events.findLast(event => event.type === 'turn/end')
      if (finalAssistant === undefined || turnEnd === undefined) throw new Error('Missing completed target turn evidence')
      expect(recovered.report).toMatchObject({
        targetSessionId: target.sessionId, promptRequestId: admitted.promptRequestId, summary,
        sourceEventSeqs: [input.seq, finalAssistant.seq, turnEnd.seq],
      })
      expect(recovered.statusReports).toHaveLength(1)
      const status = recovered.statusReports?.[0]
      expect(status).toMatchObject({
        targetSessionId: target.sessionId, promptRequestId: admitted.promptRequestId,
        sourceEventSeq: statusCall.seq, source: 'target-session-status-tool', status: 'ready', summary,
      })
      if (status === undefined) throw new Error('No recovered status-tool report')
      expect(target.adapter.steps).toHaveLength(0)
      expect(target.adapter.requests).toHaveLength(priorRequests + 4)

      // Repeating the same confirmed request must not start another target turn.
      const replay = await invoke<ActivityCoordinationDispatchResult>('homeActivityCoordination', 'dispatchConfirmed', request)
      expect(replay).toMatchObject({ outcome: 'accepted', promptRequestId: admitted.promptRequestId })
      expect(replay.history.facts.filter(fact => fact.kind === 'dispatch-attempted')).toHaveLength(1)
      const targetAgent = ctx.agents.get(target.sessionId)
      if (targetAgent === undefined) throw new Error('Target disappeared during repeat confirmation')
      await targetAgent.whenIdle()
      await ctx.sessions.flush(targetAgent.session)
      const afterReplay = await readPersistedEvents(scaffold, target.sessionId)
      expect(deliveredInput(afterReplay, admitted.promptRequestId)).toHaveLength(1)
      expect(completedTurns(afterReplay)).toBe(before + 1)
      expect(target.adapter.requests).toHaveLength(priorRequests + 4)
      return status
    }

    const first = await recommend('Recommend the next contract change, raising maxRetries from 2 to 3.',
      (options) => {
        expect(JSON.stringify(options.messages)).toContain('raising maxRetries from 2 to 3')
        return developmentText('Raise maxRetries to 3 in limits.json.')
      })
    const firstProposal = await propose(contract, first)
    expect(developmentGit(contractPath, 'diff')).toBe('')
    expect(developmentGit(consumerPath, 'diff')).toBe('')
    const firstReport = await dispatchAndRecover(contract, firstProposal, 'limits.json',
      '{\n  "maxRetries": 3\n}\n', 'Contract changed: maxRetries=3.')
    expect(JSON.parse(await readFile(join(contractPath, 'limits.json'), 'utf8'))).toEqual({ maxRetries: 3 })
    const firstDiff = developmentGit(contractPath, 'diff', '--unified=0')
    expect(firstDiff).toContain('+  "maxRetries": 3')
    expect(developmentGit(consumerPath, 'diff')).toBe('')
    const broken = runConsumer()
    expect(broken.status).not.toBe(0)
    expect(broken.stderr).toContain('retry contract mismatch')
    expect(consumer.adapter.requests).toHaveLength(0)

    // The recovered target report is deliberately shared with the coordinator.
    // The deterministic second recommendation depends on that actual input,
    // not on a pre-written second proposal or a fabricated target report.
    const second = await recommend('Review recovered target report ' + firstReport.id + ': ' + firstReport.summary,
      (options) => {
        const messages = JSON.stringify(options.messages)
        expect(messages).toContain(firstReport.id)
        expect(messages).toContain(firstReport.summary)
        const observed = /Contract changed: maxRetries=(\d+)/u.exec(messages)?.[1]
        if (observed === undefined) throw new Error('Recovered report did not identify the new contract value')
        return developmentText('Update read-limits.mjs to expect maxRetries=' + observed + '.')
      })
    const expected = Number(/maxRetries=(\d+)/u.exec(second.task)?.[1])
    expect(expected).toBe(3)
    const secondProposal = await propose(consumer, second, 'Recovered contract report ' + firstReport.id + ': ' + firstReport.summary)
    expect(secondProposal.source.eventSeq).toBe(second.seq)
    expect(secondProposal.proposal.prerequisites[0]).toContain(firstReport.id)
    expect(developmentGit(consumerPath, 'diff')).toBe('')
    await dispatchAndRecover(consumer, secondProposal, 'read-limits.mjs', consumerSource(expected),
      'Consumer repaired: expectedRetries=' + String(expected) + '.')
    expect(developmentGit(contractPath, 'diff', '--unified=0')).toBe(firstDiff)
    expect(developmentGit(consumerPath, 'diff', '--unified=0')).toContain('+const expectedRetries = 3')
    expect(await readFile(join(consumerPath, 'read-limits.mjs'), 'utf8')).toBe(consumerSource(3))
    expect(runConsumer().status).toBe(0)
    expect(coordinator.adapter.steps).toHaveLength(0)
    expect(coordinator.adapter.requests).toHaveLength(2)
    expect(currentEvents(coordinator).filter(event => event.type === 'tool/call')).toEqual([])

    // The second responsibility updated only the runtime check, so the consumer's
    // published configuration is now genuinely inconsistent with the contract.
    expect(runVerifier().status).not.toBe(0)
    expect(runVerifier().stderr).toContain('published configuration inconsistent')

    // A separate review Session inspects the returned implementation with real tools
    // in the same Workspace as the consumer it reviews.
    const reviewProvider = 'activity-causal-review'
    const reviewAdapter = new DevelopmentAdapter()
    ctx.llm.registerAdapter([reviewProvider], reviewAdapter)
    const reviewCreated = await invoke<SessionCreateValue>('session', 'create', { workspaceId: consumer.workspaceId })
    const reviewSessionId = reviewCreated.sessionId
    await invoke('session', 'selectModel', { sessionId: reviewSessionId, provider: reviewProvider, model: 'fixture' })
    await ctx.homeActivityAssociations.linkSession(activity.id, reviewSessionId)
    const review: Target = {
      workspaceId: consumer.workspaceId, sessionId: reviewSessionId, provider: reviewProvider,
      adapter: reviewAdapter, cwd: consumerPath,
    }
    // The coordinator assigns an independent review responsibility over the
    // returned implementation, through the same Activity mechanism as any other.
    const reviewTask = await recommend(
      'The consumer implementation responsibility is complete. Recommend one independent review responsibility over the returned implementation.',
      (options) => {
        expect(JSON.stringify(options.messages)).toContain('independent review')
        return developmentText('Independently review the consumer implementation and report whether its published configuration matches the shared contract.')
      })
    const reviewProposal = await propose(review, reviewTask)
    const reviewReport = await dispatchReview(review, reviewProposal,
      ['read-limits.mjs', 'package.json'],
      (messages) => {
        // The finding is derived from what the reads actually returned.
        const seen = JSON.stringify(messages)
        const runtime = lastCapturedNumber(/expectedRetries = (\d+)/u, seen)
        const published = lastCapturedNumber(/\\"maxRetries\\":\s*(\d+)/u, seen)
        if (!Number.isFinite(runtime) || !Number.isFinite(published)) {
          throw new Error('The review could not observe both values from the returned file contents.')
        }
        return runtime === published
          ? 'Review: consumer implementation is consistent; runtime expects ' + String(runtime) + ' and the published configuration advertises ' + String(published) + '.'
          : 'Finding: the published configuration advertises maxRetries=' + String(published)
            + ' while the runtime check requires ' + String(runtime) + '. The published configuration is stale.'
      })
    expect(reviewReport.summary).toContain('published configuration advertises')

    // The recovered review report, with its identity, reaches the coordinator
    // conversation as attributed evidence rather than as a test constant.
    expect(reviewReport.id).toBeDefined()
    const correction = await recommend('Recovered review report ' + reviewReport.id + ': ' + reviewReport.summary,
      (options) => {
        const messages = JSON.stringify(options.messages)
        expect(messages).toContain(reviewReport.id)
        expect(messages).toContain(reviewReport.summary)
        const required = /requires (\d+)/u.exec(reviewReport.summary)?.[1]
        if (required === undefined) throw new Error('The recovered review report did not identify the required value')
        return developmentText('Update the consumer published configuration to maxRetries=' + required + '.')
      })
    const requiredValue = Number(/maxRetries=(\d+)/u.exec(correction.task)?.[1])
    expect(requiredValue).toBe(3)
    const correctionProposal = await propose(consumer, correction, 'Recovered review report ' + reviewReport.id + ': ' + reviewReport.summary)
    expect(JSON.stringify(correctionProposal.proposal.prerequisites)).toContain(reviewReport.summary)
    const correctionReport = await dispatchEdit(consumer, correctionProposal, 'package.json', consumerPackage(requiredValue),
      'Published configuration corrected to match the contract.')
    expect(correctionReport.summary).toContain('corrected')

    // Independent functional verification of the corrected repository pair.
    expect(JSON.parse(await readFile(join(consumerPath, 'package.json'), 'utf8')))
      .toEqual({ name: 'consumer', dsh: { limits: { maxRetries: 3 } } })
    expect(developmentGit(consumerPath, 'diff', '--unified=0')).toContain('+      "maxRetries": 3')
    expect(runConsumer().status).toBe(0)
    expect(runVerifier().status).toBe(0)
    expect(JSON.parse(await readFile(join(contractPath, 'limits.json'), 'utf8'))).toEqual({ maxRetries: 3 })

    // Changed evidence: a consistent configuration must not produce a corrective finding.
    const consistentTask = await recommend('The consumer has been corrected. Recommend whether another review is warranted.',
      (options) => {
        expect(JSON.stringify(options.messages)).toContain('corrected')
        return developmentText('Re-review the consumer implementation after the correction.')
      })
    const reReviewProposal = await propose(review, consistentTask)
    const reReviewReport = await dispatchReview(review, reReviewProposal, ['read-limits.mjs', 'package.json'],
      (messages) => {
        const seen = JSON.stringify(messages)
        const runtime = lastCapturedNumber(/expectedRetries = (\d+)/u, seen)
        const published = lastCapturedNumber(/\\"maxRetries\\":\s*(\d+)/u, seen)
        if (runtime !== published) throw new Error('The corrected implementation must be consistent')
        return 'Review: consumer implementation is consistent; runtime expects ' + String(runtime)
          + ' and the published configuration advertises ' + String(published) + '.'
      })
    expect(reReviewReport.summary).toContain('is consistent')
    expect(reReviewReport.summary).not.toContain('stale')
    // No corrective responsibility follows a consistent review.
    expect(ctx.homeActivityResponsibilities.list(activity.id).filter(history =>
      history.facts.some(fact => fact.kind === 'proposed' && fact.proposal.task.startsWith('Update the consumer published configuration')))).toHaveLength(1)

  } finally {
    await scaffold.close()
  }
}, 180_000)
