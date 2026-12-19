/**
 * Human commands for saved Home Activities and explicit DSH-native delegation.
 * @module @deepseek-ai/dsh-command-home-activity
 */

import type { Context } from '@deepseek-ai/cordis'
import { z } from 'zod'
import { StorageError } from '@deepseek-ai/dsh-storage'
import type { CommandDefinitionId } from '@deepseek-ai/dsh-commands'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { CommandInvocation, CommandResult } from '@deepseek-ai/dsh-commands'
import { ActivityError, ActivityId, createActivityRequestSchema } from '@deepseek-ai/dsh-home-activity'
import {
  cancelActivityStrategicAssessment,
  executeActivityStrategicAssessment,
  registerActivityStrategicBriefTool,
  renderActivityStrategicEpisodes,
} from './strategic-command.ts'
import { executeActivityDelegation, renderActivityDelegation } from './delegation-command.ts'
import { executeActivityContinuation } from './continuation-command.ts'
import { executeActivityMandateCommand } from './mandate-command.ts'
import { StandingMandateStore } from './standing-mandate.ts'
import {
  createActivityStrategicDeliberationController,
  renderActivityStrategicDeliberation,
} from './strategic-reentry-command.ts'
import { renderActivityNextActions } from './next-actions.ts'
import { executeAssociationCommand, renderActivityAssociations } from './association-command.ts'
import { CONFIGURATION_USAGE, executeConfigurationCommand } from './configuration-command.ts'
import { executeActivityHandoffCommand, renderActivityHandoffs } from './handoff-command.ts'
import { executeActivityAnnotationCommand, renderActivityAnnotations } from './annotation-command.ts'
import { executeActivityReviewCommand, renderActivityReview } from './review-command.ts'
import { registerActivityResponsibilityStatusTool } from './responsibility-status.ts'
import { registerActivityCoordinationSetupTool } from './coordination-setup.ts'
import { registerActivityCoordinationTargetsTool } from './coordination-targets.ts'
import { registerActivityCoordinationWorkspacesTool } from './coordination-workspaces.ts'
import { registerActivityCoordinationResponsibilitiesTool } from './coordination-responsibilities.ts'
import {
  DELEGATION_TOOL_NAMES,
  governedExpenditureStream,
  persistEnvelope,
  registerActivityObjectiveTools,
  type EnvelopeEntry,
} from './objective-dispatch.ts'
import { ExpenditureEnvelope } from './expenditure-envelope.ts'
import { ExpenditureEnvelopeStore } from './expenditure-store.ts'
import type {} from '@deepseek-ai/dsh-system-prompt'

