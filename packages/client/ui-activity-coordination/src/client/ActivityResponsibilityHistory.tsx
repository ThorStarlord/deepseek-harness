/** Recovered advisory responsibility facts and explicit passive reconciliation. */

import { useCallback } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type {
  ActivityResponsibilityFact,
  ActivityResponsibilityHistory as ResponsibilityHistory,
  ActivityResponsibilityStatusReport,
} from '@deepseek-ai/dsh-home-activity/responsibility-types'
import type { ActivityCoordinationState } from './surface.ts'
import type { ActivityCoordinationProps } from './slots.ts'
import { ScrollableEvidence } from './ScrollableEvidence.tsx'
import css from './CoordinateDialog.module.css'

/** Render append-only responsibility history without resuming or retrying target work.
 * @param props - recovered facts and an explicit passive reconcile action.
 * @returns the Activity history view, or nothing when no responsibility has been saved.
 */
export function ActivityResponsibilityHistory({
  state, t, reconcile, reconcileAndAddCompletedReport, refresh, addToConversation, addReportToConversation,
}: Pick<ActivityCoordinationProps, 't'> & {
  readonly state: ActivityCoordinationState
  readonly reconcile: (responsibilityId: ResponsibilityHistory['id']) => Promise<void>
  readonly reconcileAndAddCompletedReport: (responsibilityId: ResponsibilityHistory['id']) => Promise<void>
  readonly refresh: () => Promise<void>
  readonly addToConversation: (responsibilityId: ResponsibilityHistory['id']) => Promise<void>
  readonly addReportToConversation: (
    responsibilityId: ResponsibilityHistory['id'],
    reportId: ActivityResponsibilityStatusReport['id'],
  ) => Promise<void>
}) {
  const retry = useCallback(() => { void refresh() }, [refresh])
  if (state.historyLoading) return <p className={css.status} role="status">{t('responsibility.history.loading')}</p>
  if (state.failure === 'history') {
    const unavailableShare = state.historyShares.some(item => item.status === 'unavailable')
      || state.statusReportShares.some(item => item.status === 'unavailable')
    return (
      <div>
        <p className={css.error} role="alert">{t('responsibility.error.history')}</p>
        {unavailableShare && <p className={css.status} role="status">{t('responsibility.history.share.not-added')}</p>}
        <Button variant="outline" onClick={retry}>{t('responsibility.history.retry')}</Button>
      </div>
    )
  }
  if (state.histories.length === 0) return null
  return (
    <section className={css.history} aria-label={t('responsibility.history.heading')}>
      <h3>{t('responsibility.history.heading')}</h3>
      <div className={css.historyList}>
        {state.histories.map((history) => {
          const reports = state.statusReports.filter(report => report.responsibilityId === history.id)
          return (
            <details key={history.id} className={css.historyItem}>
              <summary>
                <span className={css.historySummary}>
                  <span>{history.proposal.proposal.task}</span>
                  {reports.length > 0 && (
                    <span className={css.status}>{t('responsibility.progress.heading')} · {reports.length}</span>
                  )}
                </span>
                <span className={css.sessionId}>{history.id}</span>
              </summary>
              <div className={css.historyBody}>
                <p>{t('responsibility.history.target', {
                  workspace: history.proposal.proposal.target.workspaceId,
                  session: history.proposal.proposal.target.sessionId,
                })}</p>
                <p className={css.identity}>{t('responsibility.history.activity', { id: history.activityId })}</p>
                <ol className={css.facts}>
                  {history.facts.map(fact => <HistoryFact key={fact.id} fact={fact} t={t} />)}
                </ol>
                <TargetStatusReports
                  reports={reports}
                  state={state}
                  addToConversation={addReportToConversation}
                  t={t}
                />
                <ResponsibilityShareAction history={history} state={state} t={t} addToConversation={addToConversation} />
                {history.facts.some(fact => fact.kind === 'dispatch-attempted') && (
                  <>
                    <ReconcileAction history={history} state={state} t={t} reconcile={reconcile} />
                    <CompletedReportRelayAction
                      history={history}
                      state={state}
                      t={t}
                      reconcileAndAddCompletedReport={reconcileAndAddCompletedReport}
                    />
                  </>
                )}
                <ReconcileStatus history={history} state={state} t={t} />
              </div>
            </details>
          )
        })}
      </div>
    </section>
  )
}

function TargetStatusReports({
  reports, state, addToConversation, t,
}: {
  readonly reports: NonNullable<ActivityCoordinationState['statusReports']>
  readonly state: ActivityCoordinationState
  readonly addToConversation: (
    responsibilityId: ResponsibilityHistory['id'],
    reportId: ActivityResponsibilityStatusReport['id'],
  ) => Promise<void>
  readonly t: ActivityCoordinationProps['t']
}) {
  if (reports.length === 0) return null
  return (
    <section className={css.facts} aria-label={t('responsibility.progress.heading')}>
      <h4>{t('responsibility.progress.heading')}</h4>
      <p>{t('responsibility.progress.notice')}</p>
      <ol>
        {reports.map(report => (
          <li key={report.id} className={css.fact}>
            <strong>{t(`responsibility.progress.${report.status}`)}</strong>
            <time dateTime={report.recordedAt}>{new Date(report.recordedAt).toLocaleString()}</time>
            <p>{t('responsibility.progress.source', { session: report.targetSessionId, event: String(report.sourceEventSeq) })}</p>
            <ScrollableEvidence>{report.summary}</ScrollableEvidence>
            {state.availableReportIds.includes(report.id) && (
              <p className={css.status} role="status">{t('responsibility.progress.available')}</p>
            )}
            <StatusReportShareAction report={report} state={state} t={t} addToConversation={addToConversation} />
          </li>
        ))}
      </ol>
    </section>
  )
}

