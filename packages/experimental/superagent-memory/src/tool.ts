/** Model-facing memory proposal tool and its owner-approval gate. @module @deepseek-ai/dsh-superagent-memory/tool */
import type { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ActivityId } from '@deepseek-ai/dsh-home-activity/activity-types'
import type {} from '@deepseek-ai/dsh-home-activity'
import type {} from '@deepseek-ai/dsh-home-activity/associations'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { defineTool, type ToolRunContext } from '@deepseek-ai/dsh-tools'
import type { ApprovalOutcome } from '@deepseek-ai/dsh-user-approval'
import {
  memoryError,
  type MemoryAction,
  type MemoryProposalInput,
  type MemoryProposalRecord,
  type MemoryScope,
  type MemoryStore,
  type MemoryTarget,
} from './store.ts'

const TOOL_NAME = 'memory_propose'
const ARGUMENT_PREVIEW_CHARS = 600
const RATIONALE_PREVIEW_CHARS = 400
const REASON_LIMIT = 2400

type MemoryProposalArgs = {
  target: MemoryTarget
  scope: MemoryScope
  action: MemoryAction
  content: string
  rationale: string
  activity_id?: string
  entry_id?: string
  old_text?: string
  evidence?: string[]
}

function clip(text: string, limit: number): string {
  const collapsed = text.replace(/\s+/gu, ' ').trim()
  return collapsed.length <= limit ? collapsed : `${collapsed.slice(0, limit - 3)}...`
}

function targetLabel(proposal: MemoryProposalRecord, activityName: string | undefined): string {
  if (proposal.scope === 'activity') {
    return `Activity MEMORY.md (${activityName ?? String(proposal.activityId)})`
  }
  return proposal.target === 'memory' ? 'global MEMORY.md' : 'global USER.md'
}

function approvalReason(proposal: MemoryProposalRecord, activityName: string | undefined): string {
  const lines = [
    `Accept memory proposal ${proposal.proposalId}?`,
    `Target: ${targetLabel(proposal, activityName)}`,
    `Action: ${proposal.action}${proposal.entryId === undefined ? '' : ` entry ${proposal.entryId}`}`,
  ]
  if (proposal.action === 'patch') {
    lines.push(`Replace: ${clip(String(proposal.oldText), ARGUMENT_PREVIEW_CHARS)}`)
    lines.push(`With: ${clip(proposal.content, ARGUMENT_PREVIEW_CHARS)}`)
  } else {
    lines.push(`Entry: ${clip(proposal.content, ARGUMENT_PREVIEW_CHARS)}`)
  }
  lines.push(`Rationale: ${clip(proposal.rationale, RATIONALE_PREVIEW_CHARS)}`)
  if (proposal.evidence.length > 0) lines.push(`Evidence: ${clip(proposal.evidence.join('; '), ARGUMENT_PREVIEW_CHARS)}`)
  lines.push(`Source Session: ${proposal.sourceSessionId}`)
  lines.push('Allow once to accept this exact proposal into accepted memory now. The current Session snapshot remains frozen.')
  return lines.join('\n').slice(0, REASON_LIMIT)
}

function activityReference(
  ctx: Context,
  activityId: string,
  callerSessionId: SessionId,
): { id: string; name: string } {
  const activities = ctx.get('homeActivities')
  const associations = ctx.get('homeActivityAssociations')
  if (activities === undefined || associations === undefined) {
    throw memoryError('MEMORY_ACTIVITY_UNAVAILABLE', 'Activity memory requires the Home Activity services')
  }
  const activity = activities.get(brandString<ActivityId>(activityId))
  if (activity === undefined) {
    throw memoryError('MEMORY_ACTIVITY_UNKNOWN', 'Activity memory requires a saved Activity id')
  }
  const links = associations.get(activity.id)
  if (!links.sessionIds.includes(callerSessionId)) {
    throw memoryError('MEMORY_ACTIVITY_NOT_LINKED', 'the caller Session is not linked to this Activity')
  }
  return { id: String(activity.id), name: activity.name }
}

function proposalInput(
  args: MemoryProposalArgs,
  scope: MemoryScope,
  activityId: string | undefined,
  sourceSessionId: string,
  sourceEventSeq: number | undefined,
): MemoryProposalInput {
  return {
    target: args.target,
    scope,
    ...activityId === undefined ? {} : { activityId },
    action: args.action,
    content: args.content,
    ...args.entry_id === undefined ? {} : { entryId: args.entry_id },
    ...args.old_text === undefined ? {} : { oldText: args.old_text },
    rationale: args.rationale,
    ...args.evidence === undefined ? {} : { evidence: args.evidence },
    sourceSessionId,
    ...sourceEventSeq === undefined ? {} : { sourceEventSeq },
  }
}

/**
 * Register the proposal tool on a plugin context that owns the memory store.
 * @param ctx - plugin context providing tools and optional Home/approval services.
 * @param store - bounded store used to stage and apply proposals.
 */
