import type { Prisma } from '@prisma/client'
import { Router, type Request, type Response } from 'express'
import { z } from 'zod'
import { deviceToolWindowSchema } from '../../shared/contracts/agent-device-tool-window.js'
import { readDeviceModelToolWork } from '../lib/agent/runtime-device-tool-window.js'
import { deviceChapterResultSchema } from '../../shared/contracts/agent-device-chapter.js'
import { readDeviceChapterWork } from '../lib/agent/runtime-device-chapter.js'
import { deviceEffectIntentSchema } from '../../shared/contracts/agent-device-effect.js'
import { requireDeviceIdentity } from '../lib/auth-session.js'
import { createRequestId, buildSuccess } from '../lib/http.js'
import { routeErrorResponse, sendRouteError } from '../lib/route-error.js'
import { assertStudioAccountAccess } from '../lib/account-access.js'
import { assertGovernanceAllowed } from '../lib/governance-access.js'
import { DataAccessError } from '../lib/prisma.js'
import { parseBody } from '../lib/parse-body.js'
import { devicePlacement } from '../lib/agent/execution-placement.js'
import { databaseNow, isRuntimeSerializationConflict, runtimeTransaction } from '../lib/agent/runtime-common.js'
import { QUESTION_CLOSING_ROOT_STATUS } from '../lib/agent/run-slots.js'
import { acquireDeviceRunLease, readDeviceRunLease, releaseRunLease, renewRunLease } from '../lib/agent/runtime-lease.js'
import { activatePersistedDeviceRun } from '../lib/agent/run-service.js'
import { readDeviceEffectCursor, runDeviceEffect } from '../lib/agent/runtime-device-effects.js'
import { advanceDeviceExecution } from '../lib/agent/runtime-executor.js'
import { pauseDurableTaskForAttention } from '../lib/agent/runtime-lifecycle.js'
import { withLeaseHeartbeat } from '../lib/agent/runtime-heartbeat.js'
import { publishDurableEvents } from '../lib/agent/runtime-event-projection.js'

const router = Router()
const runSchema = z.object({ runId: z.string().min(1).max(64).regex(/^[A-Za-z0-9:_-]+$/) })
const claimSchema = z.object({ claimId: z.string().uuid() }).strict()
const leaseSchema = claimSchema.extend({
  epoch: z.string().regex(/^[1-9]\d{0,18}$/).transform(value => BigInt(value)).refine(value => value <= 9_223_372_036_854_775_807n),
})
const cursorSchema = z.object({ revision: z.number().int().nonnegative(), snapshotHash: z.string().regex(/^[a-f0-9]{64}$/) }).strict()
const commandSchema = z.discriminatedUnion('action', [
  leaseSchema.extend({ action: z.literal('renew') }),
  leaseSchema.extend({ action: z.literal('release') }),
  leaseSchema.extend({ action: z.literal('read-chapter'), operationId: z.string().min(1).max(64) }),
  leaseSchema.extend({ action: z.literal('read-model-work'), cursor: cursorSchema }),
  leaseSchema.extend({ action: z.literal('advance'), sequence: z.number().int().positive().max(2_147_483_647), cursor: cursorSchema, intent: deviceEffectIntentSchema, chapter: deviceChapterResultSchema.optional(), toolWindow: deviceToolWindowSchema.optional(), streamReceipt: z.literal(true).optional() }),
])

// A background tab can keep an old device selection while the shared cookie
// is already authenticated as a different account. Never schedule for that tab.
function executionIdentity(req: Request) {
  const identity = requireDeviceIdentity(req)
  const selected = req.headers['x-chevoink-device']
  if (selected !== undefined && selected !== identity.deviceId) {
    throw new DataAccessError(401, 'AUTH_SESSION_CHANGED', '登录已切换，请重新打开创作区。')
  }
  return identity
}

function privateReceipt(response: Response) {
  response.setHeader('Cache-Control', 'private, no-store')
}

router.get('/device-runs', async (req, res) => {
  const requestId = createRequestId()
  try {
    const { userId } = executionIdentity(req)
    const result = await runtimeTransaction(async tx => {
      const now = await databaseNow(tx)
      const owned = {
        userId, engine: 'loop', runtimeProtocolVersion: 1, status: { in: ['queued', 'running'] },
        taskRoot: { is: { ...devicePlacement, status: { in: ['active', QUESTION_CLOSING_ROOT_STATUS] } } },
      } satisfies Prisma.AgentRunWhereInput
      const rows = await tx.agentRun.findMany({ where: { ...owned,
        executionLease: { is: { enabled: true, OR: [{ expiresAt: null }, { expiresAt: { lte: now } }] } },
      }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], take: 16, select: { id: true } })
      // A compatible client outside the current rollout can still observe and
      // acquire an originally admitted device run when its current owner yields.
      const admitted = req.query.resume === '1' ? { alreadyAdmitted: rows.length > 0 || Boolean(await tx.agentRun.findFirst({
        where: { ...owned, executionLease: { is: { enabled: true } } }, select: { id: true },
      })) } : {}
      return { runs: rows.map(row => row.id), ...admitted }
    })
    privateReceipt(res)
    res.json(buildSuccess(requestId, result))
  } catch (error) {
    sendRouteError(res, requestId, error)
  }
})

