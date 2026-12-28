import { Prisma, type AgentRun } from '@prisma/client'
import type { InkTarget } from '../../../shared/contracts/ink-assistant.js'
import { hasAuthorEnded } from '../agent/completion-guard.js'
import { MAIN_RUN_FILTER } from '../agent/main-run-filter.js'
import { owned, visible } from './catalog-access.js'
import { outstanding } from './workspace.js'

type Db = Prisma.TransactionClient
export type ResumePoint = {
  kind: 'durable' | 'bootstrap' | 'legacy'
  sourceRunId: string
  taskRootId: string | null
  pauseEventId: string
}
type Candidate = ResumePoint | 'running' | 'queued' | 'completed' | 'ended' | 'question' | 'approval' | 'attention' | 'missing'

export async function waitingForAuthor(db: Db, owner: string, run: Pick<AgentRun, 'id' | 'sessionId' | 'taskRootId' | 'status'>,
  openOffers?: ReadonlySet<string>) {
  if (run.taskRootId) {
    if (run.status === 'completed') {
      // Most completed runs have no follow-up. Avoid loading the entire execution
      // reader inside a short status transaction unless an offer is still open.
      if (!(openOffers ?? await pendingSetupRuns(db, [run.id])).has(run.id)) return
      const { readPendingCompletedQuestion } = await import('../agent/runtime-question-followup.js')
      const question = await readPendingCompletedQuestion(db, { userId: owner, sessionId: run.sessionId, runId: run.id })
      if (question) return { kind: 'question' as const, key: question.requestId }
    } else {
      const open = await outstanding(db, run.id, run.taskRootId)
      if (open) return open
    }
  }
  if (run.status === 'awaiting_approval') return { kind: 'approval' as const, key: run.id }
}

// A session list needs only one indexed lookup to exclude ordinary completions.
// An open offer still requires the native receipt and ownership checks above.
export async function pendingSetupRuns(db: Db, completed: string[]) {
  if (!completed.length) return new Set<string>()
  const rows = await db.$queryRaw<{ id: string }[]>`
    SELECT q.run_id AS id FROM agent_execution_outbox q
    WHERE q.event_key IN (${Prisma.join(completed.map(id => 'question-followup:' + id))})
      AND NOT EXISTS (
        SELECT 1 FROM agent_execution_outbox d WHERE d.event_key = 'question-followup-decision:' || q.id
      )
  `
  return new Set(rows.map(row => row.id))
}

// Consult only the last visible main run. In particular, a finished task,
// a manual stop or a pending question must never uncover an older failure.
export async function resumeCandidate(db: Db, owner: string, target: InkTarget): Promise<Candidate> {
  const { sessionId, novelId, title, novelTitle } = target
  const session = await db.agentSession.findFirst({
    where: { ...visible(owner), id: sessionId, novelId, title, spawnedFromSessionId: null, novel: { ...owned(owner), title: novelTitle } },
    select: { goals: { where: { status: { notIn: ['completed', 'cancelled'] } }, take: 1, select: { id: true } } },
  })
  if (!session) return 'missing'
  const run = await db.agentRun.findFirst({
    where: { ...MAIN_RUN_FILTER, userId: owner, sessionId, novelId },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: { id: true, status: true, sessionId: true, engine: true, usage: true, runtimeProtocolVersion: true, taskRootId: true,
      taskRoot: { select: { userId: true, novelId: true, sessionId: true, status: true, protocolVersion: true } },
      goalExecution: { select: { id: true } }, scheduleRuns: { take: 1, select: { id: true } }, incomingChildGrant: { select: { kind: true } } },
  })
  if (run) {
    if (hasAuthorEnded(run.usage) || run.status === 'cancelled') return 'ended'
    if (run.taskRootId && (!run.taskRoot || run.taskRoot.userId !== owner || run.taskRoot.sessionId !== sessionId ||
      run.taskRoot.novelId !== novelId || run.taskRoot.protocolVersion !== 1)) return 'attention'
    const waiting = await waitingForAuthor(db, owner, run)
    if (waiting) return waiting.kind
    if (run.status === 'queued' || run.status === 'running') return run.status
  }
  // An ordinary request waits for this very checkpoint to finish. Restoring
  // the checkpoint must neither dispatch it nor mistake it for a continuation.
  // Manual steering and task-bound consent remain decisions for the session.
  const stopped = run?.status === 'paused' || run?.status === 'failed'
  const waiting = await db.agentQueuedRequest.findFirst({
    where: { sessionId, userId: owner, status: { in: ['pending', 'held'] },
      ...(stopped && { OR: [
        { priority: { gt: 0 } },
        { payload: { path: ['goalConsent'], not: Prisma.AnyNull } },
        { payload: { path: ['configurationConsent'], not: Prisma.AnyNull } },
      ] }) },
    orderBy: [{ priority: 'desc' }, { sequence: 'asc' }], select: { status: true },
  })
  if (waiting) return waiting.status === 'pending' ? 'queued' : 'attention'
  if (!run) return 'missing'
  if (run.status === 'completed') return 'completed'
  if (run.engine !== 'loop' || session.goals.length || run.goalExecution || run.scheduleRuns.length || run.incomingChildGrant ||
    !['paused', 'failed'].includes(run.status)) return 'attention'

  const { id: sourceRunId, taskRootId } = run
  if (!taskRootId && run.runtimeProtocolVersion === 0) {
    const terminal = await db.agentRunEvent.findFirst({
      where: { runId: sourceRunId, type: { in: ['run.started', 'run.paused', 'run.finished'] } },
      orderBy: { seq: 'desc' }, select: { id: true, type: true, payload: true },
    })
    if (!terminal || (run.status === 'paused' ? terminal.type !== 'run.paused' :
      terminal.type !== 'run.finished' || (terminal.payload as { status?: unknown } | null)?.status !== 'failed')) return 'attention'
    return { kind: 'legacy', sourceRunId, taskRootId, pauseEventId: terminal.id }
  }
  if (!taskRootId || run.runtimeProtocolVersion !== 1 || run.status !== 'paused' || run.taskRoot?.status !== 'paused') return 'attention'
  const { isRetryTurnDeleted } = await import('../agent/task-lineage.js')
  if (await isRetryTurnDeleted(db, run)) return 'attention'
  const head = await db.agentExecutionState.findUnique({ where: { taskRootId }, select: { taskRootId: true } })
  const pause = await db.agentExecutionOutbox.findFirst({
    where: { taskRootId, ...(head ? { type: 'run.paused' } : { runId: sourceRunId, type: { in: ['execution.bootstrap.paused', 'run.paused'] } }) },
    orderBy: { sequence: 'desc' }, select: { id: true, type: true, eventKey: true, payload: true },
  })
  if (!pause) return 'attention'
  const ids = (pause.payload as { runIds?: unknown } | null)?.runIds
  if (pause.type === 'run.paused' ? pause.eventKey !== 'pause:' + pause.id || !Array.isArray(ids) || !ids.includes(sourceRunId) :
    pause.eventKey !== 'bootstrap-pause:' + pause.id) return 'attention'
  return { kind: head ? 'durable' : 'bootstrap', sourceRunId, taskRootId, pauseEventId: pause.id }
}