/** Stable model guidance for an objective spanning more than one registered project Workspace. */
const OBJECTIVE_COORDINATION_GUIDANCE = [
  'Multi-repository objectives:',
  'When the owner asks for investigation or development across more than one registered project Workspace, coordinate the work instead of investigating each repository directly in this conversation.',
  'Call list_coordination_workspaces to identify the exact registered Workspace roots, then call pursue_activity_objective with one bounded responsibility per project. It presents the Activity, the existing or newly created root Sessions, the links, and the exact responsibilities as one owner approval; on allow it creates the missing root Sessions and Activity, dispatches one prompt per target, and records durable responsibility facts.',
  'Choose changeKind deliberately: read-only for investigations, analysis for artifact-only work, and implementation only when the owner explicitly requests repository changes. Implementation requires each target\'s repository-relative allowedPaths and should list verification; it authorizes edits only inside that scope and still forbids commit, push, merge, deploy, publish, and permission changes.',
  'Set a separately authorized hardTokenEnvelope when a responsibility could spend a meaningful amount: it reserves estimated input pressure before each provider call, refuses calls that cannot fit, and blocks later calls after an overshoot or missing usage. It is estimated containment, not an exact ceiling; tokenBudget remains only an early notice. State that limit in the responsibility review.',
  'When the owner has issued a bounded standing mandate for this exact Activity and supervising Session, include its mandateId in pursue_activity_objective. The mandate must already select every target Workspace and Session, authorize the changeKind, and provide an explicit hardTokenEnvelope for each target. The route reserves each target envelope from the mandate cumulative allocation before admission; it does not infer a mandate from general permission or reuse a mandate for another Activity.',
  'Treat a hard envelope as a mix of consumed, reserved, estimated request cost and remaining productive capacity, not just a percentage. If a responsibility cannot economically continue in its current Session despite unspent authorization, consider context reduction, a fresh Session with a bounded knowledge handoff (freshSession with handoff), narrowing, reuse of established evidence, a more suitable specialist, an explicitly justified extension, or concluding with useful partial results. Preparations consume resources; preserve authority and resource enforcement across every alternative.',
  'Plan a reserve for collection and closure when choosing your own envelope and target envelopes; do not assign all available authorization to target work. The route withholds the configured coordinator reserve from target delegation, so a target allocation beyond the remaining-minus-reserve capacity is refused. A denied admission records a durable blocked status, which is the termination explanation and does not require another paid model call merely to restate it.',
  'After dispatch, call collect_activity_objective_results with exactly the Session ids in its receipt. Collection is non-blocking by default: if a target is still running, report which targets are running and wait for the progress notice rather than polling or silently blocking; use waitMs only for an explicit bounded wait. Collect the attributed target reports before integrating or committing target work, then consolidate them and state uncertainty. For implementation, inspect the exact target working trees, read the actual changed paths from git, and run or confirm the listed verification before declaring the objective accomplished. Record that independent evidence with record_activity_verification, including the exact responsibilityId returned by collection and any detected-scope conflict; host-side verification records unavailable evidence, no-op implementation, and scope violations without treating them as success. Do not create child agents for the individual repositories and do not perform their investigations in this conversation.',
  'Compare the detected result with the governing objective, not only with the individual responsibilities. If the objective is not accomplished and a bounded follow-up is genuinely warranted inside the same Activity and objective, call pursue_activity_objective again with the same Activity name, the exact remaining responsibilities, and implementation authority. The owner receives one new authorization for that follow-up. Do not ask the owner to formulate the next assignment, create an unrelated Activity, or continue work that the evidence does not warrant. If no follow-up is warranted, stop and state the completion disposition and remaining limits.',
  'A path inside allowedPaths is not by itself permission to change content excluded by outOfScope. Compare the detected diff with both lists. If the change is a skill contract, runtime behavior, output schema, unrelated file, or another excluded category, treat it as detected-scope overreach: do not declare the objective accomplished; present the conflict and either dispatch a bounded reconciliation within the same Activity or return an owner decision when accepting or reverting requires owner authority.',
].join('\n')

export const name = 'command-home-activity'

/** Optional service for authorizing a DSH Session with a session-carried expenditure envelope. */
export const SESSION_EXPENDITURE_SERVICE = 'defaultSessionExpenditure'

/** Optional composition defaults for governed provider admission. */
export interface Config {
  /** Composition-wide estimated-hard envelope for a Session with no explicit envelope. */
  defaultHardTokenEnvelope?: number
  /** Share of a governing coordinator's envelope limit reserved for its own collection and closure. */
  coordinatorReserveRatio: number
}
export const Config = z.object({
  defaultHardTokenEnvelope: z.number().int().min(1).max(2_000_000).optional(),
  coordinatorReserveRatio: z.number().min(0).max(0.9).default(0.2),
}).default({ coordinatorReserveRatio: 0.2 })

/** `/activity` command settings. */
export type HomeActivityCommandConfig = z.infer<typeof Config>
export const inject = [
  'commands',
  'tools',
  'agents',
  'homeActivities',
  'homeActivityStrategicEpisodes',
  'homeActivityStrategicDeliberations',
  'homeActivityDelegations',
  'subagents',
  'homeActivityAssociations',
  'homeActivityArtifacts',
  'homeActivityHandoffs',
  'homeActivityReviews',
  'homeActivityAnnotations',
  'homeActivityResponsibilities',
  'workspaceRegistry',
  'sessionPersistence',
  'sessionController',
  'storageDomain',
  'sessions',
  'approval',
]

