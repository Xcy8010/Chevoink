import { databaseNow, lockRunRoot, lockRunRootForLease, runtimeError, runtimeId, runtimeTransaction, type RuntimeTx } from './runtime-common.js'
import { assertRunGoalFence, readGoalExecution } from './goal-fence.js'
import { adoptChildGrants, assertChildParentFence, type ChildParentFence } from './runtime-child.js'
import { readParentContentionScope } from './runtime-parent-contention.js'
import { lockNovelActiveScope } from '../data/novel-write-lock.js'
import { QUESTION_CLOSING_ROOT_STATUS } from './run-slots.js'
import { isDeviceSessionActive } from '../auth-session.js'
import { assertDeviceRunSession, assertLeasePlacement, deviceRunOwner, lockDeviceRunSession, type RunDeviceIdentity, type RunLeaseDevice } from './runtime-device-lease.js'

export type RunLeaseToken = { userId: string; runId: string; taskRootId: string; ownerId: string; claimId: string; epoch: bigint; parent?: ChildParentFence; device?: RunLeaseDevice }
const MAX_EPOCH = 9_223_372_036_854_775_807n

function ttl(value: number): number {
  if (!Number.isInteger(value) || value < 5000 || value > 120000) runtimeError('RUNTIME_INPUT_INVALID', '租约时长必须在5至120秒内。')
  return value
}

function active(run: { status: string }, root: { status: string; authorizationMode: string }): void {
  if (root.authorizationMode !== 'legacy') runtimeError('TASK_AUTHORIZATION_NOT_ACTIVATED', '阶段授权执行器尚未接入，不能按旧权限执行。')
  if (!['queued', 'running'].includes(run.status) || !['active', QUESTION_CLOSING_ROOT_STATUS].includes(root.status)) runtimeError('RUNTIME_NOT_ACTIVE', '任务已暂停或终止，不能继续产生效果。')
}

function nextEpoch(epoch: bigint): bigint {
  if (epoch >= MAX_EPOCH) runtimeError('RUNTIME_EPOCH_EXHAUSTED', '执行代次超限，需要人工核对。')
  return epoch + 1n
}

type RunLeaseClaim = { userId: string; runId: string; ownerId: string; claimId: string; ttlMs?: number }

export function acquireRunLease(input: RunLeaseClaim): Promise<RunLeaseToken> {
  return acquireLease(input)
}

/** The handler supplies requireDeviceIdentity(req), outside the request body. */
export function acquireDeviceRunLease(identity: RunDeviceIdentity, input: { runId: string; claimId: string; ttlMs?: number }): Promise<RunLeaseToken> {
  const { userId, deviceId, tokenVersion } = identity
  const device = { deviceId, tokenVersion }
  const { runId, claimId, ttlMs } = input
  return acquireLease({ runId, claimId, ttlMs, userId, ownerId: deviceRunOwner(device) }, device)
}

async function assertClaimGoalFence(tx: RuntimeTx, userId: string, runId: string) {
  const context = await assertRunGoalFence(tx, userId, runId)
  const incoming = await tx.agentChildExecutionGrant.findUnique({ where: { childRunId: runId } })
  if (incoming) await assertRunGoalFence(tx, userId, incoming.currentParentRunId)
  return context
}

