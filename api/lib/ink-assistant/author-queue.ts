import type { Prisma, PrismaClient } from '@prisma/client'
import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import type { Delivery, RecordEntry } from './store.js'
import { queuePayload, type Status } from './workspace.js'
import { readCreditResetCardCommand } from '../../../shared/credit-reset-card-command.js'

// Bind the original HTTP turn and the ordered fields of the server-parsed
// work request. Chat keeps its original wording, including vocatives and
// clarifications. JSONB object key order must not affect this binding.
export function orderBinding(entry: RecordEntry, delivery: Delivery) {
  const { queueId, target, prompt, sender, mode, query } = delivery
  return createHash('sha256').update(JSON.stringify([
    entry.epoch, entry.turn.id, entry.fingerprint, entry.turn.message, entry.targetFrom,
    queueId, target.novelId, target.sessionId, target.novelTitle, target.title, prompt, sender, mode, query,
  ])).digest('hex')
}

// Only start() records an authorized work request. Neither a model output,
// an activity nor the queue payload can supply the binding.
export function matchesAuthor(entry: RecordEntry | null, delivery: Delivery) {
  return !!entry?.turn.message?.trim() && entry.phase === 'pending' && !entry.hidden &&
    entry.scope === delivery.target.novelId && isDeepStrictEqual(entry.delivery, delivery) &&
    entry.approvedOrder === orderBinding(entry, delivery) &&
    readCreditResetCardCommand(delivery.prompt) !== 'use'
}

// A normal enqueueRequest(..., 'http') may divert into live steering,
// an approval or goal activation. A non-author request cannot use public
// research. Admit just this independent owner draft to the existing queue,
// under its normal locks, without either form of implicit consent.
export async function admitAuthorDraft(db: PrismaClient, owner: string, request: string, delivery: Delivery): Promise<Status> {
  const { withUserRunLock } = await import('../agent/run-lock.js')
  const { lockNovelActiveScope } = await import('../data/novel-write-lock.js')
  const { assertStudioAccountAccess } = await import('../account-access.js')
  const { assertGovernanceAllowed } = await import('../governance-access.js')
  const { startAgentLoopRunSchema } = await import('../../../shared/contracts/index.js')
  const { goalActivationObjective, isCurrentTaskGoalConsent, withHumanAdmission } = await import('../agent/goal-activation-authority.js')
  const draft = startAgentLoopRunSchema.parse(queuePayload(delivery))
  const { novelId, sessionId } = delivery.target
  if (goalActivationObjective(draft.prompt) || isCurrentTaskGoalConsent(draft.prompt)) return 'attention'
  return withUserRunLock(owner, () => db.$transaction(async tx => {
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${'agent-admission:' + owner}, 0))::text`
    await lockNovelActiveScope(tx, novelId)
    await assertGovernanceAllowed(owner, 'agent', tx)
    await assertStudioAccountAccess(owner, undefined, tx)
    const session = await tx.agentSession.findFirst({
      where: { id: sessionId, userId: owner, novelId, status: 'active', spawnedFromRunId: null,
        novel: { authorId: owner, status: { not: 'archived' } } }, select: { id: true },
    })
    if (!session || await tx.agentGoal.count({ where: { sessionId, userId: owner,
      status: { notIn: ['completed', 'cancelled'] } } })) return 'attention'
    const [command] = await tx.$queryRaw<{ data: RecordEntry }[]>`
      SELECT data FROM ink_assistant_turns WHERE owner = ${owner} AND id = ${request}::uuid FOR UPDATE
    `
    if (command?.data.turn.id !== request || !matchesAuthor(command.data, delivery)) return 'attention'
    const count = await tx.agentQueuedRequest.count({ where: { userId: owner, status: { in: ['pending', 'held'] } } })
    if (count >= 50) return 'attention'
    const payload = { ...withHumanAdmission(draft), inkOrigin: { version: 1, name: delivery.sender } }
    await tx.agentQueuedRequest.create({ data: { id: delivery.queueId, userId: owner, sessionId, payload: payload as Prisma.InputJsonValue } })
    return 'queued'
  }))
}