/**
 * Install only the composition-default expenditure guard over the provider admission seam.
 * Hosts such as ACP that do not mount the full Activity stack can use this without registering tools or commands.
 * @param ctx - Application context providing storage-domain, Session and token-meter services.
 * @param config - Default and fail-closed admission policy for Sessions without explicit authorization.
 */
export function registerDefaultExpenditureGovernance(
  ctx: Context,
  config: { defaultHardTokenEnvelope?: number; requireHardTokenEnvelope?: boolean; authoritativeDefault?: boolean } = {},
): void {
  const expenditureStore = new ExpenditureEnvelopeStore(ctx)
  ctx.effect(() => () => { void expenditureStore.close() }, 'command-home-activity.defaultExpenditureStoreClose')
  const expenditureEnvelopes = new Map<string, EnvelopeEntry>()
  ctx.inject(['tools'], (scope) => {
    const stopDelegationGuard = scope.tools.guard((execution) => {
      const sessionId = execution.agent?.session.id
      if (
        sessionId === undefined || !expenditureEnvelopes.has(String(sessionId))
        || !DELEGATION_TOOL_NAMES.has(execution.name)
      ) return undefined
      return 'This Session is executing under a conversation estimated-hard expenditure envelope. Delegation is blocked because a child Session would receive a separate envelope.'
    })
    scope.effect(() => stopDelegationGuard, 'command-home-activity.defaultExpenditureDelegationGuard')
  })
  ctx.on('llm/stream', (options, next) => governedExpenditureStream(
    ctx, options, next, expenditureEnvelopes, expenditureStore, undefined,
    config.defaultHardTokenEnvelope, config.requireHardTokenEnvelope === true, config.authoritativeDefault === true,
  ), { prepend: true })
  ctx.provide(SESSION_EXPENDITURE_SERVICE, {
    async authorize(sessionId: string, limitTokens: number) {
      let previous = expenditureEnvelopes.get(sessionId)
      if (previous === undefined) {
        const record = await expenditureStore.get(sessionId)
        if (record !== undefined) {
          const pending = record.pendingReservation === true
          previous = {
            envelope: ExpenditureEnvelope.restore(
              record.limitTokens,
              record.consumedTokens,
              record.unknownUsage || pending,
              record.exhausted || pending,
            ),
            responsibilityId: record.responsibilityId,
            ...(record.coordinatorId === undefined ? {} : { coordinatorId: record.coordinatorId }),
            ...(record.title === undefined ? {} : { title: record.title }),
            ...(record.activityName === undefined ? {} : { activityName: record.activityName }),
            ...(record.activityId === undefined ? {} : { activityId: record.activityId }),
            ...(record.sessionCarried === true ? { sessionCarried: true } : {}),
            ...(pending ? { pendingReservation: true } : {}),
          }
        }
      }
      const consumed = previous?.envelope.consumed ?? 0
      const unknownUsage = previous?.envelope.usageUnknown ?? false
      const entry: EnvelopeEntry = {
        ...(previous ?? { responsibilityId: '' }),
        envelope: ExpenditureEnvelope.restore(
          limitTokens, consumed, unknownUsage,
          unknownUsage ? previous?.envelope.isExhausted === true : false,
        ),
        sessionCarried: true,
      }
      expenditureEnvelopes.set(sessionId, entry)
      try {
        await persistEnvelope(expenditureStore, sessionId, entry)
      } catch (error: unknown) {
        expenditureEnvelopes.delete(sessionId)
        throw error
      }
      return {
        limitTokens: entry.envelope.limitTokens,
        consumedTokens: entry.envelope.consumed,
        unknownUsage: entry.envelope.usageUnknown,
        exhausted: entry.envelope.isExhausted,
      }
    },
    release(sessionId: string) {
      expenditureEnvelopes.delete(sessionId)
    },
    async status(sessionId: string) {
      const entry = expenditureEnvelopes.get(sessionId)
      if (entry !== undefined) {
        return {
          limitTokens: entry.envelope.limitTokens,
          consumedTokens: entry.envelope.consumed,
          unknownUsage: entry.envelope.usageUnknown,
          exhausted: entry.envelope.isExhausted,
        }
      }
      const record = await expenditureStore.get(sessionId)
      if (record === undefined) return undefined
      const pending = record.pendingReservation === true
      return {
        limitTokens: record.limitTokens,
        consumedTokens: record.consumedTokens,
        unknownUsage: record.unknownUsage || pending,
        exhausted: record.exhausted || pending,
      }
    },
  })
}

