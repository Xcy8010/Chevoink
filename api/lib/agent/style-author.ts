import { z } from 'zod'
import { originalPrompt } from './original-request.js'
import { readLatestOwnedQuestionAnswer } from './runtime-question.js'
import { readExecutionFrame } from './runtime-state.js'
import { runtimeError, runtimeJsonHash, type RuntimeTx } from './runtime-common.js'
import type { ToolExecutionCursor } from './runtime-tool-cursor.js'
import type { RunLeaseToken } from './runtime-lease.js'
import { localStyleSelection, selectedStyleAnswer, styleReceipt, styleSelectionTurn, type StyleSelection } from './style-selection.js'

// Resolve the exact original source from verified frames or committed effects.
// A provider's arbitrary ask_user labels and IDs cannot produce this lineage.
export async function verifyStyleTurn(tx: RuntimeTx, rootId: string, turn: unknown, selection: StyleSelection) {
  const { sourceId, candidate, answerOperationId } = selection
  const invalid = () => runtimeError('RUNTIME_RECEIPT_INVALID', '文笔选择与原始请求或作者回答不一致。')
  if (runtimeJsonHash(localStyleSelection(turn) ?? {}) !== runtimeJsonHash(selection)
    || runtimeJsonHash(turn) !== runtimeJsonHash(styleSelectionTurn(selection))) return invalid()
  const expected = { sourceId, candidate }
  const question = styleSelectionTurn(expected)
  const matchesQuestion = (message: unknown) => runtimeJsonHash(message) === runtimeJsonHash(question)
    && runtimeJsonHash(localStyleSelection(message) ?? {}) === runtimeJsonHash(expected)
  if (candidate.version) {
    const first = await readExecutionFrame(tx, rootId, 0)
    if (first.originRunId !== sourceId || !matchesQuestion(first.state.messages.at(-1))) return invalid()
  } else {
    const op = await tx.agentOperation.findFirst({ where: { id: sourceId, taskRootId: rootId, kind: 'tool', action: 'style_create',
      status: 'succeeded' }, include: { effectReceipt: true } })
    const receipt = op?.effectReceipt
    if (!op || !receipt || runtimeJsonHash(op.inputSnapshot) !== op.inputHash || runtimeJsonHash(receipt.result) !== receipt.resultHash
      || runtimeJsonHash(styleReceipt.parse(receipt.result).toolResult.styleCandidate) !== runtimeJsonHash(candidate)) return invalid()
  }
  if (!answerOperationId) return
  const answer = await tx.agentOperation.findFirst({ where: { id: answerOperationId, taskRootId: rootId, kind: 'tool',
    action: 'ask_user', status: 'succeeded' }, include: { effectReceipt: true } })
  const receipt = answer?.effectReceipt
  const data = z.object({ input: z.object({ callId: z.string(), normalization: z.object({
    sourceRevision: z.number().int(), sourceSnapshotHash: z.string(),
  }) }) }).safeParse(answer?.inputSnapshot).data?.input
  const display = z.object({ toolResult: z.object({ display: z.object({ kind: z.literal('question'), answer: z.string() }) }) })
    .safeParse(receipt?.result).data?.toolResult.display
  if (!answer || !receipt || !data || data.callId !== question.toolCalls[0].id || runtimeJsonHash(answer.inputSnapshot) !== answer.inputHash
    || runtimeJsonHash(receipt.result) !== receipt.resultHash || !selectedStyleAnswer(candidate, display?.answer)) return invalid()
  const source = await readExecutionFrame(tx, rootId, data.normalization.sourceRevision)
  if (source.snapshotHash !== data.normalization.sourceSnapshotHash || !matchesQuestion(source.state.messages.at(-1))) return invalid()
}

export async function readStyleAuthor(tx: RuntimeTx, lease: RunLeaseToken, cursor: ToolExecutionCursor, action: string, request: unknown) {
  const rootId = lease.taskRootId
  const frame = await readExecutionFrame(tx, rootId, cursor.expectedRevision)
  if (frame.snapshotHash !== cursor.expectedHash || lease.parent) return runtimeError('RUNTIME_SCOPE_MISMATCH', '文笔操作缺少原作者任务。')
  const turn = frame.state.messages.at(-1)
  if (action === 'style_apply') {
    const selection = localStyleSelection(turn)
    if (!selection?.answerOperationId) return { rootId, texts: [] }
    await verifyStyleTurn(tx, rootId, turn, selection)
    return { rootId, texts: [], selection, answer: await readLatestOwnedQuestionAnswer(tx, lease) }
  }
  const texts = [originalPrompt(request) ?? '']
  const ids = frame.state.messages.flatMap(m => m.role === 'user' && m.historySourceId?.startsWith('live-') ? [m.historySourceId] : [])
  if (ids.length) {
    const live = await tx.agentMessage.findMany({ where: { id: { in: ids }, role: 'user', run: { taskRootId: rootId, userId: lease.userId } },
      select: { parts: true } })
    for (const message of live) texts.push(originalPrompt(message.parts) ?? '')
  }
  const answers = await tx.agentExecutionOutbox.findMany({ where: { taskRootId: rootId, type: 'question.answered',
    operation: { action: 'ask_user', status: 'succeeded' } }, select: { payload: true } })
  for (const { payload } of answers) {
    const data = z.object({ userId: z.literal(lease.userId), answer: z.string().optional(), answers: z.array(z.string()).optional() }).safeParse(payload)
    if (data.success) texts.push(...(data.data.answers ?? [data.data.answer ?? '']))
  }
  return { rootId, texts }
}
