/**
 * Host half of the docked Superagent chat plugin: registers a coordinator system-prompt
 * section whenever cross-session control tools are available so the assistant knows how
 * to inspect, coordinate, and report across active Sessions.
 * @module @deepseek-ai/dsh-client-ui-superagent
 */

import type { Context } from '@deepseek-ai/cordis'
import { CommandDefinitionId } from '@deepseek-ai/dsh-commands'
import type {} from '@deepseek-ai/dsh-system-prompt'
import type {} from '@deepseek-ai/dsh-tools'

/** Stable Cordis plugin name. */
export const name = 'client-ui-superagent'

/** Required Host services. */
export const inject = ['systemPrompt', 'tools']

/** System-prompt section id contributed for Superagent coordination. */
export const SUPERAGENT_PROMPT_SECTION_ID = 'superagent:coordinator'

const SUPERAGENT_COORDINATOR_PROMPT = [
  '## Cross-session coordination',
  'You have live access to other active ordinary sessions in this harness:',
  '- Call `session_list_active` first when the user asks about other sessions, ongoing work, or wants to route a message without specifying a session ID.',
  '- Call `session_read_recent` to inspect recent progress, replies, or tool errors in another session and summarize them concisely for the user.',
  '- Call `session_send_message` to deliver instructions or follow-ups to another session. Ask for user confirmation before sending destructive, irreversible, or high-impact instructions.',
].join('\n')

/**
 * Register the Superagent coordinator prompt section on the Host when `session_list_active`
 * is present in the tool registry.
 * @param ctx - Host Cordis context with `systemPrompt` and `tools`.
 */
export function apply(ctx: Context): void {
  ctx.systemPrompt.section({
    name: SUPERAGENT_PROMPT_SECTION_ID,
    order: ctx.systemPrompt.getSectionOrder('PLAN_POLICY') + 3,
    text: () => {
      if (ctx.tools.get('session_list_active') === undefined) return ''
      return SUPERAGENT_COORDINATOR_PROMPT
    },
  })

  if (process.env.DSH_DEV_RESTART === '1') {
    const commands = ctx.get('commands')
    if (commands !== undefined) {
      ctx.effect(() => commands.register({
        definitionId: CommandDefinitionId('@deepseek-ai/dsh-client-ui-superagent:restart'),
        name: 'restart',
        description: 'Restart the local DSH Web host (dev-web-loop only)',
        recordInput: false,
        handler: async () => {
          setTimeout(() => { process.exit(42) }, 150)
          return { kind: 'success', text: 'Restarting DSH Web host… refresh the page in a moment.' }
        },
      }), 'superagent: dev /restart command')
    }
  }
}
