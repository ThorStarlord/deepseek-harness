/**
 * Owner-initiated application of a prepared coordination configuration proposal.
 *
 * This is the only path that writes a coordination configuration, and it exists as a
 * slash command on purpose: the command transport is owner-only (`commands/execute`
 * is classified owner-only and every run is logged with `source: { kind: 'user' }`),
 * while the execution approval seam answers a different question and is disabled
 * outright by the `danger-full-access` preset. Nothing here calls `ctx.approval`.
 * @module @deepseek-ai/dsh-command-home-activity/configuration-command
 */

import type { Context } from '@deepseek-ai/cordis'
import type { CommandInvocation, CommandResult } from '@deepseek-ai/dsh-commands'
import { applyConfiguration } from './configuration-plan.ts'

/** Grammar owned by this command: `config apply <exact proposal JSON>`. */
const APPLY = /^config\s+apply\s+([\s\S]+)$/u

/** Usage fragment contributed to the `/activity` hint. */
export const CONFIGURATION_USAGE = 'config apply <proposal-json>'

/**
 * Execute the `/activity config` verbs.
 * @param ctx - Application context with Activity, Workspace, association, and Session services.
 * @param invocation - owner command invocation.
 * @returns A command result, or `undefined` when another `/activity` verb owns the input.
 */
export async function executeConfigurationCommand(
  ctx: Context,
  invocation: CommandInvocation,
): Promise<CommandResult | undefined> {
  const raw = invocation.rawInput.trim()
  if (!/^config(?:\s|$)/u.test(raw)) return undefined
  const matched = APPLY.exec(raw)
  if (matched?.[1] === undefined) {
    return { kind: 'error', text: `Usage: /activity ${CONFIGURATION_USAGE}. Prepare the proposal with configure_activity_coordination first; this command applies only an exact prepared proposal.` }
  }
  try {
    const applied = await applyConfiguration(ctx, invocation.agent, matched[1])
    return { kind: 'success', text: applied.text }
  } catch (error: unknown) {
    // The refusal text carries the exact reason and `command/done` records it durably.
    return { kind: 'error', text: error instanceof Error ? error.message : 'The configuration could not be applied.' }
  }
}
