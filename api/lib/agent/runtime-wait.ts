import { deliveryTarget } from './live-run-input.js'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { getHeapStatistics } from 'node:v8'
import type { Prisma } from '@prisma/client'
import { withRunLease, type RunLeaseToken } from './runtime-lease.js'
import { chapterPreviewLifetimeMs, chapterPreviewType, type ChapterSnapshot } from './chapter-preview.js'

export type AgentWait = 'model' | 'server'
const reasons = new Set<AgentWait>(['model', 'server'])
const waking = new Map<string, AbortController>()

// Only wake after the message transaction commits. A different API process
// observes the same message via the scoped queue read below.
export function wakeAgentWait(runId: string) {
  waking.get(runId)?.abort()
}

export function retryDelay(count: number, retryAfter = 0, random = Math.random()) {
  const base = [2000, 5000, 10000, 20000][count] ?? 30000 + Math.floor(random * 30000)
  return Math.max(base, retryAfter)
}

export function serverUnderPressure(available = process.availableMemory(), heap = getHeapStatistics()) {
  const mib = 1024 * 1024
  return available < 128 * mib || heap.heap_size_limit - heap.used_heap_size < 64 * mib
}

type Reader = Pick<Prisma.TransactionClient, 'agentExecutionOutbox' | 'agentRunLease'>
export async function readAgentWait(db: Reader, runId: string,
  viewer?: { userId: string; receive: (id: string, snapshot: ChapterSnapshot) => void }): Promise<AgentWait | null> {
  // Reuse the transport-state poll. The snapshot is not eligible for journal
  // projection and never changes the cursor or the writer's wait state.
  const row = await db.agentExecutionOutbox.findFirst({ where: { runId, type: viewer ? { in: ['agent.wait', chapterPreviewType] } : 'agent.wait' },
    orderBy: { sequence: 'desc' }, select: { id: true, type: true, payload: true, operationId: true, publishedAt: true } })
  if (row?.type === chapterPreviewType && viewer) {
    const snapshot = row.payload as unknown as ChapterSnapshot & { epoch: string }
    const current = snapshot?.draft?.kind === 'chapter' && typeof snapshot.draft.content === 'string'
      && row.operationId && row.publishedAt && Date.now() - row.publishedAt.getTime() < chapterPreviewLifetimeMs
      && await db.agentRunLease.findFirst({ where: { runId, enabled: true, expiresAt: { gt: new Date() },
        run: { userId: viewer.userId, status: 'running', taskRoot: { status: 'active', operations: { some: {
          id: row.operationId, status: 'dispatched', attempts: { some: { runId, status: 'dispatched' } },
        } } } } }, select: { epoch: true } })
    if (current && String(current.epoch) === snapshot.epoch) {
      viewer.receive(row.id, snapshot)
      return null
    }
    return readAgentWait(db, runId)
  }
  const ticket = row?.payload as { reason?: AgentWait; epoch?: string } | null
  if (!ticket?.reason || !reasons.has(ticket.reason) || !ticket.epoch) return null
  const lease = await db.agentRunLease.findUnique({ where: { runId }, select: { epoch: true, enabled: true, expiresAt: true } })
  if (!lease?.enabled || !lease.expiresAt || lease.expiresAt.getTime() <= Date.now() || String(lease.epoch) !== ticket.epoch) return null
  return ticket.reason
}

export async function publishWait(lease: RunLeaseToken, reason: AgentWait | null, resource?: string) {
  await withRunLease(lease, async tx => {
    if (!resource && await readAgentWait(tx, lease.runId) === reason) return
    const id = randomUUID()
    await tx.agentExecutionOutbox.create({ data: { id, type: 'agent.wait', eventKey: 'wait:' + id,
      taskRootId: lease.taskRootId, runId: lease.runId,
      payload: { reason, epoch: String(lease.epoch), ...(resource ? { resource } : {}) } } })
  })
}

// No provider connection or SQL transaction is kept open between polls.
export async function waitForAgent(lease: RunLeaseToken, signal: AbortSignal, ms: number,
  reason: AgentWait | null, interruptible = true, observed?: Set<string>) {
  signal.throwIfAborted()
  const wake = new AbortController()
  if (interruptible) waking.set(lease.runId, wake)
  const cancel = AbortSignal.any([signal, wake.signal])
  try {
    if (reason) await publishWait(lease, reason)
    for (let left = ms; left > 0;) {
      signal.throwIfAborted()
      const pending = interruptible && await withRunLease(lease, tx => tx.agentQueuedRequest.findFirst({
        where: { userId: lease.userId, runId: null, status: 'in_run', ...deliveryTarget(lease.runId) },
        orderBy: { sequence: 'desc' }, select: { id: true },
      }))
      if (pending && !observed?.has(pending.id)) {
        observed?.add(pending.id)
        return true
      }
      if (wake.signal.aborted) return true
      const chunk = Math.min(left, interruptible ? 1500 : 5000)
      await delay(chunk, undefined, { signal: cancel }).catch(error => {
        if (!wake.signal.aborted) throw error
      })
      signal.throwIfAborted()
      if (wake.signal.aborted) return true
      left -= chunk
    }
    return false
  } finally {
    if (waking.get(lease.runId) === wake) waking.delete(lease.runId)
    if (reason && !signal.aborted) await publishWait(lease, null)
  }
}

export async function reportPersistentWait(lease: RunLeaseToken, code: string) {
  const { recordCreationFailure } = await import('../creation-failure.js')
  await recordCreationFailure({ source: 'agent', operationId: lease.runId, userId: lease.userId,
    stage: '持续等待恢复', code })
}
