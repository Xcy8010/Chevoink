import { writingRefs } from './studio-tools.js'
import type { Prisma, PrismaClient } from '@prisma/client'
import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import type { Delivery, RecordEntry } from './store.js'
import { addressedText, requestsWritingAttachments } from '../../../shared/ink-work-intent.js'
import { verifyWritingAttachments, writingAttachmentKey } from './writing-attachments.js'
import { newSessionTitle, ownsDraft, queuePayload, supplementTarget, type Status } from './workspace.js'
import { owned, visible } from './catalog-access.js'
import { authorizedInstruction, sensitiveOrder } from './work-orders.js'
import { isPlainRunContinuation } from '../../../shared/contracts/agent-queue.js'
import { readCreditResetCardCommand } from '../../../shared/credit-reset-card-command.js'

// Bind the original HTTP turn and the ordered fields of the server-parsed
// work request. Chat keeps its original wording, including vocatives and
// clarifications. JSONB object key order must not affect this binding.
export function orderBinding(entry: RecordEntry, delivery: Delivery) {
  const { queueId, target, prompt, sender, mode, query } = delivery
  return createHash('sha256').update(JSON.stringify([
    entry.epoch, entry.turn.id, entry.fingerprint, entry.turn.message, entry.targetFrom,
    queueId, target.novelId, target.sessionId, target.novelTitle, target.title, prompt, sender, mode, query,
    ...(delivery.protocol ? ['ink', delivery.protocol, delivery.initialize, delivery.execution] : []),
    ...(entry.confirmedAction ? ['confirmed', entry.confirmedAction.source, entry.confirmedAction.instruction] : []),
    ...(delivery.initializeTitle ? ['title', delivery.initializeTitle] : []),
    ...(delivery.contextRefs ? ['refs', delivery.contextRefs.map(r => [r.kind, r.id, r.offset, r.novelId, r.version, r.start, r.end])] : []),
    ...(delivery.attachments ? ['attachments', writingAttachmentKey(delivery.attachments)] : []),
    ...(delivery.resume ? [delivery.resume.kind, delivery.resume.sourceRunId, delivery.resume.taskRootId, delivery.resume.pauseEventId] : []),
    // Keep existing pending independent orders valid across a deployment.
    ...(delivery.newSession !== undefined || delivery.targetRunId !== undefined ? [delivery.newSession, delivery.targetRunId] : []),
  ])).digest('hex')
}

// Only start() records an authorized work request. Neither a model output,
// an activity nor the queue payload can supply the binding.
export function matchesAuthor(entry: RecordEntry | null, delivery: Delivery) {
  const prompt = entry?.confirmedAction?.instruction ?? entry?.turn.message
  if (entry?.confirmedAction && delivery.mode === 'delegate' && delivery.prompt !== prompt) return false
  if (delivery.attachments && (!delivery.attachments.length || delivery.protocol !== 1 || delivery.mode !== 'delegate' ||
      delivery.targetRunId || delivery.resume || delivery.query || entry?.targetFrom || delivery.prompt !== prompt ||
      !entry?.confirmedAction && !requestsWritingAttachments(addressedText(delivery.prompt, delivery.sender)))) return false
  if (delivery.initialize && (delivery.protocol !== 1 || !delivery.newSession || delivery.execution ||
      delivery.prompt !== prompt || entry?.targetFrom || !z.uuid().safeParse(delivery.target.novelId).success)) return false
  if (delivery.execution && (delivery.protocol !== 1 || delivery.targetRunId || delivery.mode !== 'delegate')) return false
  if (delivery.resume && (delivery.newSession !== undefined || delivery.targetRunId !== undefined || delivery.mode !== 'delegate' ||
      delivery.query !== undefined || !delivery.sender.trim() || delivery.execution || !entry?.targetFrom && prompt !== delivery.prompt)) return false
  if (delivery.newSession !== undefined || delivery.targetRunId !== undefined) {
    if (delivery.mode !== 'delegate' || delivery.query !== undefined || !delivery.sender.trim() ||
      sensitiveOrder(delivery.prompt) || isPlainRunContinuation(delivery)) return false
    if (delivery.newSession !== undefined) {
      if (delivery.newSession !== true || delivery.targetRunId !== undefined ||
        !z.string().uuid().safeParse(delivery.target.sessionId).success ||
        newSessionTitle(delivery.target.title) !== delivery.target.title) return false
    } else if (!delivery.targetRunId || delivery.targetRunId.trim() !== delivery.targetRunId || delivery.targetRunId.length > 64) return false
  }
  return !!entry && !!prompt?.trim() && entry.phase === 'pending' && !entry.hidden &&
    entry.scope === delivery.target.novelId && isDeepStrictEqual(entry.delivery, delivery) &&
    entry.approvedOrder === orderBinding(entry, delivery) &&
    readCreditResetCardCommand(delivery.prompt) !== 'use'
}