async function acquireLease(input: RunLeaseClaim, device?: RunLeaseDevice): Promise<RunLeaseToken> {
  const captured = { ...input }; const ttlMs = ttl(captured.ttlMs ?? 30000)
  runtimeId(captured.ownerId, 96); runtimeId(captured.claimId)
  // This preliminary lookup controls only DB retry timing. Ownership and the
  // canonical grant are independently verified inside every fresh transaction.
  const contentionScope = await readParentContentionScope(captured.userId, captured.runId)
  const contentionBackoff = Boolean(contentionScope?.isChild || device)
  return runtimeTransaction(async tx => {
    const goal = await assertClaimGoalFence(tx, captured.userId, captured.runId)
    const { run, root } = await lockRunRoot(tx, captured.userId, captured.runId)
    active(run, root)
    assertLeasePlacement(root, device)
    const parent = await assertChildParentFence(tx, run.id)
    if (device) {
      const identity = { userId: captured.userId, ...device }
      await lockDeviceRunSession(tx, identity)
      await assertDeviceRunSession(tx, identity, await databaseNow(tx))
    }
    const old = await tx.agentRunLease.upsert({ where: { runId: run.id }, create: { runId: run.id }, update: {} })
    const now = await databaseNow(tx)
    if (!old.enabled) runtimeError('RUNTIME_LEASE_REVOKED', '执行租约已撤销，需要明确恢复任务。')
    if (parent) {
      // Canonical child roots have one authoritative run. Verify that exact
      // invariant instead of scanning unrelated sibling windows' leases.
      if (await tx.agentRun.count({ where: { taskRootId: root.id } }) !== 1) runtimeError('RUNTIME_CHILD_ROOT_CONFLICT', '子任务根存在额外执行身份，尚未派发。')
    } else {
      const other = await tx.agentRunLease.findFirst({ where: { runId: { not: run.id }, enabled: true, expiresAt: { gt: now }, run: { taskRootId: root.id } } })
      if (other) runtimeError('RUNTIME_LEASE_BUSY', '同一任务根已有其他执行者。')
    }
    const held = old.expiresAt && old.expiresAt > now
    if (held && (old.ownerId !== captured.ownerId || old.claimId !== captured.claimId)) runtimeError('RUNTIME_LEASE_BUSY', '任务已由其他执行者持有。')
    if (device && goal && !held && old.expiresAt) {
      // Preserve A's exact expiry before B overwrites the lease row.
      await (await import('./goal-run-admission.js')).closeDeviceGoalClock(tx, goal, old.expiresAt)
    }
    const lease = held ? old : await tx.agentRunLease.update({ where: { runId: run.id }, data: {
      ownerId: captured.ownerId, claimId: captured.claimId, epoch: nextEpoch(old.epoch), expiresAt: new Date(now.getTime() + ttlMs),
      ...(device ? { deviceEffectActive: false, deviceEffectSequence: 0, lastDeviceEffectState: null } : {}),
    } })
    const token = { userId: run.userId, runId: run.id, taskRootId: root.id, ownerId: captured.ownerId, claimId: captured.claimId, epoch: lease.epoch, ...(parent ? { parent } : {}), ...(device ? { device } : {}) }
    if (!parent && root.status !== QUESTION_CLOSING_ROOT_STATUS && !await (await import('./runtime-question.js')).hasCancelledDurableQuestion(tx, root.id, run.id)) await adoptChildGrants(tx, token)
    return token
  }, { contentionBackoff, contentionScope })
}

/** A previously issued receipt only reconstructs its current authority. It
 * never acquires or extends a lease. */
export async function readDeviceRunLease(identity: RunDeviceIdentity, input: { runId: string; claimId: string; epoch: bigint }): Promise<RunLeaseToken> {
  const { userId, deviceId, tokenVersion } = identity
  const device = { deviceId, tokenVersion }
  const { runId, claimId, epoch } = input
  return runtimeTransaction(async tx => {
    await assertClaimGoalFence(tx, userId, runId)
    const { run, root } = await lockRunRootForLease(tx, userId, runId)
    active(run, root)
    assertLeasePlacement(root, device)
    const parent = await assertChildParentFence(tx, run.id)
    const token = { userId, runId, taskRootId: root.id, ownerId: deviceRunOwner(device), claimId, epoch, device, ...(parent ? { parent } : {}) }
    await lockDeviceRunSession(tx, { userId, ...device })
    await assertCurrentLease(tx, token, root.id)
    return token
  })
}