const USAGE = `Usage: /activity create <JSON> | list | open <activity-id> | brief <activity-id> <revision> | consider cancel | consider <activity-id> <brief-revision> <decision-question> | decisions <activity-id> | decision <activity-id> <decision-revision> | assess cancel | assess <activity-id> <workspace-id> <workspace-id> | workspaces | sessions | link/unlink <activity-id> workspace|session <context-id> | ${CONFIGURATION_USAGE} | artifact add <activity-id> <delegation-id> <workspace-id> <JSON> | handoff add <activity-id> <JSON> | annotate <activity-id> <JSON> | review set <activity-id> <delegation-id> <JSON> | delegate <activity-id> spawn|codex|claude-code <task> | continue <activity-id> spawn|codex|claude-code in-scope:<n> <bounded next step>`
const MAX_INPUT_BYTES = 16_384

/** Mark an outcome that requests an owner decision rather than recording one.
 * @param outcome - recorded advisory outcome of one strategic deliberation.
 * @returns  requested for owner-reserved outcomes, otherwise an empty string.
 */
function requestedOutcome(outcome: string): string {
  return outcome === 'owner-decision' || outcome === 'thesis-review' ? ' requested' : ''
}

type ActivityCommand =
  | { readonly kind: 'list' }
  | { readonly kind: 'create'; readonly input: string }
  | { readonly kind: 'open'; readonly id: string }
  | { readonly kind: 'brief'; readonly id: string; readonly revision: number }
  | { readonly kind: 'consider-cancel' }
  | { readonly kind: 'consider'; readonly id: string; readonly revision: number; readonly question: string }
  | { readonly kind: 'decisions'; readonly id: string }
  | { readonly kind: 'decision'; readonly id: string; readonly revision: number }
  | { readonly kind: 'cancel-assessment' }
  | { readonly kind: 'assess'; readonly id: string; readonly workspaces: readonly [string, string] }
  | { readonly kind: 'delegate'; readonly input: string }
  | { readonly kind: 'continue'; readonly input: string }
  | { readonly kind: 'invalid'; readonly message: string }