async function confirmedSource(tx: Prisma.TransactionClient, owner: string, entry: RecordEntry, delivery: Delivery) {
  const grant = entry.confirmedAction
  if (!grant) return false
  const [row] = await tx.$queryRaw<{ data: RecordEntry }[]>`
    SELECT data FROM ink_assistant_turns WHERE owner = ${owner} AND id = ${grant.source}::uuid FOR UPDATE
  `
  const source = row?.data
  const action = source?.actionOffer?.action
  const instruction = action?.kind === 'submit' ? action.instructionSource : undefined
  if (instruction && (source?.targetFrom !== instruction || source.actionSource)) return false
  const id = instruction ?? source?.actionSource
  const origin = id ? (await tx.$queryRaw<{ data: RecordEntry }[]>`
    SELECT data FROM ink_assistant_turns WHERE owner = ${owner} AND id = ${id}::uuid FOR UPDATE
  `)[0]?.data : source
  if (!source || source.turn.id !== grant.source || source.hidden || source.epoch !== entry.epoch ||
      source.version !== entry.version || source.phase !== 'done' || source.actionConsumedBy !== entry.turn.id ||
      !origin?.turn.message || origin.turn.id !== (id ?? grant.source) || origin.hidden ||
      origin.phase !== 'done' || origin.version !== source.version || origin.epoch !== entry.epoch ||
      action?.kind !== 'submit' || !source.actionOffer || source.actionOffer.deadline <= Date.parse(entry.turn.at)) return false
  if (delivery.mode === 'delegate' && !isDeepStrictEqual(delivery.contextRefs ?? [],
    writingRefs(origin, delivery.target.novelId, delivery.prompt))) return false
  if (delivery.mode === 'delegate' ? !authorizedInstruction(origin.turn.message, grant.instruction, origin, 'delegate')
    : origin.turn.message !== grant.instruction) return false
  if (instruction) {
    const card = origin.turn.reply.component
    const question = origin.targetQuestion
    if (origin.actionConsumedBy !== source.turn.id || !question ||
        (question.kind === 'search' ? delivery.mode !== 'search' || question.query !== delivery.query
          : delivery.mode !== 'delegate' || question.text !== delivery.prompt || !!question.resume !== !!delivery.resume ||
            question.execution !== delivery.execution) || card?.kind !== 'target' ||
        !card.options.some(candidate => isDeepStrictEqual(candidate, delivery.target))) return false
  }
  return isDeepStrictEqual(delivery, action.delivery.resume ? { ...action.delivery, queueId: entry.turn.id } : action.delivery)
}

// Choosing among identically titled sessions is a continuation of the
// original question. Revalidate the prompt and the actual option under lock.
export async function verifyResumeSource(tx: Prisma.TransactionClient, owner: string, entry: RecordEntry, delivery: Delivery) {
  if (!delivery.resume || delivery.queueId !== entry.turn.id || !matchesAuthor(entry, delivery)) return false
  if (entry.confirmedAction) return confirmedSource(tx, owner, entry, delivery)
  if (!entry.targetFrom) return entry.turn.message === delivery.prompt
  async function readSource(id: string) {
    const [row] = await tx.$queryRaw<{ data: RecordEntry }[]>`
      SELECT data FROM ink_assistant_turns WHERE owner = ${owner} AND id = ${id}::uuid FOR UPDATE
    `
    const source = row?.data
    if (!source || source.turn.id !== id || source.hidden || source.epoch !== entry.epoch ||
        source.version !== entry.version || source.phase !== 'done') return
    const elapsed = Date.parse(entry.turn.at) - Date.parse(source.turn.at)
    if (elapsed >= 0 && elapsed <= 600000) return source
  }
  const from = await readSource(entry.targetFrom)
  if (from?.resumeOffer) {
    return from.turn.reply.component?.kind === 'session' && entry.turn.message === delivery.prompt &&
      isDeepStrictEqual(from.resumeOffer.point, delivery.resume) && isDeepStrictEqual(from.resumeOffer.target, delivery.target)
  }
  const order = from?.targetQuestion
  if (!from || order?.kind !== 'delegate' || !order.resume || order.inspectOnly || order.text !== delivery.prompt) return false
  function includesTarget(row: RecordEntry) {
    const card = row.turn.reply.component
    return card?.kind === 'target' && card.options.some(t => isDeepStrictEqual(t, delivery.target))
  }
  if (!includesTarget(from)) return false
  if (!from.targetFrom) return from.turn.message === delivery.prompt
  // A second picker is only a narrowed view of the original ordered options.
  // Both messages must still exist, with the same selected target and intent.
  const original = await readSource(from.targetFrom)
  return !!original && !original.targetFrom && original.turn.message === delivery.prompt &&
    isDeepStrictEqual(original.targetQuestion, order) && includesTarget(original)
}

