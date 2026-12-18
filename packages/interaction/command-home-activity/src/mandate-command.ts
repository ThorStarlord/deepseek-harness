/** Human command support for owner-issued bounded standing mandates. */
import { z } from 'zod'
import type { Context } from '@deepseek-ai/cordis'
import type { CommandInvocation, CommandResult } from '@deepseek-ai/dsh-commands'
import { ActivityId } from '@deepseek-ai/dsh-home-activity'
import { SessionId } from '@deepseek-ai/dsh-session'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { StandingMandateError, type StandingMandateStore, type StandingMandateSummary } from './standing-mandate.ts'

const USAGE = 'Usage: /activity mandate issue <JSON> | /activity mandate list | /activity mandate status <mandate-id> | /activity mandate revoke <mandate-id>'

const issueSchema = z.object({
  activityId: z.uuid(),
  supervisorSessionId: z.string().trim().min(1).max(256),
  workspaceIds: z.array(z.uuid()).min(1).max(4),
  targetSessionIds: z.array(z.string().trim().min(1).max(256)).min(1).max(4),
  allowedChangeKinds: z.array(z.enum(['read-only', 'analysis'])).min(1).max(2),
  allocationTokens: z.number().int().positive().max(2_000_000),
  expiresAt: z.iso.datetime(),
  label: z.string().trim().min(1).max(120).optional(),
}).strict()

/**
 * Execute `/activity mandate ...` or leave another Activity verb to its owner.
 * @param ctx - command context used for owner authority and command responses.
 * @param invocation - raw command input and caller identity.
 * @param store - durable standing-mandate store.
 * @returns the command result, or undefined when another verb owns the input.
 */
export async function executeActivityMandateCommand(
  ctx: Context,
  invocation: CommandInvocation,
  store: StandingMandateStore,
): Promise<CommandResult | undefined> {
  const input = invocation.rawInput.trim()
  if (!/^mandate(?:\s|$)/u.test(input)) return undefined
  if (input === 'mandate list') return await listMandates(store)
  const status = /^mandate\s+status\s+(\S+)$/u.exec(input)
  if (status?.[1] !== undefined) return await showMandate(store, status[1])
  const revoke = /^mandate\s+revoke\s+(\S+)$/u.exec(input)
  if (revoke?.[1] !== undefined) return await revokeMandate(store, revoke[1])
  const issue = /^mandate\s+issue\s+([\s\S]+)$/u.exec(input)
  if (issue?.[1] === undefined) return { kind: 'error', text: USAGE }
  return await issueMandate(ctx, issue[1], store, invocation)
}

async function issueMandate(
  ctx: Context,
  raw: string,
  store: StandingMandateStore,
  invocation: CommandInvocation,
): Promise<CommandResult> {
  let parsedJson: unknown
  try {
    parsedJson = JSON.parse(raw)
  } catch {
    return { kind: 'error', text: `Mandate details must be valid JSON. ${USAGE}` }
  }
  const parsed = issueSchema.safeParse(parsedJson)
  if (!parsed.success) {
    return { kind: 'error', text: `Mandate details are invalid: ${parsed.error.issues.map(issue => issue.message).join('; ')}. ${USAGE}` }
  }
  const input = parsed.data
  if (String(invocation.agent.session.id) !== input.supervisorSessionId) {
    return { kind: 'error', text: 'A standing mandate must be issued from the supervising Session it names. Switch to that Session for the owner command; a different Session cannot grant another Session mandate authority.' }
  }
  if (input.targetSessionIds.includes(input.supervisorSessionId)) {
    return { kind: 'error', text: 'The supervising Session cannot also be a target Session.' }
  }
  const activityId = ActivityId(input.activityId)
  const activity = ctx.homeActivities.get(activityId)
  if (activity === undefined) return { kind: 'error', text: `No saved Activity has id ${input.activityId}.` }
  const associations = ctx.homeActivityAssociations.get(activityId)
  if (!associations.sessionIds.includes(SessionId(input.supervisorSessionId))) {
    return { kind: 'error', text: 'The supervising Session must be linked to this Activity before a standing mandate can be issued. Use /activity link <activity-id> session <session-id> first.' }
  }
  const workspaces = []
  for (const workspaceId of input.workspaceIds) {
    if (!associations.workspaceIds.includes(WorkspaceId(workspaceId))) {
      return { kind: 'error', text: `Workspace ${workspaceId} is not linked to this Activity. Use /activity link <activity-id> workspace <workspace-id> first.` }
    }
    const workspace = ctx.workspaceRegistry.get(WorkspaceId(workspaceId))
    if (workspace === undefined) return { kind: 'error', text: `No registered Workspace has id ${workspaceId}.` }
    workspaces.push(workspace)
  }
  for (const targetSessionId of input.targetSessionIds) {
    if (!associations.sessionIds.includes(SessionId(targetSessionId))) {
      return { kind: 'error', text: `Target Session ${targetSessionId} is not linked to this Activity. Link the candidate Session before issuing a standing mandate.` }
    }
    if (!workspaces.some(workspace => workspace.sessionIds.includes(SessionId(targetSessionId)))) {
      return { kind: 'error', text: `Target Session ${targetSessionId} is not in any of the selected Workspaces.` }
    }
  }
  try {
    const created = await store.create({
      activityId: input.activityId,
      label: input.label ?? `Standing mandate for ${activity.name}`,
      supervisorSessionId: input.supervisorSessionId,
      workspaceIds: input.workspaceIds,
      targetSessionIds: input.targetSessionIds,
      allowedChangeKinds: input.allowedChangeKinds,
      allocationTokens: input.allocationTokens,
      expiresAt: input.expiresAt,
    })
    return {
      kind: 'success',
      text: [
        `Standing mandate issued: ${created.id}`,
        `Activity: ${activity.name} (${activity.id})`,
        `Supervising Session: ${created.supervisorSessionId}`,
        `Selected Workspaces: ${created.workspaceIds.join(', ')}`,
        `Selected target Sessions: ${created.targetSessionIds.join(', ')}`,
        `Allowed responsibility kinds: ${created.allowedChangeKinds.join(', ')}`,
        `Cumulative provider-token allocation: ${created.allocationTokens.toLocaleString('en-US')}`,
        `Expires: ${created.expiresAt}`,
        'Principal: local owner (issued by human Activity command)',
        'This records delegated authority only. It did not dispatch work, create a responsibility, or approve any protected operation.',
      ].join('\n'),
    }
  } catch (error: unknown) {
    return mandateError(error)
  }
}

