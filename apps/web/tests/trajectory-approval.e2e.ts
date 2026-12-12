// Web e2e: the shipped Trajectory ledger renders a recorded approval pair.
// The real persistence reader, shipped Web composition, conversation
// assembler, Trajectory Definition and table all participate; this is the
// keyless assembled-page check for the approval provenance row.
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import type { Browser, Page } from 'playwright'
import { chromium } from 'playwright'
import { afterAll, beforeAll, describe, expect, it, onTestFailed } from 'vitest'
import {
  launchWebScaffold, seedSession, watchConsole, webSnapshotMode, type WebScaffold,
} from './scaffold.ts'
import { newEnglishPage, saveFailureShot, WEB_FIXTURE_TIME } from './support.ts'

const FIXTURE = fileURLToPath(new URL('../../../snapshots/web/approval-composer/session.v3.jsonl', import.meta.url))
const MODE = webSnapshotMode()
const SEED_ID = 'trajectory-approval-web-e2e'

async function openTrajectory(page: Page): Promise<void> {
  await page.waitForSelector('[class*="frame"]', { timeout: 30_000 })
  const groupRow = page.locator('[role="treeitem"]').first()
  await groupRow.waitFor({ timeout: 15_000 })
  if (await groupRow.getAttribute('aria-expanded') !== 'true') await groupRow.click()
  const sessionRow = page.locator('[role="treeitem"]').nth(1)
  await sessionRow.waitFor({ timeout: 10_000 })
  if (await sessionRow.getAttribute('aria-selected') !== 'true') await sessionRow.click()
  await page.getByRole('tab', { name: 'Trajectory', exact: true }).click()
  await page.locator('[data-trajectory-scroll] table[data-scroll-ready="true"]').waitFor({ timeout: 15_000 })
}

async function expectApprovalProvenance(page: Page): Promise<void> {
  const ledger = page.locator('[data-trajectory-scroll]')
  const row = ledger.locator('tr[data-kind="approval"]').filter({ hasText: 'bash' })
  await row.waitFor({ timeout: 15_000 })
  const text = await row.textContent()
  expect(text).toContain('Not recorded')
  expect(text).toContain('legacy policy denial')
  expect(text).not.toContain('Delegated standing grant')
  expect(text).not.toContain('Policy rejection')
  const delegated = ledger.locator('tr[data-kind="approval"]').filter({ hasText: 'Delegated standing grant' })
  await delegated.waitFor({ timeout: 15_000 })
  expect(await delegated.textContent()).toContain('read')
  const policy = ledger.locator('tr[data-kind="approval"]').filter({ hasText: 'Policy rejection (never)' })
  await policy.waitFor({ timeout: 15_000 })
  expect(await policy.textContent()).toContain('grep')
  expect(await row.locator('[data-role-kind="approval"]').getAttribute('class')).not.toMatch(/undefined/)
}

describe.skipIf(MODE === 'record')('web e2e: approval provenance in Trajectory', () => {
  let scaffold: WebScaffold
  let browser: Browser
  let page: Page
  let tripwire: ReturnType<typeof watchConsole>

  beforeAll(async () => {
    scaffold = await launchWebScaffold()
    const fixture = await readFile(FIXTURE, 'utf8')
    const decided = '{"type":"approval/decided","data":{"id":"{{approval:1}}","outcome":"allowed-once"}}'
    const delegated = '{"type":"approval/asked","data":{"id":"approval-2","toolName":"read","callId":"approval-write","reason":"delegated read"}}\n{"type":"approval/decided","data":{"id":"approval-2","outcome":"allowed-once","authorization":"delegated-autonomy"}}'
    const policy = '{"type":"approval/asked","data":{"id":"approval-3","toolName":"grep"}}\n{"type":"approval/decided","data":{"id":"approval-3","outcome":"rejected","authorization":"policy-never"}}'
    expect(fixture).toContain(decided)
    await seedSession(scaffold, fixture.replace(decided, `${decided}\n${delegated}\n${policy}`), SEED_ID, undefined, { createdAt: WEB_FIXTURE_TIME })
    browser = await chromium.launch()
    page = await newEnglishPage(browser)
    await page.clock.setFixedTime(WEB_FIXTURE_TIME)
    tripwire = watchConsole(page)
    await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
    await openTrajectory(page)
  }, 120_000)

  afterAll(async () => {
    await browser?.close()
    await scaffold?.close()
  })

  it('keeps approval provenance after a reload and re-open', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-trajectory-approval'))
    await expectApprovalProvenance(page)

    await page.reload({ waitUntil: 'load' })
    await page.clock.setFixedTime(WEB_FIXTURE_TIME)
    await openTrajectory(page)
    await expectApprovalProvenance(page)

    if (process.env.DSH_TRAJECTORY_SHOT) {
      await page.screenshot({ path: process.env.DSH_TRAJECTORY_SHOT, fullPage: true })
    }
    expect(tripwire.pageErrors).toEqual([])
    expect(tripwire.warnings).toEqual([])
  }, 90_000)
})
