/** Owner-approved skill authoring and read-only usage curation tools. */
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-home-activity'
import type {} from '@deepseek-ai/dsh-home-activity/associations'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-skill'
import { defineTool, type ToolRunContext } from '@deepseek-ai/dsh-tools'
import type { ApprovalOutcome } from '@deepseek-ai/dsh-user-approval'
import type {} from '@deepseek-ai/dsh-working-directory'
import {
  SKILL_PROVIDER_NAME,
  skillAuthoringError,
  type ManagedSkillRecord,
  type SkillAction,
  type SkillProposalRecord,
  type SkillStore,
} from './store.ts'

const MANAGE_TOOL = 'skill_manage'
const CURATION_TOOL = 'skill_curation'
const ARGUMENT_PREVIEW_CHARS = 500
const RATIONALE_PREVIEW_CHARS = 400
const REASON_LIMIT = 2600

type SkillManageArgs = {
  action: SkillAction
  name: string
  rationale: string
  evidence?: string[]
  file_path?: string
  content?: string
  file_content?: string
  old_text?: string
  new_text?: string
  replace_all?: boolean
}

function clip(text: string, limit: number): string {
  const collapsed = text.replace(/\s+/gu, ' ').trim()
  return collapsed.length <= limit ? collapsed : `${collapsed.slice(0, limit - 3)}...`
}

function linkedActivityIds(ctx: Context, sessionId: SessionId): string[] {
  const activities = ctx.get('homeActivities')
  const associations = ctx.get('homeActivityAssociations')
  if (activities === undefined || associations === undefined) return []
  return activities.list()
    .filter(activity => associations.get(activity.id).sessionIds.includes(sessionId))
    .map(activity => String(activity.id))
}

async function assertNameAvailable(ctx: Context, agent: Agent, action: SkillAction, name: string, signal: AbortSignal): Promise<void> {
  const workingDirectory = ctx.get('workingDirectory')
  const cwd = workingDirectory === undefined ? undefined : await workingDirectory.ensure(agent, signal)
  const existing = (await ctx.skills.list({
    scope: agent,
    ...cwd === undefined ? {} : { cwd },
    signal,
  })).find(skill => skill.name === name)
  if (existing === undefined) return
  if (action === 'create') {
    throw skillAuthoringError(
      'SKILL_NAME_CONFLICT',
      `skill "${name}" already exists under provider "${existing.provider}"; choose a new name or manage the existing owner-controlled skill separately`,
    )
  }
  if (action !== 'remove' && existing.provider !== SKILL_PROVIDER_NAME) {
    throw skillAuthoringError(
      'SKILL_NAME_SHADOWED',
      `skill "${name}" resolves to provider "${existing.provider}", not the isolated agent-managed root`,
    )
  }
}

function approvalReason(proposal: SkillProposalRecord): string {
  const lines = [
    `Accept skill proposal ${proposal.proposalId}?`,
    `Action: ${proposal.action} skill "${proposal.name}"`,
  ]
  if (proposal.filePath !== undefined) lines.push(`Target file: ${proposal.filePath}`)
  if (proposal.action === 'patch' && proposal.oldText !== undefined) {
    lines.push(`Replace: ${clip(proposal.oldText, ARGUMENT_PREVIEW_CHARS)}`)
    lines.push(`With: ${clip(proposal.newText as string, ARGUMENT_PREVIEW_CHARS)}`)
  } else if (proposal.content !== undefined) {
    lines.push(`Content: ${clip(proposal.content, ARGUMENT_PREVIEW_CHARS)}`)
  }
  lines.push(`Rationale: ${clip(proposal.rationale, RATIONALE_PREVIEW_CHARS)}`)
  if (proposal.evidence.length > 0) lines.push(`Evidence: ${clip(proposal.evidence.join('; '), ARGUMENT_PREVIEW_CHARS)}`)
  lines.push(`Source Session: ${proposal.sourceSessionId}`)
  if (proposal.activityIds.length > 0) lines.push(`Source Activities: ${proposal.activityIds.join(', ')}`)
  lines.push('Allow once to apply this exact change to the isolated DSH-managed skill root. The skill catalog is invalidated after acceptance; no background model call is made.')
  return lines.join('\n').slice(0, REASON_LIMIT)
}

