/** Activity-scoped Session discovery and explicit context sharing in the Web client. */

import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { MessageId } from '@deepseek-ai/dsh-llm/types'
import type { ActivityResponsibilityStatusReportAvailable } from '@deepseek-ai/dsh-home-activity/responsibility-types'
import type { SessionBinding } from '@deepseek-ai/dsh-api-session-controller/client'
import type { CommandUiContract } from '@deepseek-ai/dsh-client-ui-commands/client'
import { IconDataOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
// Type-only imports assemble the Client Context and Conversation slot faces.
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-api-session-controller/client'
import type {} from '@deepseek-ai/dsh-api-workspace-controller/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import type {} from '@deepseek-ai/dsh-client-ui-chat/client'
import { CoordinateDialog } from './CoordinateDialog.tsx'
import { CoordinateEntryAction, type ActivityCoordinationEntryInjected } from './CoordinateEntryAction.tsx'
import type { ActivityCoordinationActionInjected, ActivityCoordinationInjected } from './slots.ts'
import { CoordinateResponsibilityAction } from './CoordinateResponsibilityAction.tsx'
import { ActivityCoordinationSurface } from './surface.ts'
import { preparedConfiguration, type ConfigurationReviewActions } from './configuration-review.ts'
import { en, es, fr, de, ja, pt, ru, zh } from './locales.ts'

export type { ActivityCoordinationActionInjected, ActivityCoordinationActionProps, ActivityCoordinationInjected, ActivityCoordinationProps } from './slots.ts'
export type {
  ActivityCoordinationCandidate, ActivityCoordinationRemote, ActivityCoordinationSourceMessage, ActivityCoordinationState,
  ActivityProposalImport, ActivityProposalImportRejection, ActivityProposalImportStatus,
  ActivityResponsibilityDraft,
  ActivityCoordinationSurfaceOptions,
} from './surface.ts'
export type { ActivityCoordinationKey } from './locales.ts'

/** Localized command and dialog dictionary namespace. */
const NS = 'activityCoordination'

/** Services required by the Web surface and message action. */
export const inject = [
  'commandUi', 'locale', 'remote', 'remote.homeActivityCoordination', 'remote.commands', 'sessions', 'slots', 'workspaces',
]

/** Register `/coordinate`, the Activity modal, and proposal actions on model messages.
 * @param ctx - Client root context with authenticated coordination remotes.
 * @returns nothing; registrations follow the Client context lifetime.
 */
export function apply(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en, ja, es, fr, de, ru, pt }), 'ui-activity-coordination: dictionaries')
  const translate = ctx.locale.bind(NS)
  const surfaces = new Map<SessionId, ActivityCoordinationSurface>()

  ctx.effect(() => ctx.remote.$on('home-activity/responsibility-status-report-available', (notice: ActivityResponsibilityStatusReportAvailable) => {
    surfaces.get(notice.coordinatingSessionId)?.notifyStatusReportAvailable(notice)
  }), 'ui-activity-coordination: responsibility report notifications')

  const surfaceFor = (sessionId: SessionId): ActivityCoordinationSurface => {
    let surface = surfaces.get(sessionId)
    if (surface === undefined) {
      surface = new ActivityCoordinationSurface({
        remote: ctx.remote.homeActivityCoordination,
        workspaces: ctx.workspaces.list,
        coordinatorSession: () => ctx.sessions.binding(sessionId)?.session,
        coordinatorEvidenceMessages: () => coordinatorEvidenceMessages(ctx.sessions.binding(sessionId)),
        coordinatorSessionId: sessionId,
        coordinatorWorkspaceId: () => {
          const cwd = ctx.sessions.list.getSnapshot().byId[sessionId]?.cwd
          return cwd === undefined
            ? undefined
            : ctx.workspaces.list.getSnapshot().items.find(workspace =>
              workspace.path === cwd && workspace.sessionIds.includes(sessionId),
            )?.workspaceId
        },
        sessionTitle: session => ctx.sessions.list.getSnapshot().byId[session]?.displayTitle,
        responsibilityHistoryPreamble: translate('responsibility.history.reentryContext'),
        sourceMessage: messageId => sourceMessageFrom(ctx.sessions.binding(sessionId), messageId),
      })
      surfaces.set(sessionId, surface)
    }
    return surface
  }

  ctx.effect(() => () => {
    for (const surface of surfaces.values()) surface.dispose()
    surfaces.clear()
  }, 'ui-activity-coordination: per-session surfaces')

  const configurationFor = (sessionId: SessionId): ConfigurationReviewActions => {
    const read = async () => {
      if (ctx.sessions.subagentAddress(sessionId) !== undefined) return undefined
      const binding = ctx.sessions.binding(sessionId)
      if (binding === undefined) return undefined
      let current = preparedConfiguration(binding.eventSource.getSnapshot().entries, sessionId)
      let loaded = binding.eventSource.getSnapshot().entries.length
      // The Client event window is bounded. A long coordinating conversation can evict the
      // native preparation result before the owner opens the panel, so page history until the
      // result is visible or older history is exhausted.
      while (current === undefined && binding.session.getSnapshot().hasMore) {
        await binding.session.loadOlder()
        const next = binding.eventSource.getSnapshot().entries.length
        if (next <= loaded) break
        loaded = next
        current = preparedConfiguration(binding.eventSource.getSnapshot().entries, sessionId)
      }
      return current
    }
    return {
      read,
      sessionTitle: id => ctx.sessions.list.getSnapshot().byId[id as SessionId]?.displayTitle,
      async apply(review) {
        const current = await read()
        if (current === undefined || current.eventSeq !== review.eventSeq || current.command !== review.command) {
          return { status: 'refused' }
        }
        try {
          // Same owner-only command executor and durable command lifecycle as the slash input.
          const response = await ctx.remote.commands.execute(sessionId, current.command, [])
          if (!response.ok || response.value === undefined) return { status: 'uncertain' }
          const result = response.value.result
          return {
            status: result.kind === 'success' ? 'applied' : 'refused',
            ...result.text === undefined ? {} : { message: result.text },
          }
        } catch {
          return { status: 'uncertain' }
        }
      },
    }
  }

  ctx.slots.inject('conversation.input.overlay', () => ctx.slots.register({
    name: 'conversation.input.overlay',
    id: 'activity-coordination',
    order: 1,
    locale: NS,
    inject: (sessionId): ActivityCoordinationInjected => {
      const surface = surfaceFor(sessionId)
      return {
        hooks: { coordination: surface.state },
        configuration: configurationFor(sessionId),
        dismiss: () => { surface.dismiss() },
        selectActivity: (activityId) => { surface.selectActivity(activityId) },
        toggleTarget: (key, selected) => { surface.toggleTarget(key, selected) },
        discover: () => surface.discover(),
        addToConversation: () => surface.addToConversation(),
        selectProposalTarget: (key) => { surface.selectProposalTarget(key) },
        editProposalDraft: (draft) => { surface.editProposalDraft(draft) },
        proposeResponsibility: () => surface.proposeResponsibility(),
        confirmAndDispatch: () => surface.confirmAndDispatch(),
        reconcileResponsibility: responsibilityId => surface.reconcileResponsibility(responsibilityId),
        reconcileAndAddCompletedReport: responsibilityId => surface.reconcileAndAddCompletedReport(responsibilityId),
        refreshResponsibilities: () => surface.refreshResponsibilities(),
        addResponsibilityToConversation: responsibilityId => surface.addResponsibilityToConversation(responsibilityId),
        addStatusReportToConversation: (responsibilityId, reportId) =>
          surface.addStatusReportToConversation(responsibilityId, reportId),
      }
    },
  }, CoordinateDialog))

  ctx.slots.inject('conversation.session.header.actions', () => ctx.slots.register({
    name: 'conversation.session.header.actions',
    id: 'activity-coordination-entry',
    order: 25,
    locale: NS,
    inject: (sessionId): ActivityCoordinationEntryInjected => ({
      available: ctx.sessions.subagentAddress(sessionId) === undefined,
      openCoordination: () => { void surfaceFor(sessionId).open() },
    }),
  }, CoordinateEntryAction))

  ctx.slots.inject('conversation.chat.assistant-actions', () => ctx.slots.register({
    name: 'conversation.chat.assistant-actions',
    id: 'activity-coordination-proposal',
    order: 8,
    locale: NS,
    inject: (sessionId): ActivityCoordinationActionInjected => ({
      available: ctx.sessions.subagentAddress(sessionId) === undefined,
      openProposal: (messageId) => { void surfaceFor(sessionId).openProposalFromMessage(messageId) },
      proposalStatus: messageId => surfaceFor(sessionId).proposalStatus(messageId),
    }),
  }, CoordinateResponsibilityAction))

  ctx.inject(['commandUi'], (scope: ClientContext) => {
    const command = scope.get('commandUi') as CommandUiContract
    scope.effect(() => command.register({
      name: 'coordinate',
      label: () => translate('command.label'),
      description: () => translate('command.description'),
      icon: IconDataOutlineRegular,
      available: session => ctx.sessions.subagentAddress(session.sessionId) === undefined,
      ui: {
        kind: 'action',
        run: (session) => { void surfaceFor(session.sessionId).open() },
      },
    }), 'ui-activity-coordination: /coordinate command')
  })
}

