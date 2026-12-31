/**
 * Browser half of the docked Superagent chat plugin: registers the `superagent` right-Sidebar
 * tab, its resource provider, embedded Conversation slot, and `/superagent` command.
 * @module @deepseek-ai/dsh-client-ui-superagent/client
 */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-session-controller/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-resources/client'
import type {} from '@deepseek-ai/dsh-client-ui-commands/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import { IconQueueOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type {} from '@deepseek-ai/dsh-client-ui-slots/client'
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
  'slots', 'locale', 'sessions', 'resources', 'sidebarRight', 'sidebarRightTabs', 'commandUi',
]

/**
 * Mount the docked Superagent right-Sidebar tab, its resource provider, and `/superagent` command.
 * @param ctx - Client Cordis context.
 */
export function apply(ctx: Context): void {
  const id = '@deepseek-ai/dsh-client-ui-superagent'
  ctx.effect(() => ctx.locale.register(NS, { en, zh }), 'superagent: dictionaries')
  const t = ctx.locale.bind(NS)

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
        ctx.sidebarRight.open(sessionId, {
          contentId: superagentAddress(sessionId),
          kind: 'superagent',
        }, placement)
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
        ctx.sidebarRight.open(session.sessionId, {
          contentId: superagentAddress(session.sessionId),
          kind: 'superagent',
        })
      },
    },
  }), 'superagent: /superagent command')
}
