/** Keyboard-accessible blockquote for evidence that may overflow its view. */

import type { KeyboardEvent, ReactNode } from 'react'

/** Render evidence that can be read and scrolled without a pointer.
 * @param props - evidence text and optional presentation class.
 * @returns A focusable evidence blockquote.
 */
export function ScrollableEvidence({
  children,
  className,
}: {
  readonly children: ReactNode
  readonly className?: string | undefined
}) {
  return <blockquote className={className} tabIndex={0} onKeyDown={scrollEvidenceWithKeyboard}>{children}</blockquote>
}

function scrollEvidenceWithKeyboard(event: KeyboardEvent<HTMLElement>): void {
  const element = event.currentTarget
  const currentTop = element.scrollTop
  const maximumTop = element.scrollHeight - element.clientHeight
  if (maximumTop <= 0) return

  const page = Math.max(element.clientHeight * 0.8, 40)
  let nextTop: number
  switch (event.key) {
    case 'ArrowDown': nextTop = currentTop + 40; break
    case 'ArrowUp': nextTop = currentTop - 40; break
    case 'PageDown': nextTop = currentTop + page; break
    case 'PageUp': nextTop = currentTop - page; break
    case ' ': nextTop = currentTop + (event.shiftKey ? -page : page); break
    case 'Home': nextTop = 0; break
    case 'End': nextTop = maximumTop; break
    default: return
  }

  const clampedTop = Math.min(maximumTop, Math.max(0, nextTop))
  if (clampedTop === currentTop) return
  event.preventDefault()
  element.scrollTo({ top: clampedTop, behavior: 'auto' })
}
