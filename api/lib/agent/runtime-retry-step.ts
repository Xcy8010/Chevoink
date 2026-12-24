import { setTimeout as delay } from 'node:timers/promises'
import { DataAccessError } from '../prisma.js'
import { isRuntimeSerializationConflict } from './runtime-common.js'
import { withRunLease, type RunLeaseToken } from './runtime-lease.js'
import { reportPersistentWait, retryDelay, waitForAgent } from './runtime-wait.js'

const unavailable = new Set(['P1001', 'P1002', 'P1008', 'P1017', 'ECONNREFUSED', 'EPIPE',
  'ECONNRESET', 'ENOTFOUND', 'EAI_AGAIN', 'ETIMEDOUT', 'ENETUNREACH', 'UND_ERR_CONNECT_TIMEOUT'])
export function stepFailure(error: unknown): 'server' | 'silent' | null {
  const cause = error as { code?: string; cause?: { code?: string } } | null
  const code = cause?.code ?? cause?.cause?.code ?? ''
  if (unavailable.has(code)) return 'silent'
  if (isRuntimeSerializationConflict(error) || code === 'P2024' || code === 'P2037' || code === 'RUNTIME_CONTENTION_TIMEOUT'
    || code === 'RUNTIME_CHILD_CONCURRENCY_LIMIT') return 'server'
  if (['MODEL_RECEIPT_PENDING', 'AI_PROVIDER_BILLING_UNCONFIRMED', 'CREDITS_SETTLEMENT_PENDING',
    'IMAGE_RESULT_UNKNOWN', 'IMAGE_RECONCILIATION_REQUIRED', 'RUNTIME_STORAGE_UNAVAILABLE', 'COVER_STORAGE_PENDING', 'GOAL_RECONCILIATION_REQUIRED'].includes(code)) return 'silent'
  // Model rejections, permission and revision conflicts have their own receipt
  // paths. Never turn them into unverified generic replays.
  if (error instanceof DataAccessError || error instanceof TypeError || error instanceof ReferenceError
    || error instanceof RangeError || /^P\d{4}$/.test(code) || error instanceof Error &&
    ['AbortError', 'ZodError', 'PlacedLocalModelUnavailable'].includes(error.name)) return null
  return 'silent'
}

// The only retry target is the persisted executor cursor. Never call a tool,
// a model request, or a transaction callback again from the catch block.
export async function retryDurableStep<T>(lease: RunLeaseToken, signal: AbortSignal, step: () => Promise<T>) {
  let failures = 0
  const observed = new Set<string>()
  for (;;) {
    signal.throwIfAborted()
    try {
      return await step()
    } catch (error) {
      signal.throwIfAborted()
      const reason = stepFailure(error)
      if (!reason) throw error
      const ms = retryDelay(failures++)
      try {
        const pending = await withRunLease(lease, tx => tx.agentOperation.findFirst({ where: {
          taskRootId: lease.taskRootId, status: { in: ['dispatched', 'unknown'] },
        }, select: { id: true } }))
        if (failures === 8) await reportPersistentWait(lease, pending ? 'AGENT_RECONCILING' : 'AGENT_RECOVERY_DELAYED')
        await waitForAgent(lease, signal, ms, !pending && reason === 'server' ? 'server' : null,
          !pending, observed)
      } catch (readError) {
        signal.throwIfAborted()
        if (stepFailure(readError) !== 'server' && !unavailable.has((readError as { code?: string })?.code ?? '')) throw readError
        // A database outage can also prevent publishing the wait snapshot.
        // Ownership is checked again by the executor before any effect.
        await delay(ms, undefined, { signal })
      }
    }
  }
}
