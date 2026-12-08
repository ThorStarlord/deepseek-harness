import { expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { SessionId } from '@deepseek-ai/dsh-session'
import { applyConfiguration, digestConfiguration, parseConfigurationProposal, prepareConfiguration, resolveConfiguration } from '../src/configuration-plan.ts'
import { executeConfigurationCommand } from '../src/configuration-command.ts'

const caller = SessionId('session-coordinator')
const other = SessionId('session-other')
const auteur = 'H:\\Projects\\Auteur'
const sense = 'H:\\Projects\\Sense'

interface FakeWorkspace { id: string; title: string; path: string; sessionIds: string[] }
interface FakeActivity {
  id: string
  name: string
  objective: string
  boundaries: { inScope: string[]; outOfScope: string[] }
  createdAt: string
}
interface FakeLinks { workspaceIds: string[]; sessionIds: string[] }

function harness() {
  const workspaces = new Map<string, FakeWorkspace>()
  workspaces.set('ws-coordinator', { id: 'ws-coordinator', title: 'coordination', path: 'H:\\Coord', sessionIds: [String(caller)] })
  workspaces.set('ws-auteur', { id: 'ws-auteur', title: 'Auteur', path: auteur, sessionIds: ['session-auteur'] })
  workspaces.set('ws-sense', { id: 'ws-sense', title: 'Sensemaking Skills', path: sense, sessionIds: ['session-sense'] })
  const activities = new Map<string, FakeActivity>()
  const links = new Map<string, FakeLinks>()
  let next = 0
  const ctx = new Context()
  ctx.provide('workspaceRegistry', {
    list: () => [...workspaces.values()],
    get: (id: string) => workspaces.get(id),
    create: async (path: string, title?: string) => {
      const workspace = { id: `ws-created-${++next}`, title: title ?? 'created', path, sessionIds: [] as string[] }
      workspaces.set(workspace.id, workspace)
      return workspace
    },
  } as never)
  ctx.provide('homeActivities', {
    list: () => [...activities.values()],
    get: (id: string) => activities.get(id),
    create: async (request: { name: string; objective: string; boundaries: { inScope: string[]; outOfScope: string[] } }) => {
      const activity = { id: `activity-${++next}`, createdAt: '2026-12-04T00:00:00.000Z', ...request }
      activities.set(activity.id, activity)
      return activity
    },
  } as never)
  ctx.provide('homeActivityAssociations', {
    get: (id: string) => links.get(id) ?? { workspaceIds: [], sessionIds: [] },
    linkWorkspace: async (id: string, workspaceId: string) => {
      const row = links.get(id) ?? { workspaceIds: [], sessionIds: [] }
      const added = !row.workspaceIds.includes(workspaceId)
      if (added) row.workspaceIds.push(workspaceId)
      links.set(id, row)
      return added
    },
    linkSession: async (id: string, sessionId: string) => {
      const row = links.get(id) ?? { workspaceIds: [], sessionIds: [] }
      const added = !row.sessionIds.includes(sessionId)
      if (added) row.sessionIds.push(sessionId)
      links.set(id, row)
      return added
    },
  } as never)
  const agent = { id: caller, session: { id: caller, header: { origin: undefined } } }
  const otherAgent = { id: other, session: { id: other, header: { origin: undefined } } }
  ctx.provide('agents', {
    get: (id: string) => (id === String(caller) ? agent : id === String(other) ? otherAgent : undefined),
  } as never)
  return { ctx, agent, otherAgent, workspaces, activities, links }
}

function intent(projects: readonly string[] = [auteur, sense]) {
  return { activityName: 'Personal Superagent Test', objective: 'Coordinate both.', projectPaths: projects }
}

it('prepares a digest-bound proposal and writes nothing', () => {
  const test = harness()
  const prepared = prepareConfiguration(test.ctx, test.agent as never, intent())
  expect(prepared.proposal.planDigest).toMatch(/^sha256:[0-9a-f]{64}$/u)
  expect(prepared.text).toContain('/activity config apply ')
  expect(prepared.text).toContain('Nothing has been written')
  expect(test.activities.size).toBe(0)
  expect(test.links.size).toBe(0)
  expect(parseConfigurationProposal(JSON.stringify(prepared.proposal)).planDigest).toBe(prepared.proposal.planDigest)
})

it('applies the reviewed proposal through the single-writer services and stays idempotent', async () => {
  const test = harness()
  const raw = JSON.stringify(prepareConfiguration(test.ctx, test.agent as never, intent()).proposal)
  const first = await applyConfiguration(test.ctx, test.agent as never, raw)
  expect(first.text).toContain('Applied.')
  const activity = [...test.activities.values()][0]
  expect(activity?.name).toBe('Personal Superagent Test')
  expect(test.links.get(String(activity?.id))).toEqual({
    workspaceIds: ['ws-coordinator', 'ws-auteur', 'ws-sense'],
    sessionIds: [String(caller), 'session-auteur', 'session-sense'],
  })

  const second = await applyConfiguration(test.ctx, test.agent as never, raw)
  expect(second.text).toContain('No new resource was needed.')
  expect(test.activities.size).toBe(1)
  expect(test.workspaces.size).toBe(3)
  expect(test.links.get(String(activity?.id))?.workspaceIds).toHaveLength(3)
})

it('refuses a stale proposal instead of applying a configuration the owner did not review', async () => {
  const test = harness()
  const raw = JSON.stringify(prepareConfiguration(test.ctx, test.agent as never, intent()).proposal)
  test.workspaces.get('ws-auteur')?.sessionIds.push('session-appeared-later')
  await expect(applyConfiguration(test.ctx, test.agent as never, raw)).rejects.toThrow('Nothing was applied')
  await expect(applyConfiguration(test.ctx, test.agent as never, raw)).rejects.toThrow('stored Sessions changed')
  expect(test.activities.size).toBe(0)
  expect(test.links.size).toBe(0)
})

it('refuses an existing Activity with a different objective and a duplicate name before writing', async () => {
  const test = harness()
  const raw = JSON.stringify(prepareConfiguration(test.ctx, test.agent as never, intent()).proposal)
  await applyConfiguration(test.ctx, test.agent as never, raw)
  const saved = [...test.activities.values()][0]!
  expect(() => prepareConfiguration(test.ctx, test.agent as never, { ...intent(), objective: 'Different objective.' }))
    .toThrow('different objective')
  saved.objective = 'Changed objective.'
  await expect(applyConfiguration(test.ctx, test.agent as never, raw)).rejects.toThrow('different objective')
  saved.objective = intent().objective
  test.activities.set('duplicate', { ...saved, id: 'duplicate' })
  expect(() => prepareConfiguration(test.ctx, test.agent as never, intent())).toThrow('More than one saved Activity')
  expect(test.links.size).toBe(1)
})

it('rejects replaced existing Workspace and Activity identities rather than adopting them silently', async () => {
  const test = harness()
  const initial = JSON.stringify(prepareConfiguration(test.ctx, test.agent as never, intent()).proposal)
  await applyConfiguration(test.ctx, test.agent as never, initial)
  const raw = JSON.stringify(prepareConfiguration(test.ctx, test.agent as never, intent()).proposal)
  const original = test.workspaces.get('ws-auteur')!
  test.workspaces.delete(original.id)
  test.workspaces.set('replacement', { ...original, id: 'replacement' })
  await expect(applyConfiguration(test.ctx, test.agent as never, raw)).rejects.toThrow('Workspace identity changed')
  test.workspaces.delete('replacement')
  test.workspaces.set(original.id, original)
  const activity = [...test.activities.values()][0]!
  test.activities.delete(activity.id)
  test.activities.set('replacement', { ...activity, id: 'replacement' })
  await expect(applyConfiguration(test.ctx, test.agent as never, raw)).rejects.toThrow('Activity identity changed')
  expect(test.links.has('replacement')).toBe(false)
})

it('rejects duplicate Workspace path matches and reports newly added links accurately', async () => {
  const test = harness()
  const existing = test.workspaces.get('ws-auteur')!
  test.workspaces.set('duplicate', { ...existing, id: 'duplicate' })
  expect(() => prepareConfiguration(test.ctx, test.agent as never, intent())).toThrow('More than one registered Workspace')
  test.workspaces.delete('duplicate')
  const first = JSON.stringify(prepareConfiguration(test.ctx, test.agent as never, intent([auteur])).proposal)
  await applyConfiguration(test.ctx, test.agent as never, first)
  const extension = JSON.stringify(prepareConfiguration(test.ctx, test.agent as never, intent()).proposal)
  const result = await applyConfiguration(test.ctx, test.agent as never, extension)
  expect(result.text).toContain('New links recorded: Workspace ws-sense; Session session-sense.')
  expect(result.text).not.toContain('Every reviewed Workspace and Session was already linked')
})

it('refuses a proposal prepared by another coordinator Session', async () => {
  const test = harness()
  const raw = JSON.stringify(prepareConfiguration(test.ctx, test.agent as never, intent()).proposal)
  await expect(applyConfiguration(test.ctx, test.otherAgent as never, raw)).rejects.toThrow('different coordinator Session')
})

it('refuses malformed and oversized proposals without touching storage', async () => {
  const test = harness()
  const valid = JSON.stringify(prepareConfiguration(test.ctx, test.agent as never, intent()).proposal)
  await expect(applyConfiguration(test.ctx, test.agent as never, 'not json')).rejects.toThrow('exact JSON object')
  await expect(applyConfiguration(test.ctx, test.agent as never, `{"pad":"${'x'.repeat(17_000)}"}`)).rejects.toThrow('must not exceed')
  const bumped = JSON.stringify({ ...JSON.parse(valid), schemaVersion: 2 })
  await expect(applyConfiguration(test.ctx, test.agent as never, bumped)).rejects.toThrow('invalid')
  expect(test.activities.size).toBe(0)
})

it('derives the digest from resolved material facts only', () => {
  const test = harness()
  const resolved = resolveConfiguration(test.ctx, caller, intent())
  expect(digestConfiguration(resolved)).toMatch(/^sha256:[0-9a-f]{64}$/u)
  expect(digestConfiguration({ ...resolved, projects: [...resolved.projects].reverse() })).not.toBe(digestConfiguration(resolved))
})

it('applies through the owner command grammar and refuses without an owner proposal', async () => {
  const test = harness()
  const raw = JSON.stringify(prepareConfiguration(test.ctx, test.agent as never, intent()).proposal)
  const result = await executeConfigurationCommand(test.ctx, { agent: test.agent, rawInput: `config apply ${raw}` } as never)
  expect(result?.kind).toBe('success')
  expect(result?.kind === 'success' ? result.text : '').toContain('Applied.')

  const refused = await executeConfigurationCommand(test.ctx, { agent: test.agent, rawInput: 'config apply nope' } as never)
  expect(refused?.kind).toBe('error')
  const usage = await executeConfigurationCommand(test.ctx, { agent: test.agent, rawInput: 'config' } as never)
  expect(usage?.kind).toBe('error')
  expect(usage?.kind === 'error' ? usage.text : '').toContain('config apply')
})
