import { prisma } from '../prisma.js'
import { deviceChapterActions } from '../../../shared/contracts/agent-device-chapter.js'
import { nextDeviceEffect, type DeviceEffectCursor, type DeviceEffectIntent } from '../../../shared/contracts/agent-device-effect.js'
import { executionSnapshotSchema } from './runtime-state.js'
import { runtimeError, type RuntimeTx } from './runtime-common.js'
import { withRunLease, type RunLeaseToken } from './runtime-lease.js'


export type DeviceEffectState = 'progress' | 'waiting' | 'stopped'
type AdvanceResult = { state: DeviceEffectState; cursor: DeviceEffectCursor }
type EffectInput = { sequence: number; cursor: Pick<DeviceEffectCursor, 'revision' | 'snapshotHash'>; intent: DeviceEffectIntent }

async function currentCursor(db: Pick<RuntimeTx, 'agentExecutionFrame' | '$queryRaw'>, taskRootId: string) {
  const row = await db.agentExecutionFrame.findFirst({
    where: { taskRootId }, select: { revision: true, snapshotHash: true, snapshot: true }, orderBy: { revision: 'desc' },
  })
  if (!row) return runtimeError('RUNTIME_STATE_REQUIRED', '任务还没有可继续的持久检查点。')
  const state = executionSnapshotSchema.parse(row.snapshot)
  let index = state.messages.length - 1
  while (index >= 0 && state.messages[index].role === 'tool') index--
  const last = state.messages.at(-1)
  const candidate = state.messages[index]
  const answeredIds = state.messages.slice(index + 1).flatMap(message => message.role === 'tool' ? [message.toolCallId] : [])
  const next = candidate?.role === 'assistant' ? candidate.toolCalls?.find(call => !answeredIds.includes(call.id)) : undefined
  // Only the pending chapter adapter needs a second lookup. Return its
  // presence bit without pulling the manuscript/arguments into discovery.
  const [chapterWork] = state.pendingOperationId && next && deviceChapterActions.some(action => action === next.name)
    ? await db.$queryRaw<Array<{ pending: boolean }>>`SELECT EXISTS (
        SELECT 1 FROM agent_operations WHERE id = ${state.pendingOperationId} AND task_root_id = ${taskRootId}
          AND kind = 'tool' AND status = 'prepared' AND action = ${next.name}
          AND jsonb_typeof(input_snapshot -> 'input' -> 'expectedRevision') = 'number'
          AND NOT (input_snapshot -> 'input' ? 'writingManifest')
      ) AS pending`
    : []
  const [modelToolWork] = state.phase === 'idle' && last?.role !== 'assistant' && !next
    ? await db.$queryRaw<Array<{ enabled: boolean }>>`SELECT EXISTS (
        SELECT 1 FROM agent_task_roots WHERE id = ${taskRootId}
          AND spec_snapshot -> 'scope' ->> 'deviceToolWindowProtocol' = '1'
      ) AS enabled`
    : []
  return {
    revision: row.revision,
    snapshotHash: row.snapshotHash,
    turn: {
      phase: state.phase,
      pendingOperationId: state.pendingOperationId,
      ...(chapterWork?.pending ? { chapterWork: true } : {}),
      ...(modelToolWork?.enabled ? { modelToolWork: true } : {}),
      tailRole: last?.role === 'assistant' ? 'assistant' : 'other',
      proposalIds: candidate?.role === 'assistant' ? candidate.toolCalls?.map(call => call.id) ?? [] : [],
      answeredIds,
    },
  } satisfies DeviceEffectCursor
}

export function readDeviceEffectCursor(lease: RunLeaseToken) {
  return withRunLease(lease, tx => currentCursor(tx, lease.taskRootId))
}

async function claimDeviceEffect(lease: RunLeaseToken, input: EffectInput) {
  return withRunLease(lease, async tx => {
    const current = await currentCursor(tx, lease.taskRootId)
    const row = await tx.agentRunLease.findUniqueOrThrow({ where: { runId: lease.runId }, select: {
      deviceEffectActive: true, deviceEffectSequence: true, lastDeviceEffectState: true,
    } })
    if (row.deviceEffectActive) return runtimeError('RUNTIME_DEVICE_EFFECT_BUSY', '原执行步骤尚未返回回执。')
    if (row.deviceEffectSequence === input.sequence) {
      const state = row.lastDeviceEffectState
      if (state !== 'progress' && state !== 'waiting' && state !== 'stopped') {
        return runtimeError('RUNTIME_RECONCILIATION_REQUIRED', '原设备执行步骤的结果待核对。')
      }
      return { state, cursor: current } satisfies AdvanceResult
    }
    if (row.deviceEffectSequence + 1 !== input.sequence) {
      return runtimeError('RUNTIME_DEVICE_EFFECT_SEQUENCE', '设备执行指令已过期或顺序无效。')
    }
    if (current.revision !== input.cursor.revision || current.snapshotHash !== input.cursor.snapshotHash) {
      return runtimeError('RUNTIME_STATE_CONFLICT', '原执行位置已变化，请回读检查点后继续。')
    }
    const expected = nextDeviceEffect(current.turn)
    if (input.intent.kind !== expected.kind
      || input.intent.kind === 'tool' && expected.kind === 'tool' && input.intent.callId !== expected.callId
      || input.intent.kind === 'reconcile' && expected.kind === 'reconcile' && input.intent.operationId !== expected.operationId) {
      return runtimeError('RUNTIME_STATE_CONFLICT', '设备选择的效果与已确认的执行位置不一致。')
    }
    await tx.agentRunLease.update({ where: { runId: lease.runId }, data: {
      deviceEffectActive: true, deviceEffectSequence: input.sequence, lastDeviceEffectState: null,
    } })
    return null
  })
}

/** Serialize the advancing command across API processes without an open
 * database transaction during inference. An old generation cannot clear
 * the slot of its replacement. */
export async function runDeviceEffect(lease: RunLeaseToken, input: EffectInput,
  work: () => Promise<DeviceEffectState>): Promise<AdvanceResult> {
  const prior = await claimDeviceEffect(lease, input)
  if (prior) return prior

  let state: DeviceEffectState | null = null
  try {
    state = await work()
    return { state, cursor: await currentCursor(prisma, lease.taskRootId) }
  } finally {
    // Effects and terminal state are independently fenced in their adapters.
    // This acknowledgement cannot alter the source frame or refresh a lease.
    await prisma.agentRunLease.updateMany({ where: {
      runId: lease.runId, ownerId: lease.ownerId, claimId: lease.claimId, epoch: lease.epoch,
      deviceEffectSequence: input.sequence, deviceEffectActive: true,
    }, data: { deviceEffectActive: false, lastDeviceEffectState: state } })
  }
}
