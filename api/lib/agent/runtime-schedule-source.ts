import { z } from 'zod'
import { startAgentLoopRunSchema } from '../../../shared/contracts/schemas.js'
import type { AgentSchedule } from '@prisma/client'
import { runtimeError, runtimeJsonHash, runtimeTransaction, type RuntimeTx } from './runtime-common.js'

export type ScheduleInvocation = { id: string; scheduledAt: Date; lockedAt: Date }

const triggerSchema = z.object({
  version: z.literal(1), scheduleId: z.string().min(1).max(64), scheduledAt: z.iso.datetime(), startHash: z.string().regex(/^[a-f0-9]{64}$/),
}).strict()

export function scheduleTriggerKey(scheduleId: string, scheduledAt: Date) {
  return 'schedule:' + scheduleId + ':' + scheduledAt.getTime()
}

/** The scheduler owns an exact due occurrence. A changed schedule or
 * expired claim cannot issue an author operation from a stale prompt. */
export async function readClaimedSchedule(tx: RuntimeTx, origin: ScheduleInvocation, subject: {
  userId: string; sessionId: string; novelId: string; prompt: string
}) {
  await tx.$queryRaw`SELECT id FROM agent_schedules WHERE id = ${origin.id} FOR UPDATE`
  const schedule = await tx.agentSchedule.findFirst({ where: {
    id: origin.id, userId: subject.userId, sessionId: subject.sessionId, novelId: subject.novelId, status: 'active',
    nextRunAt: origin.scheduledAt, lockedAt: origin.lockedAt, prompt: subject.prompt,
  } })
  if (!schedule) return runtimeError('RUNTIME_SCHEDULE_CHANGED', '原定时触发已经变化。')
  return schedule
}

/** Historical bootstrap reads a committed receipt; a later reschedule or
 * deletion does not let another occurrence acquire these inputs. */
export async function readScheduleBootstrap(tx: RuntimeTx, run: {
  id: string; taskRootId: string | null; startRequest: unknown
}, eventId: string) {
  const event = await tx.agentExecutionOutbox.findUnique({ where: { id: eventId } })
  const parsed = triggerSchema.safeParse(event?.payload)
  const start = startAgentLoopRunSchema.safeParse(run.startRequest)
  if (!event || !parsed.success || !start.success || event.type !== 'execution.schedule.triggered'
    || event.runId !== run.id || event.taskRootId !== run.taskRootId
    || event.eventKey !== scheduleTriggerKey(parsed.data.scheduleId, new Date(parsed.data.scheduledAt))
    || parsed.data.startHash !== runtimeJsonHash(run.startRequest)) {
    return runtimeError('RUNTIME_BOOTSTRAP_SOURCE_REQUIRED', '定时任务原触发回执与启动输入不匹配。')
  }
  return start.data
}


/** Moving a current schedule cursor back cannot reissue an occurrence the
 * device protocol already admitted, even after the account leaves testing. */
export function recoverRecordedScheduleTrigger(schedule: AgentSchedule, lockedAt: Date): Promise<boolean> {
  return runtimeTransaction(async tx => {
    const event = await tx.agentExecutionOutbox.findUnique({
      where: { eventKey: scheduleTriggerKey(schedule.id, schedule.nextRunAt) },
      select: { id: true, runId: true, taskRootId: true },
    })
    if (!event) return false
    const run = await tx.agentRun.findFirst({
      where: { id: event.runId, userId: schedule.userId, sessionId: schedule.sessionId, novelId: schedule.novelId, taskRootId: event.taskRootId },
    })
    if (!run) return runtimeError('RUNTIME_BOOTSTRAP_SOURCE_REQUIRED', '原定时触发回执缺少同一任务。')
    await readScheduleBootstrap(tx, run, event.id)
    await tx.agentSchedule.updateMany({
      where: { id: schedule.id, status: 'active', nextRunAt: schedule.nextRunAt, lockedAt },
      data: { lastRunId: run.id, lockedAt: null, nextRunAt: new Date(schedule.nextRunAt.getTime() + schedule.cadenceMinutes * 60_000) },
    })
    return true
  })
}