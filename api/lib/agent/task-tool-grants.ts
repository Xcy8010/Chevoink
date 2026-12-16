import { randomUUID } from 'node:crypto'
import type { RuntimeTx } from './runtime-common.js'
import { isTaskApprovalTool } from '../../../shared/agent-approval.js'

type Actor = { taskRootId: string; userId: string; runId: string }
const key = (root: string, name: string) => 'task-approval:' + root + ':' + name

// Written only from an authenticated author submission or approval, never
// inferred from the executor's history, suggested replies or tool arguments.
export async function grantTaskTools(tx: RuntimeTx, actor: Actor, names: string[], source: 'composer' | 'button', sourceId: string) {
  for (const toolName of new Set(names)) {
    if (!isTaskApprovalTool(toolName)) continue
    const eventKey = key(actor.taskRootId, toolName)
    await tx.agentExecutionOutbox.upsert({ where: { eventKey }, update: {}, create: {
      id: randomUUID(), taskRootId: actor.taskRootId, runId: actor.runId, type: 'approval.task.granted', eventKey,
      payload: { version: 1, userId: actor.userId, toolName, source, sourceId },
    } })
  }
}

export async function taskToolGrant(tx: RuntimeTx, actor: Actor, name: string) {
  const row = await tx.agentExecutionOutbox.findUnique({ where: { eventKey: key(actor.taskRootId, name) } })
  if (!row || row.type !== 'approval.task.granted' || row.taskRootId !== actor.taskRootId) return null
  const data = row.payload
  if (!data || typeof data !== 'object' || Array.isArray(data) || data.version !== 1 ||
    data.userId !== actor.userId || data.toolName !== name || !data.sourceId ||
    (data.source !== 'composer' && data.source !== 'button')) return null
  return row.id
}