// A normal enqueueRequest(..., 'http') may divert into live steering,
// an approval or goal activation. Bind the destination before admission.
// A live message never falls back to starting another task.
export async function admitAuthorDraft(db: PrismaClient, owner: string, request: string, delivery: Delivery): Promise<Status> {
  if (delivery.resume) return 'uncreated'
  const { withUserRunLock } = await import('../agent/run-lock.js')
  const { lockNovelActiveScope } = await import('../data/novel-write-lock.js')
  const { assertStudioAccountAccess } = await import('../account-access.js')
  const { assertGovernanceAllowed } = await import('../governance-access.js')
  const { startAgentLoopRunSchema } = await import('../../../shared/contracts/index.js')
  const { goalActivationObjective, isCurrentTaskGoalConsent, withHumanAdmission } = await import('../agent/goal-activation-authority.js')
  const draft = startAgentLoopRunSchema.parse(queuePayload(delivery))
  const { novelId, sessionId, title, novelTitle } = delivery.target
  const rejected = delivery.newSession ? 'uncreated' : 'attention'
  if (goalActivationObjective(draft.prompt) || isCurrentTaskGoalConsent(draft.prompt)) return rejected
  const live = delivery.targetRunId ? await import('../agent/request-queue.js') : null
  const status = await withUserRunLock(owner, () => db.$transaction(async tx => {
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${'agent-admission:' + owner}, 0))::text`
    if (!delivery.initialize) await lockNovelActiveScope(tx, novelId)
    await assertGovernanceAllowed(owner, 'agent', tx)
    await assertStudioAccountAccess(owner, undefined, tx)
    const [command] = await tx.$queryRaw<{ data: RecordEntry }[]>`
      SELECT data FROM ink_assistant_turns WHERE owner = ${owner} AND id = ${request}::uuid FOR UPDATE
    `
    if (command?.data.turn.id !== request || !matchesAuthor(command.data, delivery)) return rejected
    if (command.data.confirmedAction && !await confirmedSource(tx, owner, command.data, delivery)) return rejected
    const prior = await tx.agentQueuedRequest.findUnique({ where: { id: delivery.queueId },
      select: { userId: true, sessionId: true, payload: true } })
    if (prior) return prior.userId === owner && prior.sessionId === sessionId && ownsDraft(prior.payload, delivery)
      ? 'queued' as const : rejected
    if (delivery.contextRefs?.length) {
      if (!command.data.confirmedAction || delivery.targetRunId || delivery.initialize) return rejected
      const { checkedAgentRefs } = await import('../agent/context-refs.js')
      if (!await checkedAgentRefs(owner, draft, tx)) return rejected
    }
    if (delivery.attachments) {
      if (!delivery.newSession && (await tx.agentQueuedRequest.findFirst({ where: { userId: owner, sessionId,
        status: { in: ['pending', 'held'] } }, select: { id: true } }) ||
        await tx.agentRun.findFirst({ where: { userId: owner, sessionId, status: { in: ['queued', 'running', 'awaiting_approval'] } },
          select: { id: true } }))) return rejected
      if (!await verifyWritingAttachments(tx, owner, delivery.attachments)) return rejected
    }
    if (delivery.newSession) {
      const book = delivery.initialize || await tx.novel.findFirst({ where: { ...owned(owner), id: novelId, title: novelTitle }, select: { id: true } })
      if (!book || await tx.agentSession.findUnique({ where: { id: sessionId }, select: { id: true } })) return rejected
    } else {
      const session = await tx.agentSession.findFirst({
        where: { ...visible(owner), id: sessionId, novelId, spawnedFromSessionId: null, title,
          novel: { ...owned(owner), title: novelTitle }, goals: { none: { status: { notIn: ['completed', 'cancelled'] } } } },
        select: { id: true },
      })
      if (!session) return rejected
    }
    if (live && delivery.targetRunId) {
      const runId = await supplementTarget(tx, owner, delivery.target, delivery.targetRunId)
      if (!runId) return rejected
      await live.addInkSupplement(tx, owner, delivery.queueId, runId, delivery.sender, draft)
      return 'appended' as const
    }
    const count = await tx.agentQueuedRequest.count({ where: { userId: owner, status: { in: ['pending', 'held'] } } })
    if (count >= 50) return rejected
    if (delivery.newSession) {
      if (delivery.initialize) {
        const { initializePrivateNovel } = await import('./writing-admission.js')
        if (!await initializePrivateNovel(tx, owner, delivery, !!command.data.confirmedAction)) return rejected
      }
      // A failed insert below rolls back both rows, including the empty window.
      await tx.agentSession.create({ data: { id: sessionId, userId: owner, novelId, title, status: 'active' } })
    }
    const payload = { ...withHumanAdmission(draft), inkOrigin: { version: 1, name: delivery.sender,
      ...(delivery.newSession && { newSession: true }) } }
    await tx.agentQueuedRequest.create({ data: { id: delivery.queueId, userId: owner, sessionId, payload: payload as Prisma.InputJsonValue } })
    return 'queued' as const
  }))
  if (status !== 'appended') return status
  const { wakeAgentWait } = await import('../agent/runtime-wait.js')
  wakeAgentWait(delivery.targetRunId!)
  return 'queued'
}