async function showMandate(store: StandingMandateStore, id: string): Promise<CommandResult> {
  const parsed = z.uuid().safeParse(id)
  if (!parsed.success) return { kind: 'error', text: 'Mandate id must be a UUID. ' + USAGE }
  try {
    const summary = await store.get(parsed.data)
    if (summary === undefined) return { kind: 'error', text: `No standing mandate has id ${parsed.data}.` }
    return { kind: 'success', text: renderMandate(summary) }
  } catch (error: unknown) {
    return mandateError(error)
  }
}

async function listMandates(store: StandingMandateStore): Promise<CommandResult> {
  try {
    const summaries = await store.list()
    if (summaries.length === 0) return { kind: 'success', text: 'No standing mandates have been issued.' }
    return { kind: 'success', text: ['Standing mandates:', ...summaries.map(summary => `- ${summary.mandate.id} — Activity ${summary.mandate.activityId} — ${summary.mandate.label} — ${summary.active ? 'active' : 'inactive'} — reserved ${summary.reservedTokens.toLocaleString('en-US')} / settled ${summary.settledTokens.toLocaleString('en-US')} / allocation ${summary.mandate.allocationTokens.toLocaleString('en-US')}`)].join('\n') }
  } catch (error: unknown) {
    return mandateError(error)
  }
}

async function revokeMandate(store: StandingMandateStore, id: string): Promise<CommandResult> {
  const parsed = z.uuid().safeParse(id)
  if (!parsed.success) return { kind: 'error', text: 'Mandate id must be a UUID. ' + USAGE }
  try {
    const revoked = await store.revoke(parsed.data)
    return {
      kind: 'success',
      text: [
        `Standing mandate revoked: ${revoked.id}`,
        `Revoked at: ${revoked.revokedAt ?? 'already revoked'}`,
        'Existing reservations remain attributed and can settle, but no new responsibility may reserve cumulative allocation under this mandate.',
      ].join('\n'),
    }
  } catch (error: unknown) {
    return mandateError(error)
  }
}

function renderMandate(summary: StandingMandateSummary): string {
  const { mandate } = summary
  const lines = [
    `Standing mandate: ${mandate.id}`,
    `Activity: ${mandate.activityId}`,
    `Label: ${mandate.label}`,
    `Supervising Session: ${mandate.supervisorSessionId}`,
    `Selected Workspaces: ${mandate.workspaceIds.join(', ')}`,
    `Selected target Sessions: ${mandate.targetSessionIds.join(', ')}`,
    `Allowed responsibility kinds: ${mandate.allowedChangeKinds.join(', ')}`,
    `Cumulative provider-token allocation: ${mandate.allocationTokens.toLocaleString('en-US')}`,
    `Reserved by open reservations: ${summary.reservedTokens.toLocaleString('en-US')}`,
    `Settled provider usage: ${summary.settledTokens.toLocaleString('en-US')}`,
    `Available for new reservations: ${summary.availableTokens.toLocaleString('en-US')}`,
    `Unknown settled usage: ${summary.unknownUsage ? 'yes' : 'no'}`,
    'Principal: local owner',
    `Issued: ${mandate.issuedAt}`,
    `Expires: ${mandate.expiresAt}`,
    `Revoked: ${mandate.revokedAt ?? 'no'}`,
    `State: ${summary.active ? 'active' : 'inactive'}`,
    'Protected operations such as merge, push, deploy, publication and permission or credential changes are outside this mandate.',
    'Reservations (newest first):',
    ...(summary.reservations.length === 0
      ? ['No reservations have been recorded.']
      : summary.reservations.map(row => `- ${row.id} — target ${row.targetSessionId} — reserved ${row.amountTokens.toLocaleString('en-US')} — consumed ${row.consumedTokens.toLocaleString('en-US')} — ${row.settledAt === undefined ? 'open' : `settled at ${row.settledAt}`}${row.unknownUsage ? ' — unknown usage' : ''}${row.responsibilityId === undefined ? '' : ` — responsibility ${row.responsibilityId}`}`)),
    'This is a recorded delegation fact, not verification or acceptance of any prior or future work.',
  ]
  return lines.join('\n')
}

function mandateError(error: unknown): CommandResult {
  if (error instanceof StandingMandateError) return { kind: 'error', text: error.message }
  return { kind: 'error', text: `The standing-mandate operation could not be confirmed: ${error instanceof Error ? error.message : 'unknown failure'}` }
}