router.post('/device-runs/:runId/claim', async (req, res) => {
  const requestId = createRequestId()
  const controller = new AbortController()
  const closed = () => controller.abort()
  res.once('close', closed)
  try {
    const identity = executionIdentity(req)
    const { runId } = parseBody(runSchema, req.params, '任务编号无效。')
    const { claimId } = parseBody(claimSchema, req.body, '设备执行凭据无效。')
    await assertStudioAccountAccess(identity.userId)
    await assertGovernanceAllowed(identity.userId, 'agent')
    const lease = await acquireDeviceRunLease(identity, { runId, claimId })
    await withLeaseHeartbeat(lease, controller.signal, () => activatePersistedDeviceRun(lease))
    await publishDurableEvents(identity.userId, runId)
    privateReceipt(res)
    res.json(buildSuccess(requestId, { epoch: lease.epoch.toString(), cursor: await readDeviceEffectCursor(lease) }))
  } catch (error) {
    if (!controller.signal.aborted) sendRouteError(res, requestId, error)
  } finally {
    res.off('close', closed)
  }
})

router.post('/device-runs/:runId/lease', async (req, res) => {
  const requestId = createRequestId()
  const controller = new AbortController()
  let heartbeat: ReturnType<typeof setInterval> | undefined
  function keepReceiptOpen() {
    res.set({ 'Content-Type': 'application/json; charset=utf-8', 'X-Accel-Buffering': 'no', 'Content-Encoding': 'identity' })
    // Only after this device's exact effect has been accepted. Whitespace
    // keeps the transport alive without publishing progress or changing any
    // provider timeout; the last JSON envelope is still the only receipt.
    res.write(' ')
    heartbeat = setInterval(() => {
      if (!res.writableNeedDrain && !res.destroyed && !res.writableEnded) res.write(' ')
    }, 15_000)
  }
  const closed = () => controller.abort()
  res.once('close', closed)
  try {
    const identity = executionIdentity(req)
    const { runId } = parseBody(runSchema, req.params, '任务编号无效。')
    const command = parseBody(commandSchema, req.body, '设备执行凭据无效。')
    const lease = await readDeviceRunLease(identity, { runId, claimId: command.claimId, epoch: command.epoch })
    privateReceipt(res)
    if (command.action === 'renew') {
      await renewRunLease(lease)
      res.json(buildSuccess(requestId, { renewed: true }))
      return
    }
    if (command.action === 'release') {
      res.json(buildSuccess(requestId, { released: await releaseRunLease(lease) }))
      return
    }

    await assertGovernanceAllowed(identity.userId, 'agent')
    if (command.action === 'read-chapter') {
      res.json(buildSuccess(requestId, await readDeviceChapterWork(lease, command.operationId)))
      return
    }
    if (command.action === 'read-model-work') {
      res.json(buildSuccess(requestId, await readDeviceModelToolWork(lease, command.cursor)))
      return
    }
    if (command.toolWindow && command.intent.kind !== 'model') {
      throw new DataAccessError(409, 'RUNTIME_STATE_CONFLICT', '工具窗口只能用于当前模型步骤。')
    }
    if (command.chapter && (command.intent.kind !== 'reconcile' || command.intent.operationId !== command.chapter.operationId)) {
      throw new DataAccessError(409, 'RUNTIME_STATE_CONFLICT', '章节计算结果与当前设备操作不匹配。')
    }
    const result = await runDeviceEffect(lease, command, async () => {
      controller.signal.throwIfAborted()
      if (command.streamReceipt) keepReceiptOpen()
      try {
        return await advanceDeviceExecution(lease, command.intent, controller.signal, command.chapter, command.toolWindow)
      } catch (error) {
        if (error instanceof DataAccessError && error.code === 'RUNTIME_DEVICE_CHAPTER_WORK_REQUIRED') return 'progress' as const
        const needsAttention = error instanceof DataAccessError && (
          command.chapter && error.code === 'RUNTIME_EFFECT_NOT_AUTHORIZED'
          || command.intent.kind === 'model' && error.code === 'RUNTIME_CONTEXT_LIMIT'
        )
        if (needsAttention) {
          controller.signal.throwIfAborted()
          await pauseDurableTaskForAttention(lease, {
            expectedRevision: command.cursor.revision, expectedHash: command.cursor.snapshotHash,
          }, 'needs_input')
          return 'stopped' as const
        }
        if (isRuntimeSerializationConflict(error) || error instanceof DataAccessError && ['RUNTIME_RECONCILIATION_REQUIRED', 'AI_PROVIDER_BILLING_UNCONFIRMED', 'LOCAL_MODEL_UNAVAILABLE', 'RUNTIME_CHILD_IN_PROGRESS'].includes(error.code)) {
          return 'waiting' as const
        }
        throw error
      }
    })
    // This only projects already-persisted receipts. A dropped response can
    // never cause the replacement device to redispatch an admitted operation.
    await publishDurableEvents(identity.userId, runId)
    if (!controller.signal.aborted) {
      const receipt = buildSuccess(requestId, result)
      if (heartbeat) res.end(JSON.stringify(receipt))
      else res.json(receipt)
    }
  } catch (error) {
    if (!controller.signal.aborted) {
      if (heartbeat) res.end(JSON.stringify(routeErrorResponse(requestId, error).body))
      else sendRouteError(res, requestId, error)
    }
  } finally {
    clearInterval(heartbeat)
    res.off('close', closed)
  }
})

export default router