/** Parse only the grammar owned by `/activity`. */
function parseCommand(rawInput: string): ActivityCommand {
  if (Buffer.byteLength(rawInput, 'utf8') > MAX_INPUT_BYTES) {
    return { kind: 'invalid', message: `Activity command input must not exceed ${MAX_INPUT_BYTES} bytes. ${USAGE}` }
  }
  const input = rawInput.trim()
  if (input === 'list') return { kind: 'list' }
  const create = /^create\s+([\s\S]+)$/u.exec(input)
  if (create?.[1] !== undefined) return { kind: 'create', input: create[1] }
  const open = /^open\s+(\S+)$/u.exec(input)
  if (open?.[1] !== undefined) return { kind: 'open', id: open[1] }
  const brief = /^brief\s+(\S+)\s+([1-9][0-9]*)$/u.exec(input)
  if (brief?.[1] !== undefined && brief[2] !== undefined) {
    const revision = Number(brief[2])
    if (Number.isSafeInteger(revision)) return { kind: 'brief', id: brief[1], revision }
  }
  if (input === 'consider cancel') return { kind: 'consider-cancel' }
  const consider = /^consider\s+(\S+)\s+([1-9][0-9]*)(?:\s+([\s\S]*))?$/u.exec(input)
  if (consider?.[1] !== undefined && consider[2] !== undefined) {
    const revision = Number(consider[2])
    const question = consider[3]?.trim() ?? ''
    if (Number.isSafeInteger(revision) && Buffer.byteLength(question, 'utf8') <= 2_000) {
      return { kind: 'consider', id: consider[1], revision, question }
    }
  }
  const decisions = /^decisions\s+(\S+)$/u.exec(input)
  if (decisions?.[1] !== undefined) return { kind: 'decisions', id: decisions[1] }
  const decision = /^decision\s+(\S+)\s+([1-9][0-9]*)$/u.exec(input)
  if (decision?.[1] !== undefined && decision[2] !== undefined) {
    const revision = Number(decision[2])
    if (Number.isSafeInteger(revision)) return { kind: 'decision', id: decision[1], revision }
  }
  if (input === 'assess cancel') return { kind: 'cancel-assessment' }
  const assess = /^assess\s+(\S+)\s+(\S+)\s+(\S+)$/u.exec(input)
  if (assess?.[1] !== undefined && assess[2] !== undefined && assess[3] !== undefined) {
    return { kind: 'assess', id: assess[1], workspaces: [assess[2], assess[3]] }
  }
  const delegate = /^delegate\s+([\s\S]+)$/u.exec(input)
  if (delegate?.[1] !== undefined) return { kind: 'delegate', input: delegate[1] }
  const continuation = /^continue\s+([\s\S]+)$/u.exec(input)
  if (continuation?.[1] !== undefined) return { kind: 'continue', input: continuation[1] }
  return { kind: 'invalid', message: USAGE }
}

