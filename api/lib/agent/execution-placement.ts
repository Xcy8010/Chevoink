import type { TaskSpec } from '../../../shared/contracts/task-spec-contracts.js'
import type { RunLeaseToken } from './runtime-lease.js'
import type { AgentRun, AgentTaskRoot, Prisma } from '@prisma/client'
import { planFamily } from '../../../shared/membership.js'
import { hasAgentCloudObserverLifetimeCapability, hasAgentDeviceRuntimeCapability } from '../app-releases.js'
import { readCurrentPlan } from '../model-plan.js'
import { DataAccessError, prisma } from '../prisma.js'
import type { ClientPlacementProtocol } from './goal-activation-authority.js'

const cloudPlacement = { executionLocation: 'cloud', placementProtocolVersion: 1 } as const
export const devicePlacement = { executionLocation: 'device', placementProtocolVersion: 1 } as const
export type AgentExecutionPlacement = typeof cloudPlacement | typeof devicePlacement
type StoredPlacement = Pick<AgentTaskRoot, 'executionLocation' | 'placementProtocolVersion'>

/** Placement is decided only when the server admits a new durable root. */
export async function chooseNewExecutionPlacement(tx: Prisma.TransactionClient, userId: string, client?: ClientPlacementProtocol) {
  const deviceEnabled = await hasAgentDeviceRuntimeCapability(userId, tx)
  const cloudEnabled = await hasAgentCloudObserverLifetimeCapability(userId, tx)
  if (!deviceEnabled && !cloudEnabled) return undefined
  const family = planFamily(await readCurrentPlan(userId, new Date(), tx))
  if (family === 'free' || family === 'plus') {
    if (deviceEnabled && client === 'unavailable') {
      throw new DataAccessError(409, 'DEVICE_EXECUTION_UNAVAILABLE', '这台设备还没连上创作服务。请检查网络后重试，或在其他设备上打开。')
    }
    return deviceEnabled ? devicePlacement : undefined
  }
  return cloudEnabled ? cloudPlacement : undefined
}

export function isCloudExecutionPlacement(root: StoredPlacement | null | undefined): boolean {
  return root?.executionLocation === cloudPlacement.executionLocation && root.placementProtocolVersion === cloudPlacement.placementProtocolVersion
}

/** Never infer placement, grants or a window on a legacy root from the request text. */
export function hasServerToolWindow(root: StoredPlacement, scope: TaskSpec['scope'], lease: Pick<RunLeaseToken, 'device' | 'parent'>) {
  return scope.serverToolWindowProtocol === 1 && scope.agentWritingProtocol === 1
    && !scope.deviceToolWindowProtocol && !scope.cloudToolWindowProtocol
    && !lease.device && !lease.parent && root.executionLocation === null && root.placementProtocolVersion === null
}

export function isDeviceExecutionPlacement(root: StoredPlacement | null | undefined): boolean {
  return root?.executionLocation === devicePlacement.executionLocation && root.placementProtocolVersion === devicePlacement.placementProtocolVersion
}

export async function readRunExecutionPlacement(run: Pick<AgentRun, 'userId' | 'taskRootId'>): Promise<StoredPlacement | null> {
  if (!run.taskRootId) return null
  return prisma.agentTaskRoot.findFirst({
    where: { id: run.taskRootId, userId: run.userId },
    select: { executionLocation: true, placementProtocolVersion: true },
  })
}

export async function hasIndependentObserverLifetime(run: Pick<AgentRun, 'userId' | 'taskRootId'>): Promise<boolean> {
  const root = await readRunExecutionPlacement(run)
  return hasIndependentObservation(root)
}

export function hasIndependentObservation(root: StoredPlacement | null | undefined): boolean {
  return isCloudExecutionPlacement(root) || isDeviceExecutionPlacement(root)
}
