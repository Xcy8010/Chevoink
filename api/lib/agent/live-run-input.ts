import type { Prisma } from '@prisma/client'
import { startAgentLoopRunSchema, type StartAgentLoopRunRequest } from '../../../shared/contracts/index.js'
import { DataAccessError } from '../prisma.js'

export type LiveRunScope = { userId: string; sessionId: string; novelId: string; runId: string }
export type LiveRunInput = { id: string; messageId: string; prompt: string; attachments: NonNullable<StartAgentLoopRunRequest['attachments']>;
  chapterId?: string; selection?: NonNullable<StartAgentLoopRunRequest['selection']>; resumeRunId?: string }
export const liveRunMessageId = (id: string, clientRequestId?: string) => `live-${clientRequestId ?? id}`

// Keep targetRunId and AgentMessage on the accepting run for HTTP replays.
// Only the worker responsible for delivery changes when a paused task resumes.
export function deliveryTarget(runId: string) {
  return { OR: [{ payload: { path: ['targetRunId'], equals: runId } },
    { payload: { path: ['deliveryRunId'], equals: runId } }] }
}

function pendingInputs(scope: LiveRunScope) {
  return { userId: scope.userId, sessionId: scope.sessionId, status: 'in_run', runId: null,
    session: { novelId: scope.novelId }, ...deliveryTarget(scope.runId) } satisfies Prisma.AgentQueuedRequestWhereInput
}

/** Both runs belong to the same locked root. The former lease has been revoked. */
export async function handOffPendingInputs(tx: Prisma.TransactionClient, source: LiveRunScope, destination: string) {
  const where = pendingInputs(source)
  const pending = await tx.agentQueuedRequest.findMany({ where, select: { id: true, payload: true } })
  for (const row of pending) {
    await tx.agentQueuedRequest.updateMany({ where: { ...where, id: row.id }, data: {
      payload: { ...row.payload as Prisma.JsonObject, deliveryRunId: destination }, revision: { increment: 1 },
    } })
  }
}

export async function readPendingRunInputs(tx: Prisma.TransactionClient, scope: LiveRunScope): Promise<LiveRunInput[]> {
  const rows = await tx.agentQueuedRequest.findMany({ where: pendingInputs(scope), orderBy: { sequence: 'asc' }, select: { id: true, payload: true } })
  return rows.map(row => {
    const input = startAgentLoopRunSchema.parse(row.payload)
    return { id: row.id, messageId: liveRunMessageId(row.id, input.clientRequestId), prompt: input.prompt, attachments: input.attachments ?? [],
      ...(input.chapterId ? { chapterId: input.chapterId } : {}), ...(input.selection ? { selection: input.selection } : {}),
      ...(input.resumeRunId ? { resumeRunId: input.resumeRunId } : {}) }
  })
}

/** Call after locking the same run row as admission, before committing a successful finish. */
export async function hasPendingRunInputs(tx: Prisma.TransactionClient, scope: LiveRunScope): Promise<boolean> {
  return Boolean(await tx.agentQueuedRequest.findFirst({ where: pendingInputs(scope), select: { id: true } }))
}

/** Save the frame that actually receives these messages in this same transaction. */
export async function markRunInputsConsumed(tx: Prisma.TransactionClient, scope: LiveRunScope, ids: readonly string[]): Promise<void> {
  if (!ids.length) return
  const result = await tx.agentQueuedRequest.updateMany({ where: { ...pendingInputs(scope), id: { in: [...ids] } },
    data: { status: 'in_run_consumed', revision: { increment: 1 } } })
  if (result.count !== ids.length) throw new DataAccessError(409, 'LIVE_RUN_INPUT_CHANGED', '这条补充已由当前任务接收。')
}

/** An explicit author stop wins over unconsumed input. Keep the author message for history. */
export async function cancelPendingRunInputs(tx: Prisma.TransactionClient, scope: LiveRunScope): Promise<void> {
  await tx.agentQueuedRequest.updateMany({ where: pendingInputs(scope), data: { status: 'in_run_cancelled', revision: { increment: 1 } } })
}
