/** Right-Sidebar Start (guide) entry card for opening the docked Superagent chat. */
import { useCallback, type ReactNode } from 'react'
import { IconQueueOutlineRegular, type IconProps } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { SidebarRightPlacement } from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type { InjectFace, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'

/** Superagent guide icon for the right-Sidebar Start page card. */
export function SuperagentGuideArtwork({ size = 26, className }: IconProps): ReactNode {
  return <IconQueueOutlineRegular size={size} className={className} />
}

/** Launcher callback injected into {@link SuperagentGuideEntry}. */
export interface SuperagentGuideInjected {
  readonly openFromGuide: (sessionId: SessionId, placement: SidebarRightPlacement) => void
}

/**
 * Right-Sidebar Start card that opens the docked Superagent chat tab in the guide's place.
 * @param props - Session identity, guide copy, enclosing tab info, and launcher callback.
 * @returns the Start page button.
 */
export function SuperagentGuideEntry({
  sessionId, kind, title, description, useTabInfo, openFromGuide,
}: PropsRuntime<'sidebar.right.tab.guide.entry'> & InjectFace<SuperagentGuideInjected>): ReactNode {
  const { tab } = useTabInfo()
  const onPick = useCallback((): void => {
    openFromGuide(sessionId, { replaceTab: tab.id })
  }, [openFromGuide, sessionId, tab.id])
  return (
    <button
      type="button"
      data-sidebar-right-guide-entry={kind}
      onClick={onPick}
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: '12px',
        width: '100%',
        padding: '12px 14px',
        borderRadius: '10px',
        border: '1px solid var(--dsh-border-subtle, rgba(255, 255, 255, 0.12))',
        background: 'var(--dsh-surface-subtle, rgba(255, 255, 255, 0.04))',
        color: 'inherit',
        textAlign: 'left',
        cursor: 'pointer',
      }}
    >
      <span aria-hidden="true" style={{ display: 'inline-flex', flexShrink: 0 }}>
        <SuperagentGuideArtwork size={description === undefined ? 20 : 24} />
      </span>
      <span style={{ display: 'flex', flexDirection: 'column', gap: '2px', minWidth: 0 }}>
        <span style={{ fontWeight: 500 }}>{title}</span>
        {description !== undefined && (
          <span style={{ fontSize: '12px', opacity: 0.7 }}>{description}</span>
        )}
      </span>
    </button>
  )
}
