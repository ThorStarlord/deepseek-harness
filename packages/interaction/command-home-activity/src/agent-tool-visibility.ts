/** Per-Agent visibility for home-activity tools on rc.4's AgentToolRegistry. @module */
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { AgentToolRegistry } from '@deepseek-ai/dsh-tools/pipeline'

/** Decides whether one exact Agent sees the tool. Throwing hides it. */
export type AgentToolPredicate = (input: { readonly agent: Agent }) => boolean

/** The Agent registry when one is mounted; narrow hosts and fixtures may mount none. */
function agentsOf(ctx: Context): { get(id: Agent['id']): Agent | undefined; list(): Iterable<Agent> } | undefined {
  const agents = ctx.get('agents') as { get?: unknown; list?: unknown } | undefined
  if (typeof agents?.get !== 'function' || typeof agents.list !== 'function') return undefined
  return agents as { get(id: Agent['id']): Agent | undefined; list(): Iterable<Agent> }
}

const visibility = new WeakMap<ToolDefinition, (input: { readonly agent: Agent }) => boolean>()

/**
 * The exact evaluator `syncTools` applies to `tool`, for tests that inspect visibility
 * without driving Agent lifecycle events. Undefined for tools not registered here.
 */
export function agentToolVisibility(tool: ToolDefinition): ((input: { readonly agent: Agent }) => boolean) | undefined {
  return visibility.get(tool)
}

/**
 * Register a tool that each Agent sees only while `visible` holds.
 * The predicate is evaluated when an Agent is created or starts as a subagent, when
 * it claims input, and at every `agent/pre-step`. A change observed at `pre-step`
 * takes effect from the following step.
 * The tool's execute() must still check its own preconditions: this only hides it.
 * @returns A disposer that removes the tool and its listeners.
 */
export function registerAgentScopedTool(ctx: Context, tool: ToolDefinition, visible: AgentToolPredicate): () => void {
  const registry = new AgentToolRegistry()
  const disposeTool = registry.register(tool)
  const evaluate = (input: { readonly agent: Agent }): boolean => {
    try {
      return visible(input)
    } catch {
      return false
    }
  }
  visibility.set(tool, evaluate)
  const syncTools = (agent: Agent): void => {
    registry.set(agent, evaluate({ agent }) ? [tool.name] : [])
  }
  const disposers = [
    ctx.on('agent/created', ({ agent }) => { syncTools(agent) }),
    ctx.on('subagent/start', ({ id }) => {
      const child = agentsOf(ctx)?.get(id)
      if (child !== undefined) syncTools(child)
    }),
    // The loop claims input, then captures the step's tool list, both before `agent/pre-step`. A predicate
    // that reads claim state needs its own claim listener registered before this one.
    ctx.on('agent/inbox/claimed', ({ agent }) => { syncTools(agent) }),
    ctx.on('agent/pre-step', (payload, next) => {
      syncTools(payload.agent)
      return next()
    }),
  ]
  const disposeInclude = ctx.tools.include(registry)
  for (const agent of agentsOf(ctx)?.list() ?? []) syncTools(agent)
  let disposed = false
  return () => {
    if (disposed) return
    disposed = true
    for (const dispose of disposers) dispose()
    disposeInclude()
    disposeTool()
  }
}