async function assertCurrentLease(tx: RuntimeTx, token: RunLeaseToken, taskRootId: string): Promise<void> {
  const [lease] = await tx.$queryRaw<Array<{ enabled: boolean; ownerId: string | null; claimId: string | null;
    epoch: bigint; expiresAt: Date | null; now: Date }>>`SELECT enabled, owner_id AS "ownerId", claim_id AS "claimId", epoch,
    expires_at AS "expiresAt", clock_timestamp() AS now FROM agent_run_leases WHERE run_id = ${token.runId}`
  if (taskRootId !== token.taskRootId || !lease?.enabled || lease.ownerId !== token.ownerId || lease.claimId !== token.claimId
    || lease.epoch !== token.epoch || !lease.expiresAt || lease.expiresAt <= lease.now) runtimeError('RUNTIME_LEASE_LOST', '执行所有权已失效，已阻止旧执行者提交。')
  if (token.device) {
    if (deviceRunOwner(token.device) !== token.ownerId) runtimeError('RUNTIME_LEASE_LOST', '执行设备与原租约持有者不一致。')
    await assertDeviceRunSession(tx, { userId: token.userId, ...token.device }, lease.now)
  }
}

/** Serializes revocation and effects; expiry is rechecked before transaction commit. */
export async function withRunLease<T>(token: RunLeaseToken, work: (tx: RuntimeTx) => Promise<T>, options?: { timeoutMs?: 20000; signal?: AbortSignal }): Promise<T> {
  const captured = { ...token }
  const contentionScope = await readParentContentionScope(captured.userId, captured.runId, true)
  // Standalone cloud runs otherwise take competing serializable snapshots
  // for the writer and the history projector on the same run.
  return runtimeTransaction(tx => withRunLeaseInTransaction(tx, captured, work), { contentionBackoff: true,
    contentionScope: contentionScope ?? { userId: captured.userId, parentRootId: 'run:' + captured.runId },
    deadline: contentionScope?.deadline, progressRecovery: true, signal: options?.signal, ...(options?.timeoutMs ? { timeoutMs: options.timeoutMs } : {}) })
}

/** A parked executor has unwound its heartbeat and relinquishes ownership in
 * the same transaction as the saved wait. A wake cannot race an old lease. */
export async function parkRunLease(token: RunLeaseToken, work: (tx: RuntimeTx) => Promise<string[] | null>) {
  return runtimeTransaction(async tx => {
    const parked = await withRunLeaseInTransaction(tx, token, work)
    if (parked) await tx.agentRunLease.update({ where: { runId: token.runId }, data: { ownerId: null, claimId: null, expiresAt: null } })
    return parked
  })
}

/** Manuscript adapters order domain locks before parent/run/root locks. The
 * preliminary owned identity is read again by the lease fence in this TX. */
export async function withManuscriptRunLease<T>(token: RunLeaseToken, work: (tx: RuntimeTx) => Promise<T>, options?: { timeoutMs?: 20000; stagnationProof?: boolean; signal?: AbortSignal }): Promise<T> {
  const captured = { ...token }, timeoutMs = options?.timeoutMs, stagnationProof = options?.stagnationProof, signal = options?.signal
  const contentionScope = await readParentContentionScope(captured.userId, captured.runId, true)
  return runtimeTransaction(async tx => {
    const run = await tx.agentRun.findFirst({ where: { id: captured.runId, userId: captured.userId, taskRootId: captured.taskRootId }, select: { novelId: true } })
    if (!run) return runtimeError('RUNTIME_SCOPE_MISMATCH', '作品执行身份无法核实。')
    await lockNovelActiveScope(tx, run.novelId)
    const { lockWritingRunLineage } = await import('./writing-scope.js')
    await lockWritingRunLineage(tx, { userId: captured.userId, novelId: run.novelId, runId: captured.runId })
    return withRunLeaseInTransaction(tx, captured, work)
  }, { contentionBackoff: true, contentionScope: contentionScope ?? { userId: captured.userId, parentRootId: 'run:' + captured.runId },
    deadline: contentionScope?.deadline, ...(timeoutMs ? { timeoutMs } : {}), progressRecovery: !stagnationProof, stagnationProof, signal })
}

/** Allows a dedicated adapter to acquire user/manuscript/session/goal first.
 * The same transaction rechecks ownership before and after its DB-only work. */
