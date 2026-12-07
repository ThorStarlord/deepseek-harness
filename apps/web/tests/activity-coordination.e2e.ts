// Keyless assembled-Web evidence for Activity-scoped discovery, confirmed delivery, and deliberate history reentry.
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Browser, Page } from 'playwright'
import { chromium } from 'playwright'
import { ToolCallId, createAssistantMessage, createToolResultMessage } from '@deepseek-ai/dsh-llm'
import { afterAll, beforeAll, describe, expect, it, onTestFailed } from 'vitest'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace/types'
import {
  launchWebScaffold, readPersistedEvents, seedSession, type WebScaffold,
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

    const dialog = page.getByRole('dialog', { name: 'Add Activity context to conversation' })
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
    const historyDialog = page.getByRole('dialog', { name: 'Add Activity context to conversation' })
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
