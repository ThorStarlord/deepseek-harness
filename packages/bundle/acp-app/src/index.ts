/**
 * The ACP profile's command-line and stdin-lifetime provider. A successful
 * parse publishes {@link ACP_APP_STARTUP_SERVICE}; the ACP bridge waits for
 * that service, so help starts no transport.
 * @module @deepseek-ai/dsh-acp-app
 */

import { Command } from 'commander'
import type { Context } from '@deepseek-ai/cordis'
import { exitOnStdinEnd, parseCmdline } from '@deepseek-ai/dsh-cmdline'
import { registerDefaultExpenditureGovernance } from '@deepseek-ai/dsh-command-home-activity'
import { z } from 'zod'

/** Stable Cordis plugin name. */
export const name = 'acp-app-startup'

/** Launcher service required before this app can parse its invocation; Session services support the optional expenditure guard. */
export const inject = ['cmdlineArgs', 'storageDomain', 'sessions']

/** Optional ACP-only composition default for provider expenditure. */
export const Config = z.object({
  defaultHardTokenEnvelope: z.number().int().min(1).max(2_000_000).optional(),
  requireHardTokenEnvelope: z.boolean().default(false),
}).default({ requireHardTokenEnvelope: false })

/** Service the ACP bridge row waits for before claiming stdio. */
export const ACP_APP_STARTUP_SERVICE = 'acpAppStartup'

/**
 * Build this app's zero-option command and help.
 * @returns a fresh program for one invocation.
 */
function acpCommand(): Command {
  return new Command()
    .name('dsh --profile acp')
    .description('Serve automation clients over Agent Client Protocol stdio.')
    .helpOption('-h, --help', 'show this help')
    .addHelpText('after', `
Example:
  dsh --profile acp     serve ACP until the client disconnects
`)
}

/**
 * Accept an ACP profile invocation, publish readiness, and bind EOF to the
 * launcher's bounded shutdown.
 * @param ctx - plugin context carrying command-line and exit launcher values.
 * @param config - ACP app settings.
 */
export function apply(ctx: Context, config: z.infer<typeof Config> = { requireHardTokenEnvelope: false }): void {
  if (config.defaultHardTokenEnvelope !== undefined || config.requireHardTokenEnvelope) {
    registerDefaultExpenditureGovernance(ctx, {
      ...(config.defaultHardTokenEnvelope === undefined ? {} : { defaultHardTokenEnvelope: config.defaultHardTokenEnvelope }),
      requireHardTokenEnvelope: config.requireHardTokenEnvelope,
      authoritativeDefault: true,
    })
  }
  const program = acpCommand()
  program.action(() => {
    exitOnStdinEnd(ctx, 'acp-app.stdin')
    ctx.provide(ACP_APP_STARTUP_SERVICE, { accepted: true })
  })
  parseCmdline(ctx, program)
}