export async function withRunLeaseInTransaction<T>(tx: RuntimeTx, token: RunLeaseToken, work: (tx: RuntimeTx) => Promise<T>): Promise<T> {
  const captured = { ...token }
  await assertRunGoalFence(tx, captured.userId, captured.runId)
  if (captured.parent) await assertRunGoalFence(tx, captured.userId, captured.parent.runId)
  const { run, root } = await lockRunRootForLease(tx, captured.userId, captured.runId)
  active(run, root)
  assertLeasePlacement(root, captured.device)
  if (captured.device) await lockDeviceRunSession(tx, { userId: captured.userId, ...captured.device })
  const check = async () => {
    const parent = await assertChildParentFence(tx, run.id, captured.parent)
    if (parent && !captured.parent) runtimeError('RUNTIME_PARENT_LEASE_LOST', '子任务令牌缺少父任务执行代次。')
    await assertCurrentLease(tx, captured, root.id)
  }
  await check()
  const result = await work(tx)
  await check()
  return result
}

export async function renewRunLease(token: RunLeaseToken, ttlMs = 30000): Promise<void> {
  token = { ...token }
  ttl(ttlMs)
  // A valid manuscript transaction can outlast the 5s local permit wait.
  // Keep the original standalone heartbeat path and both ownership checks.
  const contentionScope = await readParentContentionScope(token.userId, token.runId, true)
  await runtimeTransaction(tx => withRunLeaseInTransaction(tx, token, async tx => {
    const now = await databaseNow(tx)
    await tx.agentRunLease.update({ where: { runId: token.runId }, data: { expiresAt: new Date(now.getTime() + ttlMs) } })
  }), { contentionBackoff: true, contentionScope, deadline: contentionScope?.deadline, progressRecovery: true })
}

/** Yield ownership after the local executor has fully unwound. Unlike stop,
 * this leaves the task eligible for a later scheduler/answer wake-up. A stale
 * owner cannot release a replacement owner's lease or re-enable a revoked one. */
export async function releaseRunLease(token: RunLeaseToken): Promise<boolean> {
  const captured = { ...token }
  const contentionScope = await readParentContentionScope(captured.userId, captured.runId)
  return runtimeTransaction(async tx => {
    const goal = captured.device ? await readGoalExecution(captured.userId, captured.runId, tx) : undefined
    if (goal) await (await import('./goal-store.js')).lockOwnedGoal(tx, goal.userId, goal.sessionId, goal.goalId)
    const { root } = await lockRunRoot(tx, captured.userId, captured.runId)
    if (root.id !== captured.taskRootId) return runtimeError('RUNTIME_SCOPE_MISMATCH', '释放租约不能改变任务范围。')
    assertLeasePlacement(root, captured.device)
    let unexpiredAt: Date | undefined
    if (captured.device) {
      if (deviceRunOwner(captured.device) !== captured.ownerId) return false
      const identity = { userId: captured.userId, ...captured.device }
      await lockDeviceRunSession(tx, identity)
      unexpiredAt = await databaseNow(tx)
      if (!await isDeviceSessionActive(identity, tx, unexpiredAt)) return false
    }
    const released = await tx.agentRunLease.updateMany({ where: { runId: captured.runId, ownerId: captured.ownerId,
      claimId: captured.claimId, epoch: captured.epoch, enabled: true, ...(unexpiredAt ? { expiresAt: { gt: unexpiredAt } } : {}) },
      data: { ownerId: null, claimId: null, expiresAt: null } })
    if (released.count === 1 && goal && unexpiredAt) {
      await (await import('./goal-run-admission.js')).closeDeviceGoalClock(tx, goal, unexpiredAt)
    }
    return released.count === 1
  }, { contentionScope, contentionBackoff: Boolean(captured.parent || captured.device) })
}

/** Cancellation is durable. Re-enabling requires the later explicit resume admission flow. */
export async function revokeRunLease(userId: string, runId: string): Promise<void> {
  await runtimeTransaction(async tx => {
    await lockRunRoot(tx, userId, runId)
    const lease = await tx.agentRunLease.upsert({ where: { runId }, create: { runId }, update: {} })
    if (!lease.enabled) return
    await tx.agentRunLease.update({ where: { runId }, data: { enabled: false, ownerId: null, claimId: null, expiresAt: null, epoch: nextEpoch(lease.epoch) } })
  })
}