function proposalInput(args: SkillManageArgs, sourceSessionId: string, activityIds: readonly string[]) {
  return {
    action: args.action,
    name: args.name,
    rationale: args.rationale,
    ...args.evidence === undefined ? {} : { evidence: args.evidence },
    sourceSessionId,
    activityIds,
    ...args.file_path === undefined ? {} : { filePath: args.file_path },
    ...args.content === undefined ? {} : { content: args.content },
    ...args.file_content === undefined ? {} : { fileContent: args.file_content },
    ...args.old_text === undefined ? {} : { oldText: args.old_text },
    ...args.new_text === undefined ? {} : { newText: args.new_text },
    ...args.replace_all === undefined ? {} : { replaceAll: args.replace_all },
  }
}

function usageLine(skill: ManagedSkillRecord): string {
  const usage = skill.usageCount === 0
    ? 'never used'
    : `${skill.usageCount} load${skill.usageCount === 1 ? '' : 's'}${skill.lastUsedAt === undefined ? '' : `, last used ${skill.lastUsedAt}`}${skill.lastUsedSessionId === undefined ? '' : ` by ${skill.lastUsedSessionId}`}`
  return usage
}

function formatOrigin(skill: ManagedSkillRecord): string[] {
  const createdActivities = skill.createdByActivityIds.length === 0
    ? ''
    : `; Activities ${skill.createdByActivityIds.join(', ')}`
  const lastActivities = skill.lastActivityIds.length === 0
    ? ''
    : `; Activities ${skill.lastActivityIds.join(', ')}`
  const lines = [
    `  Usage: ${usageLine(skill)}`,
    `  Created: proposal ${skill.createdByProposalId} by Session ${skill.createdBySessionId}${createdActivities}`,
    `  Last change: proposal ${skill.lastProposalId} by Session ${skill.lastSessionId}${lastActivities}`,
    `  Accepted changes: ${skill.history.length}`,
  ]
  if (skill.archivePath !== undefined) lines.push(`  Archived at: ${skill.archivePath}`)
  return lines
}

function curationText(snapshot: {
  skills: Readonly<Record<string, ManagedSkillRecord>>
  proposals: Readonly<Record<string, SkillProposalRecord>>
}): string {
  const skills = Object.values(snapshot.skills).sort((left, right) => left.name.localeCompare(right.name))
  if (skills.length === 0) {
    return 'No agent-managed skills are recorded in the isolated root. Usage and origin appear here after an owner-approved skill proposal.'
  }
  const lines = [`Agent-managed skills in the isolated DSH root (${skills.length}):`]
  for (const skill of skills) {
    lines.push('', `- ${skill.name} [${skill.status}]`)
    lines.push(...formatOrigin(skill))
  }
  const pending = Object.values(snapshot.proposals).filter(proposal => proposal.status === 'pending')
  if (pending.length > 0) {
    lines.push('', `Pending proposals: ${pending.map(proposal => proposal.proposalId).join(', ')}`)
  }
  const unused = skills.filter(skill => skill.status === 'active' && skill.usageCount === 0).map(skill => skill.name)
  if (unused.length > 0) lines.push('', `Active skills with no recorded loads: ${unused.join(', ')}`)
  return lines.join('\n')
}

/**
 * Register the owner-approved mutation tool and the read-only usage curator on a plugin context.
 * @param ctx - plugin context that owns the isolated provider and store.
 * @param store - durable manager for proposals, skills, and usage.
 */
