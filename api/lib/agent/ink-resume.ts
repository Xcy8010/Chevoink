import type { AgentRun, Prisma } from '@prisma/client'
import { isCloudExecutionPlacement, isDeviceExecutionPlacement } from './execution-placement.js'
import { resumeFreshBootstrapInTransaction } from './runtime-bootstrap.js'
import { lockRunRoot, runtimeError } from './runtime-common.js'
import { resumeDurableTaskInTransaction } from './runtime-resume.js'
import { checkInkResumeSource, dispatchResumedBootstrap, dispatchResumedLoopRun } from './run-service.js'
import { taskSpecSchema } from '../../../shared/contracts/task-spec-contracts.js'

export { checkInkResumeSource, resumeInkLegacyRunLocked } from './run-service.js'

/** Caller owns the normal account, novel, run and Ink turn admission fences.
 * Only the durable runtime may advance the old checkpoint. No synthetic
 * "continue" message, fresh task, selection, model or grant is introduced. */
export async function resumeInkCheckpoint(tx: Prisma.TransactionClient, run: AgentRun, pauseEventId: string, bootstrap: boolean) {
  const { userId, id: runId } = run
  const { root } = await lockRunRoot(tx, userId, runId)
  await checkInkResumeSource(tx, run)
  const location = isDeviceExecutionPlacement(root) ? 'device' as const : isCloudExecutionPlacement(root) ? 'cloud' as const : undefined
  if (bootstrap) {
    const spec = taskSpecSchema.safeParse(run.taskSpec)
    if (!spec.success || !spec.data.scope.capabilityCatalog) return runtimeError('RUNTIME_BOOTSTRAP_SOURCE_REQUIRED', '原任务没有可核实的初始化记录。')
    const resumed = await resumeFreshBootstrapInTransaction(tx, userId, runId)
    const proof = await tx.agentExecutionOutbox.findUnique({
      where: { eventKey: 'bootstrap-resume:' + pauseEventId }, select: { type: true, taskRootId: true, runId: true },
    })
    if (!resumed || proof?.type !== 'execution.bootstrap.resumed' || proof.runId !== runId || proof.taskRootId !== root.id) {
      return runtimeError('STALE_RESUME_TARGET', '原任务已不在这次初始化的暂停位置。')
    }
    return { run: resumed, location, bootstrap }
  }
  const resumed = await resumeDurableTaskInTransaction(tx, { userId, runId, pauseEventId, refreshRejectedModel: true, inkResume: true })
  if (resumed.replay) return runtimeError('STALE_RESUME_TARGET', '原任务已经继续过了。')
  return { run: resumed.run, location, bootstrap }
}

// Called only after commit. A lost dispatch is recovered by the existing
// queued-run scanner. A duplicate Ink receipt must never dispatch it again.
export async function dispatchInkCheckpoint({ run, bootstrap, location }: Awaited<ReturnType<typeof resumeInkCheckpoint>>) {
  if (bootstrap) {
    await (await import('./runtime-event-projection.js')).publishDurableEvents(run.userId, run.id)
    dispatchResumedBootstrap(run.userId, run.id, location)
  } else if (location !== 'device') dispatchResumedLoopRun(run, !!location)
}
