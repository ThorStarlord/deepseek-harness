/**
 * Browser half of the docked Superagent chat plugin: registers the `superagent` right-Sidebar
 * tab, its resource provider, embedded Conversation slot, and `/superagent` command.
 * @module @deepseek-ai/dsh-client-ui-superagent/client
 */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-session-controller/client'
import type {} from '@deepseek-ai/dsh-api-workspace-controller/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-resources/client'
import type {} from '@deepseek-ai/dsh-client-ui-commands/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import { IconQueueOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type { SidebarRightPlacement } from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type {} from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { en, NS, zh } from './locales.ts'
import { SuperagentGuideArtwork, SuperagentGuideEntry, type SuperagentGuideInjected } from './guide.tsx'
import { parseSuperagentAddress, SUPERAGENT_ADDRESS, superagentAddress, superagentResourceProvider } from './resource.ts'
import { SuperagentConversation, SuperagentTab } from './views.tsx'

export { parseSuperagentAddress, SUPERAGENT_ADDRESS, superagentAddress, superagentResourceProvider } from './resource.ts'
export { SuperagentConversation, SuperagentTab } from './views.tsx'

/** Stable Client plugin name. */
export const name = 'client-ui-superagent'

/** Required Client services. */
export const inject = [
  'slots', 'locale', 'sessions', 'workspaces', 'resources', 'sidebarRight', 'sidebarRightTabs', 'commandUi',
]

const SUPERAGENT_STORAGE_KEY = 'dsh.superagent.sessionId'

function readStoredSuperagentId(ctx: Context): SessionId | undefined {
  let raw: string | null = null
  try {
    raw = globalThis.localStorage?.getItem(SUPERAGENT_STORAGE_KEY) ?? null
  } catch {
    return undefined
  }
  if (!raw) return undefined
  const id = raw as SessionId
  const archived = ctx.workspaces.list.getSnapshot().archivedSessionIds
  if (archived.includes(id)) return undefined
  const known = ctx.sessions.list.getSnapshot().byId[id]
  return known !== undefined ? id : undefined
}

function writeStoredSuperagentId(id: SessionId): void {
  try {
    globalThis.localStorage?.setItem(SUPERAGENT_STORAGE_KEY, id)
  } catch {
    // Ignore storage quota or privacy-mode errors; the session remains usable for this page lifetime.
  }
}

/**
 * Mount the docked Superagent right-Sidebar tab, its resource provider, and `/superagent` command.
 * @param ctx - Client Cordis context.
 */
export function apply(ctx: Context): void {
  const id = '@deepseek-ai/dsh-client-ui-superagent'
  ctx.effect(() => ctx.locale.register(NS, { en, zh }), 'superagent: dictionaries')
  const t = ctx.locale.bind(NS)

  let pendingEnsure: Promise<SessionId> | undefined
  let cachedId: SessionId | undefined

  const ensureSuperagentSession = (ownerSessionId: SessionId): Promise<SessionId> => {
    const existing = cachedId ?? readStoredSuperagentId(ctx)
    if (existing !== undefined && !ctx.workspaces.list.getSnapshot().archivedSessionIds.includes(existing)) {
      cachedId = existing
      return Promise.resolve(existing)
    }
    if (pendingEnsure !== undefined) return pendingEnsure
    const owner = ctx.sessions.list.getSnapshot().byId[ownerSessionId]
    const workspaceId = ctx.workspaces.list.getSnapshot().items
      .find(workspace => workspace.sessionIds.includes(ownerSessionId))?.workspaceId
    pendingEnsure = ctx.sessions.create(
      workspaceId !== undefined
        ? { workspaceId }
        : owner?.cwd === undefined ? {} : { cwd: owner.cwd },
    ).then((createdId) => {
      cachedId = createdId
      writeStoredSuperagentId(createdId)
      return createdId
    }).finally(() => {
      pendingEnsure = undefined
    })
    return pendingEnsure
  }

  const openSuperagent = (ownerSessionId: SessionId, placement?: SidebarRightPlacement): void => {
    void ensureSuperagentSession(ownerSessionId).then((superagentId) => {
      ctx.sidebarRight.openResourceIn(ownerSessionId, superagentAddress(superagentId), {
        kind: 'superagent',
        ...placement,
      })
    }).catch((error: unknown) => {
      ctx.logger.error('Failed to open Superagent session: %s', String(error))
    })
  }

  ctx.effect(() => ctx.resources.register(superagentResourceProvider(ctx.sessions)), 'superagent: resource provider')

  ctx.effect(() => ctx.sidebarRightTabs.register({
    id,
    kind: 'superagent',
    patterns: [`${SUPERAGENT_ADDRESS}**`],
    canOpen: address => parseSuperagentAddress(address) !== undefined,
    title: () => t('title'),
    guide: [{
      id: 'open',
      order: 35,
      title: () => t('title'),
      description: () => t('guide.description'),
      icon: SuperagentGuideArtwork,
    }],
  }), 'superagent: tab type')

  ctx.effect(() => ctx.slots.inject('sidebar.right.tab.guide.entry', () => ctx.slots.register({
    name: 'sidebar.right.tab.guide.entry',
    key: id,
    inject: (): SuperagentGuideInjected => ({
      openFromGuide: (sessionId, placement) => {
        openSuperagent(sessionId, placement)
      },
    }),
  }, SuperagentGuideEntry)), 'superagent: Start page entry')

  ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
    name: 'sidebar.right.pane.tab',
    key: id,
    locale: NS,
    children: { 'superagent.conversation': { kind: 'single', scope: 'session' } },
  }, SuperagentTab)), 'superagent: tab body')

  ctx.effect(() => ctx.slots.inject('superagent.conversation', () => ctx.slots.register({
    name: 'superagent.conversation',
  }, SuperagentConversation)), 'superagent: embedded Conversation')

  ctx.effect(() => ctx.commandUi.register({
    name: 'superagent',
    label: () => t('command'),
    description: () => t('command.description'),
    icon: IconQueueOutlineRegular,
    available: () => true,
    ui: {
      kind: 'action',
      run: (session) => {
        openSuperagent(session.sessionId)
      },
    },
  }), 'superagent: /superagent command')
}
