import { isDeviceSessionActive } from '../auth-session.js'
import { databaseNow, runtimeError, type RuntimeTx } from './runtime-common.js'

export type RunDeviceIdentity = Parameters<typeof isDeviceSessionActive>[0]
export type RunLeaseDevice = Readonly<Pick<RunDeviceIdentity, 'deviceId' | 'tokenVersion'>>

export function deviceRunOwner(device: RunLeaseDevice): string {
  return 'device:' + device.deviceId
}

export function assertLeasePlacement(
  root: { executionLocation: string | null; placementProtocolVersion: number | null },
  device?: RunLeaseDevice,
): void {
  const permitted = device
    ? root.executionLocation === 'device' && root.placementProtocolVersion === 1
    : root.executionLocation === null && root.placementProtocolVersion === null
      || root.executionLocation === 'cloud' && root.placementProtocolVersion === 1
  if (!permitted) runtimeError('RUNTIME_EXECUTION_LOCATION_MISMATCH', '当前执行器与原任务冻结的执行位置不匹配。')
}

/** A concurrent logout or account credential rotation must serialize with
 * the protected transaction rather than leave a revoked device writing. */
export async function lockDeviceRunSession(tx: RuntimeTx, identity: Pick<RunDeviceIdentity, 'userId' | 'deviceId'>): Promise<void> {
  await tx.$queryRaw`SELECT id FROM users WHERE id = ${identity.userId} FOR SHARE`
  await tx.$queryRaw`SELECT id FROM account_device_sessions WHERE id = ${identity.deviceId} AND user_id = ${identity.userId} FOR SHARE`
}

/** The workflow already holds the run and task-root locks. This helper keeps
 * placement and the device owner bound even for transitions that deliberately
 * revoke their own lease within the transaction. */
export async function lockRunDeviceAuthority(
  tx: RuntimeTx,
  root: Parameters<typeof assertLeasePlacement>[0],
  token: { userId: string; ownerId: string; device?: RunLeaseDevice },
): Promise<RunDeviceIdentity | undefined> {
  assertLeasePlacement(root, token.device)
  if (!token.device) return undefined
  if (deviceRunOwner(token.device) !== token.ownerId) runtimeError('RUNTIME_LEASE_LOST', '执行设备与原租约持有者不一致。')
  const identity = { userId: token.userId, ...token.device }
  await lockDeviceRunSession(tx, identity)
  return identity
}

export async function assertDeviceRunSession(tx: RuntimeTx, identity: RunDeviceIdentity, now: Date): Promise<void> {
  if (!await isDeviceSessionActive(identity, tx, now)) {
    runtimeError('RUNTIME_DEVICE_SESSION_LOST', '执行设备会话已失效，已阻止提交。')
  }
}

/** Child effects depend on the parent device staying signed in, even when a
 * different authorized device executes the child. Use the saved lease owner. */
export async function assertParentDeviceSession(tx: RuntimeTx, userId: string, ownerId: string, expiry: Date) {
  const deviceId = ownerId.startsWith('device:') ? ownerId.slice('device:'.length) : ''
  if (!deviceId) return runtimeError('RUNTIME_PARENT_LEASE_LOST', '父任务缺少当前设备执行会话。')
  await lockDeviceRunSession(tx, { userId, deviceId })
  const session = await tx.accountDeviceSession.findFirst({ where: { id: deviceId, userId }, select: { tokenVersion: true } })
  const now = await databaseNow(tx)
  if (!session || expiry <= now || !await isDeviceSessionActive({ userId, deviceId, tokenVersion: session.tokenVersion }, tx, now)) {
    return runtimeError('RUNTIME_PARENT_LEASE_LOST', '父任务设备执行会话已失效。')
  }
}