function StatusReportShareAction({
  report, state, t, addToConversation,
}: Pick<ActivityCoordinationProps, 't'> & {
  readonly report: ActivityResponsibilityStatusReport
  readonly state: ActivityCoordinationState
  readonly addToConversation: (
    responsibilityId: ResponsibilityHistory['id'],
    reportId: ActivityResponsibilityStatusReport['id'],
  ) => Promise<void>
}) {
  const add = useCallback(() => { void addToConversation(report.responsibilityId, report.id) }, [addToConversation, report])
  const share = state.statusReportShares.find(item => item.reportId === report.id)
  const disabled = share !== undefined || state.reconciling.includes(report.responsibilityId)
    || state.historyShares.some(item => item.status === 'sending')
    || state.statusReportShares.some(item => item.status === 'sending')
  return (
    <>
      <Button variant="outline" disabled={disabled} onClick={add}>
        {share?.status === 'sending' ? t('responsibility.history.share.loading') : t('responsibility.history.share.report')}
      </Button>
      {share !== undefined && share.status !== 'sending' && (
        <p className={share.status === 'uncertain' ? css.error : css.status} role={share.status === 'uncertain' ? 'alert' : 'status'}>
          {t(`responsibility.history.share.${share.status}`)}
        </p>
      )}
    </>
  )
}

function ResponsibilityShareAction({
  history, state, t, addToConversation,
}: Pick<ActivityCoordinationProps, 't'> & {
  readonly history: ResponsibilityHistory
  readonly state: ActivityCoordinationState
  readonly addToConversation: (responsibilityId: ResponsibilityHistory['id']) => Promise<void>
}) {
  const add = useCallback(() => { void addToConversation(history.id) }, [addToConversation, history.id])
  const share = state.historyShares.find(item => item.responsibilityId === history.id)
  const hasCompletedTargetReport = history.facts.some(fact => fact.kind === 'reported')
  const disabled = (share !== undefined && share.status !== 'no-completed-report') || state.reconciling.includes(history.id)
    || state.historyShares.some(item => item.status === 'sending')
    || state.statusReportShares.some(item => item.status === 'sending')
  const label = share?.status === 'sending'
    ? t('responsibility.history.share.loading')
    : t('responsibility.history.share.button')
  return (
    <>
      <Button variant="outline" disabled={disabled} onClick={add}>
        {label}
      </Button>
      {share !== undefined && share.status !== 'sending' && share.status !== 'no-completed-report' && !hasCompletedTargetReport && (
        <p className={share.status === 'uncertain' ? css.error : css.status} role={share.status === 'uncertain' ? 'alert' : 'status'}>
          {t(`responsibility.history.share.${share.status}`)}
        </p>
      )}
    </>
  )
}

