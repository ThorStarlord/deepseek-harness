import type { Context } from '@deepseek-ai/cordis'
import type {
  ConversationMatch, ConversationNodeDefinition,
} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-user-approval/types'
import { trajectoryNode } from './trajectory-definition-common.ts'
import type { TrajectoryApproval } from './trajectory-contract.ts'

interface ApprovalState {
  readonly asked?: ConversationMatch
  readonly decided?: ConversationMatch
}

function approvalId(event: Parameters<ConversationNodeDefinition['match']>[0]): string | undefined {
  if (event.type !== 'approval/asked' && event.type !== 'approval/decided') return undefined
  return event.data.id
}

const trajectoryApprovalDefinition: ConversationNodeDefinition<ApprovalState> = {
  kind: 'trajectory-approval',
  target: 'trajectory',
  match: (event) => {
    const id = approvalId(event)
    return id === undefined ? null : { id, role: 'start' as const }
  },
  start: (_context, match) => match.event.type === 'approval/asked'
    ? { asked: match }
    : { decided: match },
  update: (context, match) => match.event.type === 'approval/asked'
    ? { ...context.state, asked: match }
    : { ...context.state, decided: match },
  buildViewNode: (context) => {
    const state = context.state
    if (state === undefined) return null
    const asked = state.asked?.event.type === 'approval/asked' ? state.asked.event : undefined
    const decided = state.decided?.event.type === 'approval/decided' ? state.decided.event : undefined
    const seq = asked?.seq ?? decided?.seq
    if (seq === undefined) return null
    const approval: TrajectoryApproval = {
      id: context.id,
      seq,
      time: asked?.time ?? decided?.time ?? 0,
      questionLoaded: asked !== undefined,
      ...(asked === undefined ? {} : {
        toolName: asked.data.toolName,
        ...(asked.data.callId === undefined ? {} : { callId: asked.data.callId }),
        ...(asked.data.reason === undefined ? {} : { reason: asked.data.reason }),
      }),
      ...(decided === undefined ? {} : {
        outcome: decided.data.outcome,
        ...(decided.data.authorization === undefined ? {} : { authorization: decided.data.authorization }),
        decidedSeq: decided.seq,
      }),
      ...(decided !== undefined || asked?.data.authorization === undefined
        ? {}
        : { authorization: asked.data.authorization }),
    }
    return trajectoryNode(context, seq, { kind: 'approval', approval })
  },
}

/**
 * Register approval audit pairs as Trajectory ledger records.
 *
 * @param ctx - Plugin context receiving the Definition.
 */
export function registerTrajectoryApprovalDefinition(ctx: Context): void {
  ctx.uiConversation.events.register(trajectoryApprovalDefinition)
}
