/**
 * Model-facing preparation of a coordination configuration proposal.
 *
 * This module deliberately contains no write path and no approval request. A model
 * may resolve the identities and prepare exactly one reviewable proposal; only the
 * authenticated owner can apply it, through `/activity config apply`. The execution
 * approval seam is the wrong authority for this action: under the shipped
 * `danger-full-access` preset the policy is `never`, which rejects every ask before
 * any human is prompted, so coupling configuration to it made configuration
 * impossible precisely where the owner had already granted full file access.
 * @module @deepseek-ai/dsh-command-home-activity/coordination-setup
 */

import type { Context } from '@deepseek-ai/cordis'
import { registerAgentScopedTool } from './agent-tool-visibility.ts'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { prepareConfiguration } from './configuration-plan.ts'

const TOOL_NAME = 'configure_activity_coordination'

const OUTPUT = {
  schema: { type: 'string' as const },
  render: (_args: unknown, value: string) => [{ type: 'text' as const, text: value }],
}

/** Register the coordination configuration preparer. Visible only to a live root Session that owns a Workspace.
 * @param ctx - Application context with Workspace, Activity, and Agent services.
 * @returns The tool-registration disposer.
 */
export function registerActivityCoordinationSetupTool(ctx: Context): () => void {
  return registerAgentScopedTool(ctx, defineTool({
    name: TOOL_NAME,
    description: 'Prepare, but never apply, one coordination configuration proposal for explicit project repositories: resolve or note each project Workspace, list the stored root Sessions in it, reuse or note one Activity by exact name, and name the calling Session as coordinator. It writes nothing and requests no approval. It returns the exact reviewed proposal and the single `/activity config apply` line the owner must run; only the owner can apply it, and apply revalidates every identity before writing. It never creates Sessions, never dispatches work, never reads Session content, and never grants resource access.',
    parameters: {
      activityName: { type: 'string', required: true, description: 'Human-readable Activity name, e.g. "Auteur × Sensemaking Skills". An existing Activity with exactly this name is reused.' },
      objective: { type: 'string', required: true, description: 'One-line objective the Activity records. It is descriptive and grants nothing.' },
      projects: {
        type: 'array',
        required: true,
        description: 'One to eight project repositories to coordinate, by absolute path. Each path is a Workspace root; a missing Workspace is registered only when the owner applies the proposal.',
        items: {
          type: 'object',
          properties: {
            path: { type: 'string', required: true, description: 'Absolute repository path.' },
            title: { type: 'string', description: 'Workspace title to use when the Workspace is registered; defaults to the directory name.' },
          },
          additionalProperties: false,
        },
      },
    },
    output: OUTPUT,
    execute(args, exec) {
      const agent = exec.agent
      if (agent === undefined) throw new Error('Coordination configuration requires the live root DSH Agent.')
      exec.signal.throwIfAborted()
      const prepared = prepareConfiguration(ctx, agent, {
        activityName: args.activityName,
        objective: args.objective,
        projectPaths: args.projects.map(project => project.path),
      })
      return Promise.resolve(prepared.text)
    },
  }), ({ agent }) => isSetupCandidate(ctx, agent))
}

/** Availability check: a live root Session that a registered Workspace accounts for. */
function isSetupCandidate(ctx: Context, agent: Agent): boolean {
  try {
    return ctx.agents.get(agent.id) === agent
      && agent.id === agent.session.id
      && agent.session.header.origin !== 'subagent'
      && ctx.workspaceRegistry.list().some(workspace => workspace.sessionIds.includes(agent.session.id))
  } catch (_error: unknown) {
    return false
  }
}
