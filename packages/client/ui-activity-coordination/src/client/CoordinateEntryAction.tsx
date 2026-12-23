/** Discoverable entry into the existing Activity coordination panel. */

import { Button } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from './locales.ts'

/** The same root-Session eligibility and action used by the /coordinate command. */
export interface ActivityCoordinationEntryInjected {
  readonly available: boolean
  readonly openCoordination: () => void
}

/** Visible Session header action; opening it does not select a new target or start work. */
export function CoordinateEntryAction({
  available, openCoordination, t,
}: InjectFace<ActivityCoordinationEntryInjected> & PropsLocale<'activityCoordination'>) {
  if (!available) return null
  return <Button variant="outline" onClick={openCoordination}>{t('command.label')}</Button>
}
