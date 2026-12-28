import { isDeepStrictEqual } from 'node:util'
import type { Prisma } from '@prisma/client'
import { z } from 'zod'
import type { InkResult } from '../../../shared/contracts/ink-assistant.js'
import { MAIN_RUN_FILTER } from '../agent/main-run-filter.js'
import { orderBinding } from './author-queue.js'
import { visible } from './catalog-access.js'
import { waitingForAuthor } from './resume-points.js'
import type { Delivery, RecordEntry } from './store.js'
import type { StudioState } from './workspace.js'

type Db = Prisma.TransactionClient
type State = { state: StudioState; completed?: string }
const uuid = z.string().uuid()

export function boundResume(entry: RecordEntry | undefined, delivery: Delivery) {
  return !!entry && !entry.hidden && entry.turn.id === delivery.queueId && entry.scope === delivery.target.novelId &&
    isDeepStrictEqual(entry.delivery, delivery) && entry.approvedOrder === orderBinding(entry, delivery)
}

// Bootstrap and legacy runs can pause repeatedly under one run id. A
// subsequent manual continuation belongs to its own authorizing event.
async function evidence(db: Db, delivery: Delivery, runId: string): Promise<'changed' | 'pending' | 'valid'> {
  const { kind, sourceRunId, taskRootId, pauseEventId } = delivery.resume!
  if (kind === 'legacy') {
    if (sourceRunId !== runId || taskRootId !== null) return 'changed'
    const terminal = await db.agentRunEvent.findFirst({
      where: { runId, id: pauseEventId, type: { in: ['run.paused', 'run.finished'] } }, select: { seq: true },
    })
    if (!terminal) return 'changed'
    const start = await db.agentRunEvent.findFirst({ where: { runId, type: 'run.started', seq: { gt: terminal.seq } },
      orderBy: { seq: 'desc' }, select: { seq: true, payload: true } })
    if (!start) return 'pending'
    const marker = (start.payload as { authorContinue?: { eventId?: unknown; afterSeq?: unknown } } | null)?.authorContinue
    return marker?.eventId === pauseEventId && marker.afterSeq === start.seq - 1 ? 'valid' : 'changed'
  }
  if (!taskRootId) return 'changed'
  const bootstrap = kind === 'bootstrap'
  const event = await db.agentExecutionOutbox.findFirst({
    where: { taskRootId, runId, type: bootstrap ? 'execution.bootstrap.resumed' : 'run.resume.queued' },
    orderBy: { sequence: 'desc' }, select: { eventKey: true, payload: true },
  })
  if (!event?.payload || typeof event.payload !== 'object' || Array.isArray(event.payload)) return 'changed'
  if (bootstrap) return runId === sourceRunId && event.eventKey === 'bootstrap-resume:' + pauseEventId &&
    event.payload.pauseId === pauseEventId ? 'valid' : 'changed'
  return event.eventKey === 'resume:' + pauseEventId && event.payload.sourceRunId === sourceRunId &&
    event.payload.pauseEventId === pauseEventId && event.payload.runId === runId ? 'valid' : 'changed'
}

async function readState(db: Db, owner: string, delivery: Delivery): Promise<State> {
  const { queueId, resume, target: { novelId, sessionId } } = delivery
  if (!resume || !uuid.safeParse(queueId).success) return { state: 'attention' }
  const [row] = await db.$queryRaw<{ data: RecordEntry }[]>`
    SELECT t.data FROM ink_assistant_turns t JOIN ink_assistant_accounts a ON a.owner = t.owner
    WHERE t.owner = ${owner} AND t.id = ${queueId}::uuid AND a.data->>'epoch' = t.data->>'epoch'
      AND a.data->>'profile' IS NOT NULL
  `
  if (!boundResume(row?.data, delivery)) return { state: 'attention' }
  const receipt = row.data.resumeReceipt
  if (!receipt) return { state: 'pending' }
  if (receipt.queueId !== queueId || receipt.pauseEventId !== resume.pauseEventId || !receipt.runId) return { state: 'changed' }
  const run = await db.agentRun.findFirst({
    where: { ...MAIN_RUN_FILTER, id: receipt.runId, userId: owner, novelId, sessionId, taskRootId: resume.taskRootId,
      engine: 'loop', session: { ...visible(owner), novelId, spawnedFromSessionId: null } },
    select: { id: true, sessionId: true, status: true, taskRootId: true },
  })
  if (!run) return { state: 'attention' }
  const verified = await evidence(db, delivery, run.id)
  if (verified !== 'valid') return { state: verified }
  const waiting = await waitingForAuthor(db, owner, run)
  if (waiting) return { state: waiting }
  if (run.status === 'completed') return { state: 'done', completed: run.id }
  return { state: run.status === 'queued' || run.status === 'running' ? 'running' : 'attention' }
}

export async function inspectResume(db: Db, owner: string, delivery: Delivery): Promise<StudioState> {
  return (await readState(db, owner, delivery)).state
}

export async function resumeResult(db: Db, owner: string, delivery: Delivery): Promise<InkResult | null> {
  const { completed } = await readState(db, owner, delivery)
  if (!completed) return null
  const { finalCopy } = await import('./results.js')
  const last = await db.agentMessage.findFirst({
    where: { runId: completed, sessionId: delivery.target.sessionId, role: 'assistant',
      run: { userId: owner, status: 'completed', session: visible(owner) } },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], select: { parts: true },
  })
  const summary = finalCopy(last?.parts)
  return summary ? { summary } : null
}
