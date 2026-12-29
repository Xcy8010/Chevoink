import type { Prisma } from '@prisma/client'
import { startAgentLoopRunSchema, type StartAgentLoopRunRequest } from '../../../shared/contracts/index.js'
import { DataAccessError } from '../prisma.js'

export type LiveRunScope = { userId: string; sessionId: string; novelId: string; runId: string }
export type LiveRunInput = { id: string; messageId: string; prompt: string; attachments: NonNullable<StartAgentLoopRunRequest['attachments']>;
  contextRefs?: StartAgentLoopRunRequest['contextRefs']; referenceData?: string; chapterId?: string; selection?: NonNullable<StartAgentLoopRunRequest['selection']>; resumeRunId?: string }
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

export function pendingRunInputRows(tx: Prisma.TransactionClient, scope: LiveRunScope, ids?: string[]) {
  return tx.agentQueuedRequest.findMany({ where: { ...pendingInputs(scope), ...(ids && { id: { in: ids } }) },
    orderBy: { sequence: 'asc' }, select: { id: true, revision: true, payload: true } })
}

export function liveReferenceFailure(code: unknown) {
  if (code === 'CONTEXT_REF_CHANGED') return '补充未送达，引用已变更或不可用，请重新选择'
  if (code === 'CONTEXT_REF_PRIVATE') return '补充未送达，引用无读取权限，请核对设置'
}

export async function readPendingRunInputs(tx: Prisma.TransactionClient, scope: LiveRunScope,
  pending?: Awaited<ReturnType<typeof pendingRunInputRows>>): Promise<LiveRunInput[]> {
  const rows = pending ?? await pendingRunInputRows(tx, scope)
  const rejected: { id: string; revision: number; code: string }[] = []
  const result: LiveRunInput[] = []
  // Legacy readers may use a plain client. Finish all reads first so transient
  // database errors leave the entire batch untouched.
  for (const row of rows) {
    const input = startAgentLoopRunSchema.parse(row.payload)
    let referenceData: string | undefined
    if (input.contextRefs?.length) {
      const { checkedAgentRefs } = await import('./context-refs.js')
      try {
        referenceData = await checkedAgentRefs(scope.userId, input, tx)
      } catch (error) {
        if (!(error instanceof DataAccessError) || !liveReferenceFailure(error.code)) throw error
        rejected.push({ id: row.id, revision: row.revision, code: error.code })
        continue
      }
    }
    result.push({ ...(referenceData && { referenceData, contextRefs: input.contextRefs }), id: row.id, messageId: liveRunMessageId(row.id, input.clientRequestId), prompt: input.prompt, attachments: input.attachments ?? [],
      ...(input.chapterId ? { chapterId: input.chapterId } : {}), ...(input.selection ? { selection: input.selection } : {}),
      ...(input.resumeRunId ? { resumeRunId: input.resumeRunId } : {}) })
  }
  for (const { id, revision, code } of rejected) {
    const changed = await tx.agentQueuedRequest.updateMany({ where: { ...pendingInputs(scope), id, revision },
      data: { status: 'in_run_cancelled', error: code, revision: { increment: 1 } } })
    if (changed.count !== 1) throw new DataAccessError(409, 'LIVE_RUN_INPUT_CHANGED', '这条补充的接收状态已变更。')
  }
  return result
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