/** Read user-selected coordination messages from the coordinator's current Session window.
 * @param binding - current coordinator Session binding, when it still exists.
 * @returns text from durable user messages and accepted local submissions.
 */
function coordinatorEvidenceMessages(binding: SessionBinding | undefined): string[] {
  if (binding === undefined) return []
  const durable = binding.eventSource.getSnapshot().entries.flatMap((entry) => {
    if (entry.type !== 'event' || entry.event.type !== 'user/message') return []
    return entry.event.data.content.flatMap(block => block.type === 'text' ? [block.text] : [])
  })
  const pending = binding.session.getSnapshot().pendingSubmissions.map(submission => submission.text)
  return [...new Set([...durable, ...pending])]
    .filter(text => text.includes('user-selected-activity-responsibility-history'))
}

/** Resolve one model-authored message from the selected Session's loaded event window.
 * @param binding - current coordinator Session binding, when it still exists.
 * @param messageId - durable assistant-message identity supplied by the action row.
 * @returns source sequence and bounded text, or undefined when the message is not in the window.
 */
function sourceMessageFrom(binding: SessionBinding | undefined, messageId: MessageId) {
  const entry = binding?.eventSource.getSnapshot().entries.find((item) => {
    if (item.type !== 'event' || item.event.type !== 'assistant/message') return false
    return item.event.data.message.id === messageId && item.event.data.message.source.kind === 'model'
  })
  if (entry?.type !== 'event' || entry.event.type !== 'assistant/message') return undefined
  const text = entry.event.data.message.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('')
  if (text.trim().length === 0) return undefined
  const characters = Array.from(text)
  return {
    id: messageId,
    eventSeq: entry.event.seq,
    text: characters.slice(0, 32_000).join(''),
    truncated: characters.length > 32_000,
  }
}
