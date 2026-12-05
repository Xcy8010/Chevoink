import { z } from 'zod'
import { deviceChapterActions, type DeviceChapterWork } from '../../../shared/contracts/agent-device-chapter.js'
import { DataAccessError } from '../prisma.js'
import { activeChapterScope } from '../data/internal.js'
import { assertAgentManuscriptCurrent } from './manuscript-scope.js'
import { runtimeError, runtimeJsonHash } from './runtime-common.js'
import { withManuscriptRunLease, type RunLeaseToken } from './runtime-lease.js'
import { assertCurrentToolPolicy } from './runtime-operations.js'
import { readExecutionStateInTransaction } from './runtime-state.js'
import { assertWritingTarget } from './writing-scope.js'

const chapterInput = z.object({
  novelId: z.string(), chapterId: z.string(), expectedRevision: z.number().int().positive(),
  anchorProtocol: z.union([z.literal(1), z.literal(2)]).optional(),
  args: z.object({
    chapterId: z.string(), content: z.string().optional(),
    patches: z.array(z.object({ oldText: z.string(), newText: z.string() })).optional(),
    oldText: z.string().optional(), newText: z.string().optional(),
    start: z.number().int().optional(), end: z.number().int().optional(),
  }),
})

/** Read only the inputs of the already-admitted chapter effect. No user
 * supplied chapter ID or replacement can become part of this read. */
export function readDeviceChapterWork(lease: RunLeaseToken, operationId: string): Promise<DeviceChapterWork> {
  return withManuscriptRunLease(lease, async tx => {
    const { frame } = await readExecutionStateInTransaction(tx, lease.taskRootId)
    if (frame.state.pendingOperationId !== operationId) return runtimeError('RUNTIME_STATE_CONFLICT', '原章节执行位置已经改变。')
    const operation = await tx.agentOperation.findFirst({ where: {
      id: operationId, taskRootId: lease.taskRootId, kind: 'tool', status: 'prepared', action: { in: [...deviceChapterActions] },
    } })
    if (!operation || runtimeJsonHash(operation.inputSnapshot) !== operation.inputHash) {
      return runtimeError('RUNTIME_RECEIPT_INVALID', '原章节操作回执不存在或不匹配。')
    }
    const envelope = z.object({ input: chapterInput }).safeParse(operation.inputSnapshot)
    if (!envelope.success) return runtimeError('RUNTIME_RECEIPT_INVALID', '原章节操作缺少冻结的输入。')
    const { novelId, chapterId, expectedRevision, anchorProtocol, args } = envelope.data.input
    const root = await tx.agentTaskRoot.findUniqueOrThrow({ where: { id: lease.taskRootId }, select: { novelId: true, sessionId: true } })
    if (args.chapterId !== chapterId || novelId !== root.novelId) return runtimeError('RUNTIME_SCOPE_MISMATCH', '章节输入与原任务不匹配。')
    const subject = { userId: lease.userId, runId: lease.runId, novelId, sessionId: root.sessionId }
    const effect: DeviceChapterWork['effect'] = operation.action === 'chapter_write' ? 'replace' : operation.action === 'chapter_append' ? 'append' : 'range'
    await assertAgentManuscriptCurrent(tx, subject)
    const request = { operationId, inputHash: operation.inputHash, effect, anchorProtocol: anchorProtocol ?? 1 }
    try {
      await assertCurrentToolPolicy(tx, lease, operation)
      await assertWritingTarget(tx, subject, { chapterId, effect })
    } catch (error) {
      if (!(error instanceof DataAccessError) || !['RUNTIME_EFFECT_NOT_AUTHORIZED', 'AUTHOR_CHAPTER_SCOPE',
        'AUTHOR_SELECTION_SCOPE', 'AUTHOR_SELECTION_STALE', 'AUTHOR_LOCAL_SCOPE', 'AUTHOR_LOCAL_STALE',
        'TASK_SCOPE_REQUIRED', 'SCOPE_NEEDS_INPUT'].includes(error.code)) throw error
      // Feed the original operation back through its usual commit or pause
      // path without sending the manuscript when current scope refuses it.
      return { ...request, before: null, args: {} }
    }
    const row = await tx.chapter.findFirst({
      where: { id: chapterId, ...activeChapterScope(novelId), authorId: lease.userId, revision: expectedRevision },
      select: { content: true },
    })
    return { ...request, before: row?.content ?? null, args: row ? args : {} }
  })
}
