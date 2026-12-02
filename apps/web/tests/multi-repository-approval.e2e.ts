// Keyless assembled-Web inspection of the repository-read approval copy.
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import type { Browser, Page } from 'playwright'
import { expect, it } from 'vitest'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import type { PreToolDecision, ToolExecution, ToolExecutionToken } from '@deepseek-ai/dsh-tools'
import { textResponse, toolCallResponse } from '../../../packages/core/agent-loop/tests/mock-adapter.ts'
import { fixtureUserPrompts, launchWebScaffold, webSnapshotMode } from './scaffold.ts'
import { newEnglishPage } from './support.ts'

const execFileAsync = promisify(execFile)
const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url))
const DIR = fileURLToPath(new URL('../../../snapshots/web/approval-composer', import.meta.url))
const PARENT_FIXTURE = join(DIR, 'session.v3.jsonl')
const READ_ONLY_PRESET = join(REPO_ROOT, 'packages/bundle/web-app/presets/multi-repository-read-only.patch.yml')
const MODE = webSnapshotMode()

it.skipIf(MODE === 'record')('shows partial-enforcement limits before a repository-read decision', async () => {
  const fixtureRoot = await mkdtemp(join(tmpdir(), 'dsh-web-multirepository-approval-'))
  let browser: Browser | undefined
  let page: Page | undefined
  let scaffold: Awaited<ReturnType<typeof launchWebScaffold>> | undefined
  let turnSettled: Promise<unknown> | undefined
  let runFailure: unknown
  let runFailed = false
  try {
    const replayOverride = join(fixtureRoot, 'coordinator.override.json')
    const repositories = [join(fixtureRoot, 'alpha'), join(fixtureRoot, 'beta')] as const
    for (const [index, path] of repositories.entries()) await prepareRepository(path, index === 0 ? 'Alpha' : 'Beta')

    const parentFixture = await readFile(PARENT_FIXTURE, 'utf8')
    const prompt = fixtureUserPrompts(parentFixture)[0]
    if (prompt === undefined) throw new Error('multi-repository snapshot has no coordinator prompt')
    const args = { repositories, task: 'Inspect the selected repositories with read-only workers.' }
    await writeFile(replayOverride, JSON.stringify([
      { kind: 'chunks', chunks: toolCallResponse('coordinate-repositories-approval', 'coordinate_repositories', args) },
      { kind: 'chunks', chunks: textResponse('COORDINATION_REPLAY_COMPLETE') },
    ]))

    scaffold = await launchWebScaffold({
      replayFixture: PARENT_FIXTURE,
      replayOverride,
      compareReplaySession: false,
      extraOverlayPath: READ_ONLY_PRESET,
    })
    const coordinatorWorkspace = await scaffold.ctx.workspaceRegistry.create(scaffold.workspaceCwd, 'Coordinator fixture')
    const { sessionId } = await scaffold.ctx.sessionController.create({ cwd: scaffold.workspaceCwd })
    await coordinatorWorkspace.attachSession(sessionId)
    const coordinator = scaffold.ctx.agents.get(sessionId)
    if (coordinator === undefined) throw new Error('coordinator Session has no Agent')
    for (const [index, path] of repositories.entries()) {
      await scaffold.ctx.workspaceRegistry.create(path, index === 0 ? 'Alpha fixture' : 'Beta fixture')
    }
    const probeCallId = ToolCallId('approval-copy-probe')
    const probeDecision = await scaffold.ctx.waterfall('tools/pre-execute', {
      name: 'coordinate_repositories',
      callId: probeCallId,
      rootCallId: probeCallId,
      arguments: args,
      agent: coordinator,
      signal: new AbortController().signal,
      token: Symbol('approval-copy-probe') as ToolExecutionToken,
    } satisfies ToolExecution, () => Promise.resolve<PreToolDecision>({ kind: 'allow' }))
    expect(probeDecision.kind).toBe('ask')
    if (probeDecision.kind !== 'ask') throw new Error('read-only repository request was not presented for approval')
    expect(probeDecision.displayReason?.en).toContain(
      'Warning: With partial sandbox enforcement, DSH runs fixed Git reads',
    )

    browser = await chromium.launch()
    page = await newEnglishPage(browser)
    await page.setViewportSize({ width: 900, height: 700 })
    await page.addInitScript((id) => {
      localStorage.setItem('dsh.sessions.current', JSON.stringify({ sessionId: id }))
    }, String(sessionId))
    await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
    await page.waitForSelector('[class*="frame"]', { timeout: 30_000 })
    await page.getByRole('button', { name: 'Choose workspace', exact: true }).click()
    await page.getByRole('menuitem', { name: 'Coordinator fixture', exact: true }).click()
    await page.locator('[data-composer-input][contenteditable="true"]').first().waitFor({ timeout: 30_000 })

    const selectedSessionId = await page.evaluate(() => {
      const saved = localStorage.getItem('dsh.sessions.current')
      return saved === null ? undefined : (JSON.parse(saved) as { sessionId?: string }).sessionId
    })
    expect(selectedSessionId).toBe(String(sessionId))

    const settled = scaffold.whenTurnSettled(60_000)
    turnSettled = settled
    const input = page.locator('[data-composer-input]').first()
    await input.fill(prompt)
    await input.press('Enter')

    const approval = page.locator('[data-approval-key]')
    await approval.waitFor({ timeout: 30_000 })
    const partialWarning = 'Warning: With partial sandbox enforcement, DSH runs fixed Git reads in a host process outside the operating-system sandbox. On Git 2.31 or newer, it disables the local clean/process filters found before this comparison; a concurrent local Git configuration change is not covered.'
    const versionWarning = 'Working-tree comparisons require Git 2.31 or newer; older versions stop with an error.'
    const scroll = approval.locator('[data-approval-scroll]')
    const approvalText = await scroll.innerText()
    const warningStart = 'Warning: With partial sandbox enforcement, DSH runs fixed Git reads in a host process outside the operating-system sandbox.'
    expect(approvalText).toContain('Review both repository roots and the task below before deciding; scroll within the details if needed.')
    expect(approvalText).toContain('Repository 1:')
    expect(approvalText).toContain('Repository 2:')
    expect(approvalText).toContain(`Task: ${args.task}`)
    expect(approvalText).toContain(partialWarning)
    expect(approvalText).toContain(versionWarning)
    expect(approvalText.indexOf(partialWarning)).toBeLessThan(approvalText.indexOf('Repository 1:'))
    expect(approvalText.indexOf(versionWarning)).toBeLessThan(approvalText.indexOf('Repository 1:'))
    const warningViewport = await approval.evaluate((root, phrase) => {
      const scroll = root.querySelector<HTMLElement>('[data-approval-scroll]')
      if (scroll === null) return undefined
      const walker = document.createTreeWalker(scroll, NodeFilter.SHOW_TEXT)
      const nodes: Text[] = []
      let text = ''
      let node: Node | null
      while ((node = walker.nextNode()) !== null) {
        if (node.nodeType !== Node.TEXT_NODE) continue
        nodes.push(node as Text)
        text += node.textContent ?? ''
      }
      const offset = text.indexOf(phrase)
      if (offset < 0) return undefined
      const locate = (position: number): { readonly node: Text; readonly offset: number } | undefined => {
        let consumed = 0
        for (const textNode of nodes) {
          const length = textNode.textContent?.length ?? 0
          if (position <= consumed + length) return { node: textNode, offset: position - consumed }
          consumed += length
        }
        return undefined
      }
      const start = locate(offset)
      const end = locate(offset + phrase.length)
      if (start === undefined || end === undefined) return undefined
      const range = document.createRange()
      range.setStart(start.node, start.offset)
      range.setEnd(end.node, end.offset)
      const viewport = scroll.getBoundingClientRect()
      const rects = [...range.getClientRects()]
      return {
        atTop: scroll.scrollTop === 0,
        visible: rects.length > 0 && rects.every(rect => rect.top >= viewport.top && rect.bottom <= viewport.bottom),
      }
    }, warningStart)
    expect(warningViewport).toEqual({ atTop: true, visible: true })
    expect(await approval.getByText(/On Windows/u).count()).toBe(0)
    await page.setViewportSize({ width: 390, height: 640 })
    const reject = approval.getByRole('button', { name: 'Reject' })
    const allow = approval.getByRole('button', { name: 'Allow once' })
    const scrollState = await scroll.evaluate((element) => {
      const approval = element.closest<HTMLElement>('[data-approval-key]')
      const actions = [...approval?.querySelectorAll<HTMLButtonElement>('button') ?? []]
      if (approval === null || approval === undefined || actions.length !== 2) return undefined
      const body = element.getBoundingClientRect()
      const actionRects = actions.map(action => action.getBoundingClientRect())
      return {
        overflows: element.scrollHeight > element.clientHeight,
        actionsOutsideDetails: actions.every(action => !element.contains(action)),
        actionsVisibleInWindow: actionRects.every(rect => rect.top >= 0 && rect.bottom <= window.innerHeight),
        actionsFollowDetails: actionRects.every(rect => rect.top >= body.bottom),
      }
    })
    expect(scrollState).toEqual({ overflows: true, actionsOutsideDetails: true, actionsVisibleInWindow: true, actionsFollowDetails: true })
    await scroll.evaluate((element) => { element.scrollTop = element.scrollHeight })
    const actionVisibleAtEnd = await reject.evaluate((button) => {
      const action = button.getBoundingClientRect()
      return action.top >= 0 && action.bottom <= window.innerHeight
    })
    expect(actionVisibleAtEnd).toBe(true)
    expect(await allow.isVisible()).toBe(true)
    expect(await allow.isEnabled()).toBe(true)
    const allowVisibleAtEnd = await allow.evaluate((button) => {
      const action = button.getBoundingClientRect()
      return action.top >= 0 && action.bottom <= window.innerHeight
    })
    expect(allowVisibleAtEnd).toBe(true)
    await reject.click()

    const settledSessionId = await settled
    expect(String(settledSessionId)).toBe(String(coordinator.id))
    expect(coordinator.session.snapshotEvents().some(event => event.type === 'assistant/message'
      && event.data.message.content.some(block => block.type === 'text' && block.text === 'COORDINATION_REPLAY_COMPLETE')))
      .toBe(true)
    expect(scaffold.ctx.agents.list()).toHaveLength(1)
    expect(coordinator.session.snapshotEvents().some(event => event.type === 'tool/call'
      && event.data.name === 'coordinate_repositories')).toBe(true)
  } catch (error) {
    runFailed = true
    runFailure = error
  } finally {
    const failures: unknown[] = runFailed ? [runFailure] : []
    if (page !== undefined && runFailed) {
      try {
        const reject = page.getByRole('button', { name: 'Reject' })
        if (await reject.isVisible()) await reject.click({ timeout: 2_000 })
      } catch (error: unknown) {
        failures.push(error)
      }
    }
    if (turnSettled !== undefined) {
      const settled = turnSettled.catch((error: unknown) => failures.push(error))
      if (runFailed) await Promise.race([settled, new Promise<void>(resolve => setTimeout(resolve, 5_000))])
      else await settled
    }
    await Promise.resolve(browser?.close()).catch((error: unknown) => failures.push(error))
    await Promise.resolve(scaffold?.close()).catch((error: unknown) => failures.push(error))
    await rm(fixtureRoot, { recursive: true, force: true, maxRetries: 5 })
      .catch((error: unknown) => failures.push(error))
    if (failures.length === 1) throw failures[0]
    if (failures.length > 1) throw new AggregateError(failures, 'multirepository approval e2e and cleanup failed')
  }
}, 120_000)

async function prepareRepository(root: string, title: string): Promise<void> {
  await mkdir(root, { recursive: true })
  await execFileAsync('git', ['init', '--quiet'], { cwd: root })
  await execFileAsync('git', ['config', 'user.name', 'Snapshot Fixture'], { cwd: root })
  await execFileAsync('git', ['config', 'user.email', 'snapshot@example.invalid'], { cwd: root })
  await writeFile(join(root, 'README.md'), `${title} repository fixture\n`)
  await execFileAsync('git', ['add', '--', 'README.md'], { cwd: root })
  await execFileAsync('git', ['commit', '--quiet', '-m', 'fixture baseline'], {
    cwd: root,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Snapshot Fixture',
      GIT_AUTHOR_EMAIL: 'snapshot@example.invalid',
      GIT_AUTHOR_DATE: '2000-01-01T00:00:00Z',
      GIT_COMMITTER_NAME: 'Snapshot Fixture',
      GIT_COMMITTER_EMAIL: 'snapshot@example.invalid',
      GIT_COMMITTER_DATE: '2000-01-01T00:00:00Z',
    },
  })
}
