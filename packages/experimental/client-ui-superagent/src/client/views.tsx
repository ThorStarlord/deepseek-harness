/** Right-Sidebar tab body embedding DSH's native `conversation.content` for the Superagent Session. */
import type { ConversationViewsProps, WorkspaceSelectedHandler } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { PropsLocale, PropsRenderFactories, PropsRenderSlots, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { NS } from './locales.ts'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface SlotMap {
    /** Embedded Superagent Conversation inside the right Sidebar tab. */
    'superagent.conversation': { kind: 'single'; scope: 'session' }
  }
}

function SuperagentChatView({ renderSlot }: ConversationViewsProps) {
  return <>{renderSlot('conversation.session', { view: 'chat' })}</>
}

const ignoreWorkspacePick: WorkspaceSelectedHandler = () => Promise.resolve()

/**
 * Bind the retained Superagent Session reference around the embedded Conversation slot.
 * @param props - tab info, resource hook, Session scope provider, child slot renderer, and translator.
 * @returns tab body element.
 */
export function SuperagentTab({ useResource, useTabInfo, SessionProvider, renderSlot, t }:
  PropsRuntime<'sidebar.right.pane.tab'> & PropsRenderSlots<'superagent.conversation'> & PropsLocale<typeof NS>) {
  const { tab } = useTabInfo()
  const resource = useResource<'superagent'>(tab.contentId)
  return <div data-superagent="" data-sidebar-chat="" style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
    {resource.value === undefined
      ? <p role={resource.status === 'failed' ? 'alert' : 'status'} style={{ padding: '16px', margin: 0 }}>
          {t(resource.status === 'failed' ? 'openFailed' : 'loading')}
        </p>
      : <SessionProvider session={resource.value}>{renderSlot('superagent.conversation', {})}</SessionProvider>}
  </div>
}

/**
 * Render the shared Conversation content and composer inside the right-Sidebar Superagent tab.
 * @param props - shared Factory renderer.
 * @returns embedded Conversation tree.
 */
export function SuperagentConversation({ renderFactorySlot }: PropsRuntime<'superagent.conversation'> & PropsRenderFactories) {
  return renderFactorySlot('conversation.content', {
    variant: 'embedded',
    phase: 'active',
    hero: false,
    onWorkspaceSelected: ignoreWorkspacePick,
  }, {
    slots: { views: SuperagentChatView },
  })
}