export function registerMemoryProposalTool(ctx: Context, store: MemoryStore): void {
  const tools = ctx.get('tools')
  if (tools === undefined) {
    throw memoryError('MEMORY_TOOLS_UNAVAILABLE', 'superagent-memory proposals require the tools service')
  }
  const register = defineTool({
    name: TOOL_NAME,
    description: 'Propose a change to developmental memory. Supports add, patch, and supersede for global MEMORY.md, '
      + 'global USER.md, or one Activity MEMORY.md. The tool stages a durable proposal and asks the owner for approval '
      + 'through the approval seam; accepted memory changes only when the owner allows that exact proposal. The current '
      + 'Session snapshot remains frozen. Use entry ids shown in memory labels; patch requires old_text, and supersede '
      + 'requires entry_id. Activity scope requires activity_id and a caller-linked saved Activity.',
    parameters: {
      target: {
        type: 'string',
        enum: ['memory', 'user'],
        required: true,
        description: 'Accepted file family: MEMORY.md or USER.md.',
      },
      scope: {
        type: 'string',
        enum: ['global', 'activity'],
        required: true,
        description: 'Global memory or one caller-linked Activity MEMORY.md.',
      },
      action: {
        type: 'string',
        enum: ['add', 'patch', 'supersede'],
        required: true,
        description: 'Add an entry, patch an existing entry, or supersede an entry with a new one.',
      },
      content: {
        type: 'string',
        required: true,
        description: 'New entry text for add or supersede, or the replacement span for patch.',
      },
      rationale: {
        type: 'string',
        required: true,
        description: 'Short reason the owner should accept this memory change.',
      },
      activity_id: {
        type: 'string',
        description: 'Saved Activity id; required for Activity scope and forbidden for global scope.',
      },
      entry_id: {
        type: 'string',
        description: 'Stable entry id from the memory prompt; required for patch and supersede.',
      },
      old_text: {
        type: 'string',
        description: 'Exact text to replace inside the target entry; required for patch.',
      },
      evidence: {
        type: 'array',
        items: { type: 'string' },
        description: 'Up to eight source references supporting the proposal.',
      },
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: value }],
    },
    presentCall: args => ({
      card: 'generic',
      title: 'Propose memory change',
      kind: 'edit',
      rawInput: { target: args.target, scope: args.scope, action: args.action },
    }),
    execute: async (args, exec: ToolRunContext) => {
      const agent = exec.agent
      if (agent === undefined) {
        throw memoryError('MEMORY_CALLER_UNAVAILABLE', 'memory proposals require an agent-bound caller')
      }
      const approval = ctx.get('approval')
      if (approval === undefined) {
        throw memoryError('MEMORY_APPROVAL_UNAVAILABLE', 'memory proposals require the owner approval service')
      }
      let activity: { id: string; name: string } | undefined
      let scope: MemoryScope
      if (args.scope === 'activity') {
        if (args.activity_id === undefined || args.activity_id.trim() === '') {
          throw memoryError('MEMORY_INVALID_ARGS', 'Activity memory proposals require activity_id')
        }
        if (args.target !== 'memory') {
          throw memoryError('MEMORY_INVALID_ARGS', 'USER.md is global; Activity scope requires MEMORY.md')
        }
        activity = activityReference(ctx, args.activity_id, agent.session.id)
        scope = 'activity'
      } else {
        if (args.activity_id !== undefined) {
          throw memoryError('MEMORY_INVALID_ARGS', 'global memory proposals must omit activity_id')
        }
        scope = 'global'
      }
      if (args.action === 'add' && (args.entry_id !== undefined || args.old_text !== undefined)) {
        throw memoryError('MEMORY_INVALID_ARGS', 'memory add proposals must omit entry_id and old_text')
      }
      if (args.action === 'patch' && (args.entry_id === undefined || args.old_text === undefined)) {
        throw memoryError('MEMORY_INVALID_ARGS', 'memory patch proposals require entry_id and old_text')
      }
      if (args.action === 'supersede' && (args.entry_id === undefined || args.old_text !== undefined)) {
        throw memoryError('MEMORY_INVALID_ARGS', 'memory supersede proposals require entry_id and no old_text')
      }
      const proposal = await store.propose(proposalInput(
        args,
        scope,
        activity?.id,
        String(agent.session.id),
        exec.sourceEventSeq,
      ))
      let outcome: ApprovalOutcome
      try {
        outcome = await approval.request({
          agent,
          toolName: TOOL_NAME,
          callId: exec.callId,
          reason: approvalReason(proposal, activity?.name),
          signal: exec.signal,
        })
      } catch (error) {
        await store.recordDecision(proposal, 'refused', {
          outcome: 'unavailable',
          reason: 'the owner approval request failed',
        })
        throw memoryError('MEMORY_APPROVAL_FAILED', 'memory proposal could not request owner acceptance', error)
      }
      if (outcome !== 'allowed-once') {
        await store.recordDecision(proposal, outcome === 'rejected' ? 'rejected' : 'refused', {
          outcome,
          reason: `owner approval outcome: ${outcome}`,
        })
        return `Memory proposal ${proposal.proposalId} was not accepted (owner approval outcome: ${outcome}). Accepted memory and the current Session snapshot are unchanged.`
      }
      const accepted = await store.accept(proposal)
      return `Memory proposal ${proposal.proposalId} was accepted into ${targetLabel(proposal, activity?.name)} as ${accepted.entryId}. The current Session snapshot remains frozen; future Sessions may include it.`
    },
  })
  ctx.effect(() => tools.register(register), 'superagent-memory.proposalTool')
}