/** Register `/activity` against the durable Activity service. */
export function apply(ctx: Context, config: HomeActivityCommandConfig = { coordinatorReserveRatio: 0.2 }): void {
  const strategicDeliberation = createActivityStrategicDeliberationController(ctx)
  const dshHomePath = ctx.get('dshHomePath')
  const exclusiveOwnerLockPath = typeof dshHomePath === 'function'
    ? dshHomePath('standing-mandate-host.lock')
    : undefined
  const mandateStore = new StandingMandateStore(ctx, exclusiveOwnerLockPath === undefined ? {} : { exclusiveOwnerLockPath })
  ctx.effect(() => () => mandateStore.close(), 'Activity standing-mandate store close')
  ctx.effect(() => strategicDeliberation.register(), 'Activity Strategic Deliberation recorder')
  ctx.effect(() => ctx.commands.register({
    definitionId: brandString<CommandDefinitionId>('@deepseek-ai/dsh-command-home-activity'),
    name: 'activity',
    description: 'Create, list, reopen, associate, explicitly assess, and explicitly reconsider saved Activities; apply one owner-reviewed coordination configuration proposal; record external handoffs, artifact pointers, coordination notes, and outcome reviews; explicitly delegate one DSH-native task or one-shot Codex or Claude Code task, or start a new provider request under the saved objective and a selected in-scope statement; issue, inspect, and revoke owner-authorized bounded standing mandates',
    input: { hint: `create <JSON> | list | open <activity-id> | brief <activity-id> <revision> | consider cancel | consider <activity-id> <brief-revision> <decision-question> | decisions <activity-id> | decision <activity-id> <decision-revision> | assess cancel | assess <activity-id> <workspace-id> <workspace-id> | workspaces | sessions | link/unlink <activity-id> workspace|session <context-id> | ${CONFIGURATION_USAGE} | artifact add <activity-id> <delegation-id> <workspace-id> <JSON> | handoff add <activity-id> <JSON> | annotate <activity-id> <JSON> | review set <activity-id> <delegation-id> <JSON> | mandate issue <JSON> | mandate list | mandate status <mandate-id> | mandate revoke <mandate-id> | delegate <activity-id> spawn|codex|claude-code <task> | continue <activity-id> spawn|codex|claude-code in-scope:<n> <bounded next step>` },
    recordInput: false,
    handler: invocation => execute(ctx, invocation, strategicDeliberation, mandateStore),
  }))
  ctx.effect(() => registerActivityStrategicBriefTool(ctx), 'Activity Strategic Brief recorder')
  ctx.effect(() => registerActivityResponsibilityStatusTool(ctx), 'Activity responsibility status reporter')
  ctx.effect(() => registerActivityCoordinationSetupTool(ctx), 'Activity coordination setup')
  ctx.effect(() => registerActivityCoordinationTargetsTool(ctx), 'Activity coordination target discovery')
  ctx.effect(() => registerActivityCoordinationWorkspacesTool(ctx), 'Activity coordination Workspace discovery')
  ctx.effect(() => registerActivityCoordinationResponsibilitiesTool(ctx), 'Activity responsibility recovery view')
  ctx.effect(() => registerActivityObjectiveTools(ctx, {
    ...(config.defaultHardTokenEnvelope === undefined ? {} : { defaultHardTokenEnvelope: config.defaultHardTokenEnvelope }),
    standingMandates: mandateStore,
    coordinatorReserveRatio: config.coordinatorReserveRatio,
  }), 'Activity objective dispatch and result collection')
  ctx.inject(['systemPrompt'], (scope) => {
    scope.effect(() => scope.systemPrompt.context({
      name: 'activity:objective-coordination',
      order: scope.systemPrompt.getContextOrder('SUBAGENT_DELEGATION') + 1,
      text: (context) => {
        const agent = context.agent
        if (agent === undefined || agent.session.header.origin === 'subagent') return ''
        try {
          const workspaces = ctx.workspaceRegistry.list()
          const own = workspaces.filter(workspace => workspace.sessionIds.includes(agent.session.id))
          const projects = workspaces.filter(workspace => !own.includes(workspace) && workspace.path !== agent.session.header.cwd)
          return projects.length >= 2 ? OBJECTIVE_COORDINATION_GUIDANCE : ''
        } catch (_error: unknown) {
          return ''
        }
      },
    }), 'Activity objective coordination guidance')
  })
}

