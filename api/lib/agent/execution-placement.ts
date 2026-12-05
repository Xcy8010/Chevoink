import type { AgentRun, AgentTaskRoot, Prisma } from '@prisma/client'
import { planFamily } from '../../../shared/membership.js'
import { hasAgentCloudObserverLifetimeCapability, hasAgentDeviceRuntimeCapability } from '../app-releases.js'
import { activeMembershipTerm } from '../membership-wallet.js'
import { prisma } from '../prisma.js'

const cloudPlacement = { executionLocation: 'cloud', placementProtocolVersion: 1 } as const
export const devicePlacement = { executionLocation: 'device', placementProtocolVersion: 1 } as const
export type AgentExecutionPlacement = typeof cloudPlacement | typeof devicePlacement
type StoredPlacement = Pick<AgentTaskRoot, 'executionLocation' | 'placementProtocolVersion'>

/** Placement is decided only when the server admits a new durable root. */
export async function chooseNewExecutionPlacement(tx: Prisma.TransactionClient, userId: string) {
  const deviceEnabled = await hasAgentDeviceRuntimeCapability(userId, tx)
  const cloudEnabled = await hasAgentCloudObserverLifetimeCapability(userId, tx)
  if (!deviceEnabled && !cloudEnabled) return undefined
  const account = await tx.creditAccount.findUnique({ where: { userId }, select: {
    membershipPlan: true, subscriptionStartedAt: true, subscriptionEndsAt: true,
    pendingMembershipPlan: true, pendingSubscriptionEndsAt: true,
  } })
  const family = planFamily(activeMembershipTerm(account, new Date()).plan)
  if (family === 'free' || family === 'plus') return deviceEnabled ? devicePlacement : undefined
  return cloudEnabled ? cloudPlacement : undefined
}

export function isCloudExecutionPlacement(root: StoredPlacement | null | undefined): boolean {
  return root?.executionLocation === cloudPlacement.executionLocation && root.placementProtocolVersion === cloudPlacement.placementProtocolVersion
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
