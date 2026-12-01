import { AsyncLocalStorage } from 'node:async_hooks'
import { randomUUID } from 'node:crypto'
import { getActiveRun, type ActiveRun } from './active-runs.js'

type Admission = { userId: string; token: string; runId?: string; claimed?: boolean }
const admission = new AsyncLocalStorage<Admission>()
const tokens = new WeakMap<ActiveRun, string>()

export async function withConnectionOwner<T extends { runId: string }>(userId: string, work: () => Promise<T>): Promise<T & { connectionStopToken?: string }> {
  const owner: Admission = { userId, token: randomUUID() }
  const result = await admission.run(owner, work)
  return result.runId === owner.runId ? { ...result, connectionStopToken: owner.token } : result
}

export function ownScheduledConnection(runId: string) {
  const owner = admission.getStore()
  if (owner && !owner.runId) owner.runId = runId
}

export function bindScheduledConnection(runId: string, run: ActiveRun) {
  const owner = admission.getStore()
  if (owner?.runId === runId && owner.userId === run.userId && !owner.claimed && !run.internalChild) {
    tokens.set(run, owner.token)
    owner.claimed = true
  }
}

export class NetworkStop extends Error {}

export function captureModelConnectionStop(userId: string, runId: string) {
  const owner = getActiveRun(runId)
  return (message: string) => {
    if (owner?.userId === userId && getActiveRun(runId) === owner) owner.controller.abort(new NetworkStop(message))
  }
}

export function stopOwnedConnection(userId: string, runId: string, token: string) {
  const active = getActiveRun(runId)
  if (!active) return 'unconfirmed' as const
  if (active.userId !== userId || tokens.get(active) !== token) return 'changed' as const
  if (active.connectionStopReady === false) return 'unconfirmed' as const
  active.controller.abort(new NetworkStop('连续 5 次未能重新连接，任务已停止。'))
  return 'requested' as const
}