async function execute(
  ctx: Context,
  invocation: CommandInvocation,
  strategicDeliberation: ReturnType<typeof createActivityStrategicDeliberationController>,
  mandateStore: StandingMandateStore,
): Promise<CommandResult> {
  const handoffResult = await executeActivityHandoffCommand(ctx, invocation)
  if (handoffResult !== undefined) return handoffResult
  const mandateResult = await executeActivityMandateCommand(ctx, invocation, mandateStore)
  if (mandateResult !== undefined) return mandateResult
  const annotationResult = await executeActivityAnnotationCommand(ctx, invocation)
  if (annotationResult !== undefined) return annotationResult
  const associationResult = await executeAssociationCommand(ctx, invocation)
  if (associationResult !== undefined) return associationResult
  const configurationResult = await executeConfigurationCommand(ctx, invocation)
  if (configurationResult !== undefined) return configurationResult
  const reviewResult = await executeActivityReviewCommand(ctx, invocation)
  if (reviewResult !== undefined) return reviewResult
  const command = parseCommand(invocation.rawInput)
  if (command.kind === 'invalid') return { kind: 'error', text: command.message }
  if (command.kind === 'consider-cancel') return strategicDeliberation.cancel(invocation)
  if (command.kind === 'consider') {
    const parsedId = z.uuid().safeParse(command.id)
    if (!parsedId.success) return { kind: 'error', text: `Activity id must be a UUID. ${USAGE}` }
    if (command.question === '') return { kind: 'error', text: `A decision question is required. ${USAGE}` }
    return strategicDeliberation.start(invocation, ActivityId(parsedId.data), command.revision, command.question)
  }
  if (command.kind === 'cancel-assessment') return cancelActivityStrategicAssessment(ctx, invocation)
  if (command.kind === 'delegate') return executeActivityDelegation(ctx, invocation, command.input)
  if (command.kind === 'continue') return executeActivityContinuation(ctx, invocation, command.input)
  if (command.kind === 'assess') {
    if (strategicDeliberation.isActive(String(invocation.agent.session.id))) {
      return { kind: 'error', text: 'This Session already has an unfinished Activity Strategic Deliberation.' }
    }
    const parsedId = z.uuid().safeParse(command.id)
    if (!parsedId.success) return { kind: 'error', text: `Activity id must be a UUID. ${USAGE}` }
    const workspaceIds = command.workspaces.map(id => z.uuid().safeParse(id))
    if (workspaceIds.some(result => !result.success)) return { kind: 'error', text: `Workspace ids must be UUIDs. ${USAGE}` }
    return executeActivityStrategicAssessment(
      ctx,
      invocation,
      ActivityId(parsedId.data),
      workspaceIds.map(result => result.data) as [string, string],
    )
  }
  if (command.kind === 'create') {
    let value: unknown
    try {
      value = JSON.parse(command.input)
    } catch {
      return { kind: 'error', text: `Activity details must be valid JSON. ${USAGE}` }
    }
    const parsed = createActivityRequestSchema.safeParse(value)
    if (!parsed.success) {
      return {
        kind: 'error',
        text: `Activity details are invalid: ${parsed.error.issues.map(issue => issue.message).join('; ')}`,
      }
    }
    try {
      const activity = await ctx.homeActivities.create(parsed.data)
      return {
        kind: 'success',
        text: `Activity created: ${activity.name}\nID: ${activity.id}\nSaved only; its objective has not been started. Use /activity open ${activity.id} to view its objective and scope.`,
      }
    } catch (error: unknown) {
      if (error instanceof ActivityError) return { kind: 'error', text: error.message }
      if (error instanceof StorageError) {
        ctx.logger.warn('command-home-activity: persistent create failed: %o', error)
        return { kind: 'error', text: 'Activity storage could not confirm the save. Run /activity list before retrying.' }
      }
      ctx.logger.warn('command-home-activity: create failed: %o', error)
      return { kind: 'error', text: 'Activity could not be saved. Run /activity list before retrying.' }
    }
  }

  try {
    if (command.kind === 'list') {
      const activities = ctx.homeActivities.list()
      return {
        kind: 'success',
        text: activities.length === 0
          ? `No saved Activities. ${USAGE}`
          : ['Saved Activities:', ...activities.map(activity => `${activity.name} — ${activity.id}`), '', 'Use /activity open <activity-id> to view saved details.'].join('\n'),
      }
    }
    const parsedId = z.uuid().safeParse(command.id)
    if (!parsedId.success) return { kind: 'error', text: `Activity id must be a UUID. ${USAGE}` }
    const activity = ctx.homeActivities.get(ActivityId(parsedId.data))
    if (activity === undefined) return { kind: 'error', text: `No saved Activity has id ${command.id}.` }
    const strategicEpisodes = ctx.homeActivityStrategicEpisodes.list(activity.id)
    const deliberations = ctx.homeActivityStrategicDeliberations.list(activity.id)
    if (command.kind === 'decisions') {
      return {
        kind: 'success',
        text: deliberations.length === 0
          ? `No saved strategic deliberations for Activity ${activity.id}. Use /activity consider ${activity.id} <brief-revision> <decision-question> to reconsider one historical brief.`
          : [
            `Strategic Deliberations for Activity ${activity.id} (advisory only):`,
            ...deliberations.map(item => `Decision ${item.revision}: ${item.outcome}${requestedOutcome(item.outcome)}/${item.disposition}; source brief ${item.sourceEpisodeRevision} (${item.sourceEpisodeId}); ${item.proposedResponsibility ?? 'no responsibility selected'}; recorded ${item.recordedAt}.`),
            `Use /activity decision ${activity.id} <decision-revision> to inspect a saved deliberation.`,
          ].join('\n'),
      }
    }
    if (command.kind === 'decision') {
      const deliberation = deliberations.find(item => item.revision === command.revision)
      if (deliberation === undefined) return { kind: 'error', text: `Activity ${activity.id} has no saved strategic deliberation revision ${command.revision}.` }
      const source = strategicEpisodes.find(episode => episode.id === deliberation.sourceEpisodeId
        && episode.revision === deliberation.sourceEpisodeRevision)
      return { kind: 'success', text: [`Activity: ${activity.name}`, `ID: ${activity.id}`, ...renderActivityStrategicDeliberation(deliberation, source)].join('\n') }
    }
    if (command.kind === 'brief') {
      if (!strategicEpisodes.some(episode => episode.revision === command.revision)) {
        return { kind: 'error', text: `Activity ${activity.id} has no saved strategic brief revision ${command.revision}.` }
      }
      return {
        kind: 'success',
        text: [
          `Activity: ${activity.name}`,
          `ID: ${activity.id}`,
          ...renderActivityStrategicEpisodes(strategicEpisodes, activity.id, command.revision),
        ].join('\n'),
      }
    }
    const delegations = ctx.homeActivityDelegations.list(activity.id)
    return {
      kind: 'success',
      text: [
        `Activity: ${activity.name}`,
        `ID: ${activity.id}`,
        `Created: ${activity.createdAt}`,
        `Objective: ${activity.objective}`,
        'Boundaries (descriptive only; runtime permissions are unchanged):',
        ...activity.boundaries.inScope.map((item, index) => `In scope ${index + 1}: ${item}`),
        ...activity.boundaries.outOfScope.map(item => `Out of scope: ${item}`),
        '',
        ...renderActivityAnnotations(ctx, activity.id),
        '',
        ...renderActivityStrategicEpisodes(strategicEpisodes, activity.id),
        '',
        ...renderDeliberationHistory(deliberations, activity.id),
        '',
        'Delegations:',
        ...(delegations.length === 0
          ? ['No delegation requests.']
          : delegations.flatMap((delegation, index) => [
            ...(index === 0 ? [] : ['']),
            ...renderActivityDelegation(delegation),
            ...renderActivityNextActions(delegation, provider => ctx.subagents.getProvider(provider) !== undefined),
            ...renderActivityReview(ctx, activity.id, delegation.id),
          ])),
        '',
        ...renderActivityHandoffs(ctx, activity.id),
        '',
        ...await renderActivityAssociations(ctx, activity.id),
        '',
        'Opening an Activity displays saved intent and reported facts; it does not start work or activate a Goal.',
      ].join('\n'),
    }
  } catch (error: unknown) {
    ctx.logger.warn('command-home-activity: read failed: %o', error)
    return { kind: 'error', text: 'Activity or saved strategic and context history could not be read; no current link state was confirmed.' }
  }
}

function renderDeliberationHistory(
  deliberations: readonly import('@deepseek-ai/dsh-home-activity/strategic-deliberations').ActivityStrategicDeliberation[],
  activityId: string,
): string[] {
  if (deliberations.length === 0) return [
    'Strategic Deliberations:',
    'No saved reconsiderations. Use /activity consider <activity-id> <brief-revision> <decision-question> to revisit one historical brief.',
  ]
  const latest = deliberations.reduce((_previous, current) => current)
  return [
    'Strategic Deliberations (agent-authored advisory; not owner decisions, verification, or acceptance):',
    `Latest decision ${latest.revision}: ${latest.outcome}${requestedOutcome(latest.outcome)}/${latest.disposition}; based on brief ${latest.sourceEpisodeRevision}; ${latest.proposedResponsibility ?? 'no responsibility selected'}.`,
    `${deliberations.length} deliberation revision${deliberations.length === 1 ? '' : 's'} saved. Use /activity decisions ${activityId} to list or /activity decision ${activityId} <revision> to inspect one.`,
  ]
}
