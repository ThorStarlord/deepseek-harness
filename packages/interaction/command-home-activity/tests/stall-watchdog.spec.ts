import { expect, it } from 'vitest'
import { SessionId } from '@deepseek-ai/dsh-session'
import { StallWatchdog, type SupervisedTarget, type SupervisedTargetState } from '../src/stall-watchdog.ts'

const SESSION = String(SessionId('00000000-0000-4000-8000-000000000201'))

const target: SupervisedTarget = {
  coordinatorId: SessionId('00000000-0000-4000-8000-000000000202'),
  title: 'Consumer project',
  activityName: 'Bounded objective',
}

interface Fixture {
  readonly watchdog: StallWatchdog
  readonly stalls: string[]
  readonly settled: string[]
  readonly reads: string[]
  readonly expenditures: Array<{ consumed: number; limit: number }>
  state: SupervisedTargetState
  gate: Promise<void> | undefined
}

function fixture(state: SupervisedTargetState = { cursor: 2, running: true }): Fixture {
  const stalls: string[] = []
  const settled: string[] = []
  const reads: string[] = []
  const expenditures: Array<{ consumed: number; limit: number }> = []
  const control: { state: SupervisedTargetState; gate: Promise<void> | undefined } = { state, gate: undefined }
  const watchdog = new StallWatchdog({
    // The interval never fires in these tests; each observation is an explicit tick.
    intervalMs: 3_600_000,
    stallAfterMs: 300,
    readState: async (sessionId) => {
      reads.push(sessionId)
      await control.gate
      return { ...control.state }
    },
    onSettle: (sessionId) => { settled.push(sessionId) },
    onStall: (sessionId) => { stalls.push(sessionId); return true },
    onExpenditure: (_sessionId, _target, consumed, limit) => { expenditures.push({ consumed, limit }); return true },
  })
  return {
    watchdog,
    stalls,
    settled,
    reads,
    expenditures,
    get state() { return control.state },
    set state(value: SupervisedTargetState) { control.state = value },
    get gate() { return control.gate },
    set gate(value: Promise<void> | undefined) { control.gate = value },
  }
}

it('reports one stall after the inactivity interval and re-arms after new progress', async () => {
  const test = fixture()
  test.watchdog.watch(SESSION, target, 2, 1_000)
  await test.watchdog.tick(1_299)
  expect(test.stalls).toEqual([])
  await test.watchdog.tick(1_300)
  expect(test.stalls).toEqual([SESSION])
  await test.watchdog.tick(1_301)
  expect(test.stalls).toEqual([SESSION])

  test.state = { cursor: 3, running: true }
  await test.watchdog.tick(1_400)
  expect(test.stalls).toEqual([SESSION])
  await test.watchdog.tick(1_699)
  expect(test.stalls).toEqual([SESSION])
  await test.watchdog.tick(1_700)
  expect(test.stalls).toEqual([SESSION, SESSION])
  test.watchdog.dispose()
})

it('does not report an idle target as stalled', async () => {
  const test = fixture({ cursor: 2, running: false })
  test.watchdog.watch(SESSION, target, 2, 1_000)
  await test.watchdog.tick(2_000)
  expect(test.stalls).toEqual([])
  test.state = { cursor: 2, running: true }
  await test.watchdog.tick(2_001)
  expect(test.stalls).toEqual([])
  test.watchdog.dispose()
})

it('reports a settlement once and stops supervising the target', async () => {
  const test = fixture()
  test.watchdog.watch(SESSION, target, 2, 1_000)
  expect(test.watchdog.settle(SESSION)).toBe(true)
  expect(test.watchdog.settle(SESSION)).toBe(false)
  expect(test.settled).toEqual([SESSION])
  await test.watchdog.tick(9_000)
  expect(test.stalls).toEqual([])
  test.watchdog.dispose()
})

it('ignores a stale observation after the target was replaced', async () => {
  const test = fixture()
  let release: () => void = () => {}
  test.gate = new Promise<void>((resolve) => { release = resolve })
  test.watchdog.watch(SESSION, target, 2, 1_000)
  const pending = test.watchdog.tick(2_000)
  test.watchdog.watch(SESSION, { ...target, title: 'Replacement target' }, 2, 2_000)
  release()
  test.gate = undefined
  await pending
  expect(test.stalls).toEqual([])
  await test.watchdog.tick(2_400)
  expect(test.stalls).toEqual([SESSION])
  test.watchdog.dispose()
})

it('does not start a second observation while one is pending', async () => {
  const test = fixture()
  let release: () => void = () => {}
  test.gate = new Promise<void>((resolve) => { release = resolve })
  test.watchdog.watch(SESSION, target, 2, 1_000)
  const first = test.watchdog.tick(2_000)
  const second = test.watchdog.tick(2_000)
  expect(test.reads).toEqual([SESSION])
  release()
  test.gate = undefined
  await Promise.all([first, second])
  test.watchdog.dispose()
})

