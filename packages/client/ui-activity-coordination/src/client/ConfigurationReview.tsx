/** Explicit owner review of the native coordination preparation, without copy/paste. */
import { useCallback, useRef, useState } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/client'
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
  const [inspecting, setInspecting] = useState(false)
  const [applying, setApplying] = useState(false)
  const [result, setResult] = useState<ConfigurationApplyResult>()
  const inFlight = useRef(false)
  const inspect = async () => {
    if (inFlight.current) return
    inFlight.current = true
    setSearched(true)
    setInspecting(true)
    try {
      const current = await actions.read()
      // Re-inspecting the identical preparation is not permission to retry a settled or uncertain command.
      if (current?.eventSeq === review?.eventSeq && current?.command === review?.command) return
      setResult(undefined)
      setReview(current)
    } finally {
      inFlight.current = false
      setInspecting(false)
    }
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
  const runInspect = useCallback(() => { void inspect() }, [inspect])
  const runApply = useCallback(() => { void apply() }, [apply])
  return (
    <section className={css.objective} aria-label={t('configuration.heading')}>
      <h3>{t('configuration.heading')}</h3>
      <p>{t('configuration.description')}</p>
      <Button variant="outline" disabled={busy || applying || inspecting} onClick={runInspect}>
        {inspecting ? t('configuration.reviewing') : t('configuration.review')}
      </Button>
      {searched && review === undefined && <p role="status">{t('configuration.unavailable')}</p>}
      {review !== undefined && (
        <div className={css.form}>
          <strong>{review.activityName}</strong>
          <p>{review.objective}</p>
          <p>{t('configuration.source', { event: String(review.eventSeq) })}</p>
          <p>{t('configuration.confirmation')}</p>
          <dl className={css.proposalDetails}>
            <dt>{t('activity.label')}</dt>
            <dd>{review.activityId ?? t('configuration.create')}</dd>
            <dt>{t('configuration.coordinator')}</dt>
            <dd>{review.coordinatorWorkspacePath}
              <span className={css.sessionId}>{' · '}{review.coordinatorWorkspaceId}{' · '}{review.coordinatorSessionId}</span>
            </dd>
          </dl>
          <section aria-label={t('configuration.projects')}>
            <h4>{t('configuration.projects')}</h4>
            <ol className={css.facts}>
              {review.projects.map(project => (
                <li key={project.path} className={css.fact}>
                  <strong>{project.title}</strong>
                  <p>{project.path}</p>
                  <p>{project.workspaceId ?? t('configuration.create')}</p>
                  <p>{t('configuration.sessions')}</p>
                  {project.sessionIds.length > 1 && (
                    <p className={css.trust}>{t('configuration.multipleSessions', { count: project.sessionIds.length })}</p>
                  )}
                  {project.sessionIds.length === 0 ? <p>{t('configuration.noSessions')}</p> : (
                    <ul>{project.sessionIds.map((id) => {
                      const title = actions.sessionTitle?.(id)
                      return (
                        <li key={id}>
                          {title !== undefined && <><span className={css.sessionTitle}>{title}</span>{' · '}</>}
                          <span className={css.sessionId}>{id}</span>
                        </li>
                      )
                    })}</ul>
                  )}
                </li>
              ))}
            </ol>
          </section>
          <details>
            <summary>{t('configuration.exact')}</summary>
            <ScrollableEvidence className={css.messageText}>{review.review}</ScrollableEvidence>
          </details>
          <div className={css.applyBar}>
            <Button variant="primary" disabled={busy || applying || result !== undefined} onClick={runApply}>
              {applying ? t('configuration.applying') : t('configuration.apply')}
            </Button>
            {result !== undefined && (
              <div role={result.status === 'applied' ? 'status' : 'alert'}>
                <p>{t(`configuration.${result.status}`)}</p>
                {result.message !== undefined && <ScrollableEvidence className={css.messageText}>{result.message}</ScrollableEvidence>}
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  )
}