function CompletedReportRelayAction({
  history, state, t, reconcileAndAddCompletedReport,
}: Pick<ActivityCoordinationProps, 't'> & {
  readonly history: ResponsibilityHistory
  readonly state: ActivityCoordinationState
  readonly reconcileAndAddCompletedReport: (responsibilityId: ResponsibilityHistory['id']) => Promise<void>
}) {
  const relay = useCallback(() => { void reconcileAndAddCompletedReport(history.id) }, [reconcileAndAddCompletedReport, history.id])
  if (!history.facts.some(fact => fact.kind === 'dispatch-attempted')) return null
  const share = state.historyShares.find(item => item.responsibilityId === history.id)
  const hasCompletedTargetReport = history.facts.some(fact => fact.kind === 'reported')
  const disabled = state.reconciling.includes(history.id)
    || (share !== undefined && share.status !== 'no-completed-report')
    || state.historyShares.some(item => item.status === 'sending')
    || state.statusReportShares.some(item => item.status === 'sending')
  const loading = state.reconciling.includes(history.id) || share?.status === 'sending'
  return (
    <>
      <Button
        variant="outline"
        disabled={disabled}
        onClick={relay}
      >
        {loading ? t('responsibility.reconcileAndShare.loading') : t('responsibility.reconcileAndShare.button')}
      </Button>
      {share !== undefined && share.status !== 'sending'
        && (share.status === 'no-completed-report' || hasCompletedTargetReport) && (
        <p className={share.status === 'uncertain' ? css.error : css.status} role={share.status === 'uncertain' ? 'alert' : 'status'}>
          {t(`responsibility.history.share.${share.status}`)}
        </p>
      )}
    </>
  )
}
function HistoryFact({ fact, t }: { readonly fact: ActivityResponsibilityFact; readonly t: ActivityCoordinationProps['t'] }) {
  return (
    <li className={css.fact}>
      <strong>{factLabel(fact, t)}</strong>
      <time dateTime={fact.recordedAt}>{new Date(fact.recordedAt).toLocaleString()}</time>
      {fact.kind === 'proposed' && <p>{t('responsibility.history.source', {
        session: fact.source.sessionId,
        event: fact.source.eventSeq === undefined ? t('responsibility.none') : String(fact.source.eventSeq),
      })}</p>}
      {fact.kind === 'confirmed' && <p>{t('responsibility.history.confirmed')}</p>}
      {fact.kind === 'dispatch-attempted' && <p>{t('responsibility.history.prompt', { id: fact.promptRequestId })}</p>}
      {fact.kind === 'dispatch-settled' && <p>{dispatchOutcome(fact.outcome, t)}</p>}
      {fact.kind === 'observed' && <p>{fact.observation.status === 'available'
        ? t('responsibility.history.observation', {
          active: String(fact.observation.active),
          running: String(fact.observation.running),
          cursor: String(fact.observation.cursor),
        })
        : t('responsibility.history.unavailable', { reason: fact.observation.reason })}</p>}
      {fact.kind === 'reported' && <>
        <p>{t('responsibility.history.reportSource', { target: fact.targetSessionId, events: fact.sourceEventSeqs.join(', ') })}</p>
        <ScrollableEvidence>{fact.summary}</ScrollableEvidence>
      </>}
      {fact.kind === 'verification-recorded' && <>
        <p>{t('responsibility.history.verification', { result: fact.evidence.result, source: fact.evidence.source })}</p>
        <ScrollableEvidence>{fact.evidence.summary}</ScrollableEvidence>
      </>}
      {fact.kind === 'acceptance-recorded' && <p>{acceptanceLabel(fact.disposition, t)}</p>}
    </li>
  )
}

function ReconcileStatus({
  history, state, t,
}: { readonly history: ResponsibilityHistory; readonly state: ActivityCoordinationState; readonly t: ActivityCoordinationProps['t'] }) {
  const result = state.reconcileResults.find(item => item.history.id === history.id)
  return result === undefined ? null : <p className={css.status} role="status">{reconcileLabel(result.reportState, t)}</p>
}

function factLabel(fact: ActivityResponsibilityFact, t: ActivityCoordinationProps['t']): string {
  switch (fact.kind) {
    case 'proposed': return t('responsibility.fact.proposed')
    case 'confirmed': return t('responsibility.fact.confirmed')
    case 'dispatch-attempted': return t('responsibility.fact.dispatch-attempted')
    case 'dispatch-settled': return t('responsibility.fact.dispatch-settled')
    case 'observed': return t('responsibility.fact.observed')
    case 'reported': return t('responsibility.fact.reported')
    case 'verification-recorded': return t('responsibility.fact.verification-recorded')
    case 'acceptance-recorded': return t('responsibility.fact.acceptance-recorded')
  }
}

function dispatchOutcome(outcome: 'accepted' | 'not-admitted' | 'uncertain', t: ActivityCoordinationProps['t']): string {
  switch (outcome) {
    case 'accepted': return t('responsibility.outcome.accepted')
    case 'not-admitted': return t('responsibility.outcome.not-admitted')
    case 'uncertain': return t('responsibility.outcome.uncertain')
  }
}

function acceptanceLabel(disposition: 'accepted' | 'declined' | 'requires-follow-up', t: ActivityCoordinationProps['t']): string {
  switch (disposition) {
    case 'accepted': return t('responsibility.acceptance.accepted')
    case 'declined': return t('responsibility.acceptance.declined')
    case 'requires-follow-up': return t('responsibility.acceptance.requires-follow-up')
  }
}

function reconcileLabel(
  state: 'no-dispatch' | 'awaiting-target-input' | 'awaiting-turn-end' | 'no-completed-response' | 'reported',
  t: ActivityCoordinationProps['t'],
): string {
  switch (state) {
    case 'no-dispatch': return t('responsibility.reconcile.no-dispatch')
    case 'awaiting-target-input': return t('responsibility.reconcile.awaiting-target-input')
    case 'awaiting-turn-end': return t('responsibility.reconcile.awaiting-turn-end')
    case 'no-completed-response': return t('responsibility.reconcile.no-completed-response')
    case 'reported': return t('responsibility.reconcile.reported')
  }
}

function ReconcileAction({
  history, state, t, reconcile,
}: Pick<ActivityCoordinationProps, 't'> & {
  readonly history: ResponsibilityHistory
  readonly state: ActivityCoordinationState
  readonly reconcile: (responsibilityId: ResponsibilityHistory['id']) => Promise<void>
}) {
  const run = useCallback(() => { void reconcile(history.id) }, [reconcile, history.id])
  const reconciling = state.reconciling.includes(history.id)
  return (
    <Button variant="outline" disabled={reconciling} onClick={run}>
      {reconciling ? t('responsibility.reconcile.loading') : t('responsibility.reconcile.button')}
    </Button>
  )
}
