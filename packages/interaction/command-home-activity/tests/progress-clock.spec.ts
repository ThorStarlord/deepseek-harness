import { expect, it } from 'vitest'
import { observeProgress, type ProgressClock } from '../src/progress-clock.ts'

it('detects stalls after initial progress rather than only before the first event', () => {
  const clock: ProgressClock = { cursor: 0, lastProgressAt: 0, notified: false }
  expect(observeProgress(clock, 1, true, 60, 300)).toBe(false)
  expect(observeProgress(clock, 2, true, 100, 300)).toBe(false)
  expect(observeProgress(clock, 2, true, 399, 300)).toBe(false)
  expect(observeProgress(clock, 2, true, 400, 300)).toBe(true)
  expect(observeProgress(clock, 2, true, 401, 300)).toBe(false)
  expect(observeProgress(clock, 3, true, 500, 300)).toBe(false)
  expect(observeProgress(clock, 3, true, 800, 300)).toBe(true)
})

it('does not identify an idle Session as stalled', () => {
  const clock: ProgressClock = { cursor: 2, lastProgressAt: 0, notified: false }
  expect(observeProgress(clock, 2, false, 1000, 300)).toBe(false)
  expect(observeProgress(clock, 2, true, 1001, 300)).toBe(false)
})
