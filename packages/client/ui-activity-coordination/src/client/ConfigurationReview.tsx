/** Explicit owner review of the native coordination preparation, without copy/paste. */
import { useRef, useState } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import type { ActivityCoordinationProps } from './slots.ts'
import type { ConfigurationApplyResult, ConfigurationReviewActions, PreparedConfigurationReview } from './configuration-review.ts'
import { ScrollableEvidence } from './ScrollableEvidence.tsx'
import css from './CoordinateDialog.module.css'

/** Present and apply one exact reviewed setup through the injected authenticated command path. */
export function ConfigurationReview({ actions, busy, t }: {
  readonly actions: ConfigurationReviewActions
  readonly busy: boolean
  readonly t: ActivityCoordinationProps['t']
}) {
  const [review, setReview] = useState<PreparedConfigurationReview>()
  const [searched, setSearched] = useState(false)
  const [applying, setApplying] = useState(false)
  const [result, setResult] = useState<ConfigurationApplyResult>()
  const inFlight = useRef(false)
  const inspect = () => {
    if (inFlight.current) return
    setSearched(true)
    setResult(undefined)
    setReview(actions.read())
  }
  const apply = async () => {
    if (review === undefined || inFlight.current || result !== undefined || busy) return
    inFlight.current = true
    setApplying(true)
    try {
      setResult(await actions.apply(review))
    } catch {
      setResult({ status: 'uncertain' })
    } finally {
      inFlight.current = false
      setApplying(false)
    }
  }
  return (
    <section className={css.objective} aria-label={t('configuration.heading')}>
      <h3>{t('configuration.heading')}</h3>
      <p>{t('configuration.description')}</p>
      <Button variant="outline" disabled={busy || applying} onClick={inspect}>{t('configuration.review')}</Button>
      {searched && review === undefined && <p role="status">{t('configuration.unavailable')}</p>}
      {review !== undefined && (
        <div className={css.form}>
          <strong>{review.activityName}</strong>
          <p>{review.objective}</p>
          <p>{t('configuration.source', { event: String(review.eventSeq) })}</p>
          <p>{t('configuration.confirmation')}</p>
          <ScrollableEvidence className={css.messageText}>{review.review}</ScrollableEvidence>
          <Button variant="primary" disabled={busy || applying || result !== undefined} onClick={() => { void apply() }}>
            {applying ? t('configuration.applying') : t('configuration.apply')}
          </Button>
          {result !== undefined && (
            <div role={result.status === 'applied' ? 'status' : 'alert'}>
              <p>{t(`configuration.${result.status}`)}</p>
              {result.message !== undefined && <ScrollableEvidence className={css.messageText}>{result.message}</ScrollableEvidence>}
            </div>
          )}
        </div>
      )}
    </section>
  )
}
