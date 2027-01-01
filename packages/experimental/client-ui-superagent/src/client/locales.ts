/** Locale namespace and dictionaries for the docked Superagent chat UI. */
import type {} from '@deepseek-ai/dsh-client-ui-slots/client'

/** Registered locale namespace. */
export const NS = 'superagent' as const

/** English copy (sentence case). */
export const en = {
  title: 'Superagent',
  command: 'Open Superagent',
  'command.description': 'Open or focus the docked Superagent chat in the right sidebar',
  'guide.description': 'Coordinate, inspect, and message across active sessions in one persistent chat',
  loading: 'Opening Superagent chat…',
  openFailed: 'Could not open the Superagent session.',
} as const

/** Simplified Chinese copy. */
export const zh: Record<keyof typeof en, string> = {
  title: '超级助手',
  command: '打开超级助手',
  'command.description': '在右侧边栏中打开或聚焦超级助手对话',
  'guide.description': '在一个持久对话中查看、协调并向其他活动会话发送消息',
  loading: '正在打开超级助手对话…',
  openFailed: '无法打开超级助手会话。',
}

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** Docked Superagent tab, command, and guide copy. */
    superagent: keyof typeof en
  }
}