it('retracts a failed admission without a settlement notice', async () => {
  const test = fixture()
  test.watchdog.watch(SESSION, target, 2, 1_000)
  test.watchdog.retract(SESSION)
  await test.watchdog.tick(2_000)
  expect(test.settled).toEqual([])
  expect(test.stalls).toEqual([])
  test.watchdog.dispose()
})

it('stops observing after disposal', async () => {
  const test = fixture()
  test.watchdog.watch(SESSION, target, 2, 1_000)
  test.watchdog.dispose()
  await test.watchdog.tick(2_000)
  expect(test.reads).toEqual([])
  expect(test.stalls).toEqual([])
  expect(test.watchdog.settle(SESSION)).toBe(false)
})

it('observes through its own interval and stops on disposal', async () => {
  const stalls: string[] = []
  const watchdog = new StallWatchdog({
    intervalMs: 5,
    stallAfterMs: 1,
    readState: async () => ({ cursor: 1, running: true }),
    onSettle: () => {},
    onStall: (sessionId) => { stalls.push(sessionId); return true },
  })
  watchdog.watch(SESSION, target, 0)
  await new Promise(resolve => setTimeout(resolve, 40))
  watchdog.dispose()
  expect(stalls.length).toBeGreaterThan(0)
})

it('ignores a target watched after disposal', async () => {
  const test = fixture()
  test.watchdog.dispose()
  test.watchdog.watch(SESSION, target, 2, 1_000)
  await test.watchdog.tick(2_000)
  expect(test.reads).toEqual([])
})

it('retries the next interval when a stall notice could not be delivered', async () => {
  const stalls: string[] = []
  let delivered = false
  const control = { state: { cursor: 2, running: true } as SupervisedTargetState }
  const watchdog = new StallWatchdog({
    intervalMs: 3_600_000,
    stallAfterMs: 300,
    readState: async () => ({ ...control.state }),
    onSettle: () => {},
    onStall: (sessionId) => {
      stalls.push(sessionId)
      return delivered
    },
  })
  watchdog.watch(SESSION, target, 2, 1_000)
  await watchdog.tick(1_400)
  expect(stalls).toEqual([SESSION])
  await watchdog.tick(1_401)
  expect(stalls).toEqual([SESSION, SESSION])
  delivered = true
  await watchdog.tick(1_402)
  expect(stalls).toEqual([SESSION, SESSION, SESSION])
  await watchdog.tick(1_403)
  expect(stalls).toEqual([SESSION, SESSION, SESSION])
  watchdog.dispose()
})

it('treats a failed state read as transient', async () => {
  let fail = true
  const stalls: string[] = []
  const watchdog = new StallWatchdog({
    intervalMs: 3_600_000,
    stallAfterMs: 300,
    readState: async () => {
      if (fail) throw new Error('state unavailable')
      return { cursor: 2, running: true }
    },
    onSettle: () => {},
    onStall: (sessionId) => { stalls.push(sessionId); return true },
  })
  watchdog.watch(SESSION, target, 2, 1_000)
  await watchdog.tick(1_400)
  expect(stalls).toEqual([])
  fail = false
  await watchdog.tick(1_401)
  expect(stalls).toEqual([SESSION])
  watchdog.dispose()
})

it('reports one budget notice at the threshold and retries an undelivered notice', async () => {
  const notices: { sessionId: string; tokens: number; budget: number }[] = []
  let delivered = false
  const control = { state: { cursor: 2, running: true, tokens: 400 } as SupervisedTargetState }
  const watchdog = new StallWatchdog({
    intervalMs: 3_600_000,
    stallAfterMs: 300,
    readState: async () => ({ ...control.state }),
    onSettle: () => {},
    onStall: () => false,
    onBudget: (sessionId, _target, tokens, budget) => {
      notices.push({ sessionId, tokens, budget })
      return delivered
    },
  })
  watchdog.watch(SESSION, target, 2, 1_000, 500)
  await watchdog.tick(1_100)
  expect(notices).toEqual([])
  control.state = { cursor: 2, running: true, tokens: 500 }
  await watchdog.tick(1_200)
  expect(notices).toEqual([{ sessionId: SESSION, tokens: 500, budget: 500 }])
  delivered = true
  await watchdog.tick(1_300)
  expect(notices).toEqual([
    { sessionId: SESSION, tokens: 500, budget: 500 },
    { sessionId: SESSION, tokens: 500, budget: 500 },
  ])
  control.state = { cursor: 2, running: true, tokens: 900 }
  await watchdog.tick(1_400)
  expect(notices).toHaveLength(2)
  watchdog.dispose()
})

