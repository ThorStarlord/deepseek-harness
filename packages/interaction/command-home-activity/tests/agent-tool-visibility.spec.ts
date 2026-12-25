import { afterEach, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { defineContentToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { MockAdapter, textResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { registerAgentScopedTool } from '../src/agent-tool-visibility.ts'

const contexts: Context[] = []
afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

async function harness() {
  const ctx = new Context()
  contexts.push(ctx)
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(AgentLoop, {})
  const adapter = new MockAdapter(Array.from({ length: 2 }, () => textResponse('ok')))
  ctx.llm.registerAdapter(['mock'], adapter)
  const create = () => ctx.agentLoop.create(brandString<SessionId>('scoped'), { provider: 'mock', model: 'model' })
  const offered = () => adapter.requests.map(request => request.tools?.map(tool => tool.name) ?? [])
  return { ctx, create, offered }
}

const scoped = defineContentToolFixture({
  name: 'scoped_tool', description: 'x', parameters: {}, execute: async () => [{ type: 'text', text: '' }],
})
const prompt = () => createUserMessage({ content: [{ type: 'text', text: 'go' }], source: { kind: 'user' } })

it('offers a tool on the first request once the Agent qualified after creation', async () => {
  const { ctx, create, offered } = await harness()
  let attached = false
  registerAgentScopedTool(ctx, scoped, () => attached)
  const agent = await create()
  attached = true
  agent.followup(prompt())
  await agent.whenIdle()
  expect(offered()).toEqual([['scoped_tool']])
})

it('offers a tool on the request whose input an earlier claim listener qualified', async () => {
  const { ctx, create, offered } = await harness()
  let claimed = false
  ctx.on('agent/inbox/claimed', () => { claimed = true })
  registerAgentScopedTool(ctx, scoped, () => claimed)
  const agent = await create()
  agent.followup(prompt())
  await agent.whenIdle()
  expect(offered()).toEqual([['scoped_tool']])
})
