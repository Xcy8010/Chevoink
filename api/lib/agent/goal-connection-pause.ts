import type { AgentGoal, AgentRun, AgentRunEvent } from '@prisma/client'
import { changeGoal, closeGoalActivity, type GoalTx } from './goal-store.js'

/** Read the latest boundary of this particular execution from its authoritative log. */
export async function connectionPauseId(tx: GoalTx, run: Pick<AgentRun, 'id' | 'taskRootId' | 'status'>,
  legacyEvents?: Pick<AgentRunEvent, 'id' | 'type' | 'payload'>[]) {
  if (run.status !== 'paused') return null
  const boundary = run.taskRootId
    ? await tx.agentExecutionOutbox.findFirst({ where: { taskRootId: run.taskRootId, runId: run.id,
      type: { in: ['run.paused', 'execution.completion.decided'] } }, orderBy: { sequence: 'desc' }, select: { type: true, id: true, payload: true } })
    : legacyEvents ? legacyEvents.at(-1) : await tx.agentRunEvent.findFirst({ where: { runId: run.id, type: { in: ['run.paused', 'run.started', 'run.finished'] } },
      orderBy: { seq: 'desc' }, select: { type: true, id: true, payload: true } })
  const data = boundary?.payload
  return boundary?.type === 'run.paused' && data && typeof data === 'object' && !Array.isArray(data) && data.reason === 'connection_lost'
    ? boundary.id : null
}

export async function parkDisconnectedGoal(tx: GoalTx, goal: AgentGoal, now: Date) {
  await closeGoalActivity(tx, goal, now)
  await changeGoal(tx, goal, { status: 'paused', phase: 'idle', activeSince: null, nextEligibleAt: null,
    reasonCode: 'GOAL_CONNECTION_LOST', epoch: { increment: 1 } }, 'paused')
}