export function registerSkillAuthoringTools(ctx: Context, store: SkillStore): void {
  const tools = ctx.get('tools')
  if (tools === undefined) {
    throw skillAuthoringError('SKILL_TOOLS_UNAVAILABLE', 'tool-skill-authoring requires the tools service')
  }
  const manage = defineTool({
    name: MANAGE_TOOL,
    description: 'Propose an owner-approved change to an agent-managed skill. Actions: create a SKILL.md, patch or fully rewrite a managed file, write or remove a supporting file under references/, templates/, scripts/, or assets/, remove a managed skill into the archive, or deprecate it. '
      + 'Every mutation is staged as a durable proposal and applied only when the owner allows that exact proposal through the approval seam. The tool writes only under the isolated agent-managed DSH skill root; owner, project, and bundled skill roots are never modified. '
      + 'Use skill_curation to inspect recorded usage and source origin before proposing curation. No background model call is made.',
    parameters: {
      action: {
        type: 'string',
        enum: ['create', 'patch', 'write_file', 'remove_file', 'remove', 'deprecate'],
        required: true,
        description: 'Mutation to propose for an agent-managed skill.',
      },
      name: {
        type: 'string',
        required: true,
        description: 'Lowercase kebab-case skill name; create requires the SKILL.md frontmatter name to match.',
      },
      rationale: {
        type: 'string',
        required: true,
        description: 'Short reason the owner should accept this skill change.',
      },
      evidence: {
        type: 'array',
        items: { type: 'string' },
        description: 'Up to eight source references supporting the proposal.',
      },
      file_path: {
        type: 'string',
        description: 'Relative SKILL.md or supporting path under references/, templates/, scripts/, or assets/.',
      },
      content: {
        type: 'string',
        description: 'Full SKILL.md for create, or full SKILL.md replacement for a patch; mutually exclusive with old_text/new_text.',
      },
      file_content: {
        type: 'string',
        description: 'Full supporting-file content for write_file.',
      },
      old_text: {
        type: 'string',
        description: 'Exact text to replace in the target file; required for a targeted patch.',
      },
      new_text: {
        type: 'string',
        description: 'Replacement text for a targeted patch; may be empty.',
      },
      replace_all: {
        type: 'boolean',
        description: 'Replace every occurrence of old_text; otherwise old_text must occur exactly once.',
      },
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: value }],
    },
    presentCall: args => ({
      card: 'generic',
      title: `Propose skill ${args.action}`,
      kind: 'edit',
      rawInput: { action: args.action, name: args.name, file_path: args.file_path },
    }),
    execute: async (args, exec: ToolRunContext) => {
      const agent = exec.agent
      if (agent === undefined) {
        throw skillAuthoringError('SKILL_CALLER_UNAVAILABLE', 'skill authoring requires an agent-bound caller')
      }
      const approval = ctx.get('approval')
      if (approval === undefined) {
        throw skillAuthoringError('SKILL_APPROVAL_UNAVAILABLE', 'skill authoring requires the owner approval service')
      }
      await assertNameAvailable(ctx, agent, args.action, args.name, exec.signal)
      const proposal = await store.propose(proposalInput(args, String(agent.session.id), linkedActivityIds(ctx, agent.session.id)))
      let outcome: ApprovalOutcome
      try {
        outcome = await approval.request({
          agent,
          toolName: MANAGE_TOOL,
          callId: exec.callId,
          reason: approvalReason(proposal),
          signal: exec.signal,
        })
      } catch (error) {
        await store.recordDecision(proposal, 'refused', {
          reason: 'the owner approval request failed',
        })
        throw skillAuthoringError('SKILL_APPROVAL_FAILED', 'skill proposal could not request owner acceptance', error)
      }
      if (outcome !== 'allowed-once') {
        await store.recordDecision(proposal, outcome === 'rejected' ? 'rejected' : 'refused', {
          reason: `owner approval outcome: ${outcome}`,
        })
        return `Skill proposal ${proposal.proposalId} was not accepted (owner approval outcome: ${outcome}). No managed skill files were changed.`
      }
      const accepted = await store.accept(proposal)
      const target = accepted.filePath === undefined ? '' : ` target ${accepted.filePath}`
      const archive = accepted.archivePath === undefined ? '' : `; archived at ${accepted.archivePath}`
      return `Skill proposal ${proposal.proposalId} was accepted: ${accepted.action} "${accepted.name}"${target}. The skill is ${accepted.status}${archive}. The skill catalog was invalidated.`
    },
  })
  const curation = defineTool({
    name: CURATION_TOOL,
    description: 'Read the isolated agent-managed skill ledger. Returns lifecycle status, recorded model or slash-invocation load counts, last use, and Session/Activity origin for each managed skill. Use it before proposing create, patch, removal, or deprecation. Read-only; it never calls a model in the background.',
    parameters: {},
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: value }],
    },
    presentCall: () => ({ card: 'generic', title: 'Inspect managed skill usage', kind: 'read' }),
    execute: async () => curationText(await store.snapshot()),
  })
  ctx.effect(() => tools.register(manage), 'tool-skill-authoring.manageTool')
  ctx.effect(() => tools.register(curation), 'tool-skill-authoring.curationTool')
}
