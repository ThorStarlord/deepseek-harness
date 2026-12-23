/** Open a bounded responsibility proposal from one durable assistant message. */

import { IconPlusOutlineRegular, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { ActivityCoordinationActionProps } from './slots.ts'
import css from './CoordinateResponsibilityAction.module.css'

/** Render an explicit responsibility-proposal action for one root coordinator message.
 *
 * A message that already carries an importable structured proposal renders a labelled
 * review control, so the human does not need to discover an icon or know the block format.
 * A message whose block could not be read stays visible as a defect rather than an empty form.
 * @param props - message identity, import status and the injected proposal action.
 * @returns one accessible action control, or nothing for a non-root Session.
 */
export function CoordinateResponsibilityAction({
  messageId, available, openProposal, proposalStatus, t,
}: ActivityCoordinationActionProps) {
  if (!available) return null
  const status = proposalStatus(messageId)
  if (status !== 'none') {
    const label = status === 'imported' ? t('responsibility.action.prefilled') : t('responsibility.action.rejected')
    return (
      <button
        type="button"
        className={status === 'imported' ? css.card : `${css.card} ${css.cardRejected}`}
        onClick={() => { openProposal(messageId) }}
      >
        <IconPlusOutlineRegular />
        <span>{label}</span>
      </button>
    )
  }
  const label = t('responsibility.action')
  return (
    <Tooltip label={label} side="bottom">
      <button type="button" className={css.action} aria-label={label} onClick={() => { openProposal(messageId) }}>
        <IconPlusOutlineRegular />
      </button>
    </Tooltip>
  )
}
