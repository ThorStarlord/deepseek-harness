/** Inactivity is measured from the last observed cursor advance, not dispatch. */
export interface ProgressClock {
  cursor: number
  lastProgressAt: number
  notified: boolean
}

/** Update the observation and emit at most one stall per inactivity interval.
 * @param clock - Mutable observation for this admitted target.
 * @param cursor - Latest native Session cursor.
 * @param running - Whether the Session is currently running.
 * @param now - Host observation time in milliseconds.
 * @param timeout - Inactivity interval in milliseconds.
 * @returns True when a new stall notification is warranted.
 */
export function observeProgress(clock: ProgressClock, cursor: number, running: boolean, now: number, timeout: number): boolean {
  if (cursor !== clock.cursor || !running) {
    clock.cursor = cursor
    clock.lastProgressAt = now
    clock.notified = false
    return false
  }
  if (clock.notified || now - clock.lastProgressAt < timeout) return false
  clock.notified = true
  return true
}