it('does not report a budget without a readable token count or an explicit budget', async () => {
  const notices: string[] = []
  const control = { state: { cursor: 2, running: true, tokens: 900 } as SupervisedTargetState }
  const watchdog = new StallWatchdog({
    intervalMs: 3_600_000,
    stallAfterMs: 300,
    readState: async () => ({ ...control.state }),
    onSettle: () => {},
    onStall: () => false,
    onBudget: (sessionId) => { notices.push(sessionId); return true },
  })
  watchdog.watch(SESSION, target, 2, 1_000)
  await watchdog.tick(1_100)
  expect(notices).toEqual([])
  control.state = { cursor: 2, running: true }
  watchdog.watch(SESSION, target, 2, 1_200, 100)
  await watchdog.tick(1_300)
  expect(notices).toEqual([])
  watchdog.dispose()
})

it('stops reporting a budget after settlement', async () => {
  const notices: string[] = []
  const state = { cursor: 2, running: true, tokens: 800 }
  const watchdog = new StallWatchdog({
    intervalMs: 3_600_000,
    stallAfterMs: 300,
    readState: async () => ({ ...state }),
    onSettle: () => {},
    onStall: () => false,
    onBudget: (sessionId) => { notices.push(sessionId); return true },
  })
  watchdog.watch(SESSION, target, 2, 1_000, 500)
  await watchdog.tick(1_100)
  expect(notices).toEqual([SESSION])
  watchdog.settle(SESSION)
  await watchdog.tick(1_200)
  expect(notices).toEqual([SESSION])
  watchdog.dispose()
})
it('measures the budget from the admission baseline', async () => {
  const notices: { tokens: number; budget: number }[] = []
  const control = { state: { cursor: 2, running: true, tokens: 550 } as SupervisedTargetState }
  const watchdog = new StallWatchdog({
    intervalMs: 3_600_000,
    stallAfterMs: 300,
    readState: async () => ({ ...control.state }),
    onSettle: () => {},
    onStall: () => false,
    onBudget: (_sessionId, _target, tokens, budget) => {
      notices.push({ tokens, budget })
      return true
    },
  })
  watchdog.watch(SESSION, target, 2, 1_000, 100, 500)
  await watchdog.tick(1_100)
  expect(notices).toEqual([])
  control.state = { cursor: 2, running: true, tokens: 600 }
  await watchdog.tick(1_200)
  expect(notices).toEqual([{ tokens: 100, budget: 100 }])
  watchdog.dispose()
})

it('reports one soft review notice when an estimated-hard envelope reaches 80 percent', async () => {
  const test = fixture({ cursor: 2, running: true, expenditure: { consumed: 79, limit: 100 } })
  test.watchdog.watch(SESSION, target, 2, 1_000)
  await test.watchdog.tick(1_100)
  expect(test.expenditures).toEqual([])
  test.state = { cursor: 2, running: true, expenditure: { consumed: 80, limit: 100 } }
  await test.watchdog.tick(1_200)
  expect(test.expenditures).toEqual([{ consumed: 80, limit: 100 }])
  await test.watchdog.tick(1_300)
  expect(test.expenditures).toHaveLength(1)
  test.watchdog.dispose()
})

it('marks an expenditure review as notified without an onExpenditure callback', async () => {
  const stalls: string[] = []
  const watchdog = new StallWatchdog({
    intervalMs: 3_600_000,
    stallAfterMs: 300,
    readState: async () => ({ cursor: 2, running: true, expenditure: { consumed: 90, limit: 100 } }),
    onSettle: () => {},
    onStall: (sessionId) => { stalls.push(sessionId); return true },
  })
  watchdog.watch(SESSION, target, 2, 1_000)
  await watchdog.tick(1_100)
  await watchdog.tick(1_200)
  expect(stalls).toEqual([])
  watchdog.dispose()
})
it('marks a budget notice as notified without an onBudget callback', async () => {
  const stalls: string[] = []
  const watchdog = new StallWatchdog({
    intervalMs: 3_600_000,
    stallAfterMs: 300,
    readState: async () => ({ cursor: 2, running: true, tokens: 100 }),
    onSettle: () => {},
    onStall: (sessionId) => { stalls.push(sessionId); return true },
  })
  watchdog.watch(SESSION, target, 2, 1_000, 50, 0)
  await watchdog.tick(1_100)
  await watchdog.tick(1_200)
  expect(stalls).toEqual([])
  watchdog.dispose()
})
it('retries an undelivered expenditure review notice', async () => {
  const reviews: number[] = []
  const watchdog = new StallWatchdog({
    intervalMs: 3_600_000,
    stallAfterMs: 300,
    readState: async () => ({ cursor: 2, running: true, expenditure: { consumed: 90, limit: 100 } }),
    onSettle: () => {},
    onStall: () => true,
    onExpenditure: (_sessionId, _target, consumed) => { reviews.push(consumed); return false },
  })
  watchdog.watch(SESSION, target, 2, 1_000)
  await watchdog.tick(1_100)
  await watchdog.tick(1_200)
  expect(reviews).toEqual([90, 90])
  watchdog.dispose()
})
