import type { AgentRunTiming, AgentUIMessage } from '../../../../shared/contracts/agent-events.js'
import type { DeviceHealth } from './device-execution-host'

// Durable restarts retain the original message IDs. Pick one visible header
// for the current root even before its new run writes an assistant message.
export function executionWaitTarget(messages: readonly AgentUIMessage[], runId: string,
  blocks: ReadonlyMap<string, { firstId: string; authorId?: string }>) {
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index]
    if ((message.runTiming?.sourceRunId ?? message.runId) !== runId || message.liveInput) continue
    if (message.role === 'user' && !message.goalContinuation) return message.id
    const block = blocks.get(message.id)
    if (block) return block.authorId ?? block.firstId
  }
}

/** Only an admission, never elapsed time or a timer, proves a run is queued. */
export function executionWaitLabel(timing: AgentRunTiming | undefined, health: DeviceHealth | null, queued: boolean) {
  if (timing?.activeSince || timing && timing.status !== 'unknown' && timing.status !== 'running') return
  const location = timing?.awaitingExecution
  if (!location && !queued && !(timing?.status === 'unknown' && timing.elapsedMs === 0)) return
  if (location === 'server') return '正在等待服务端调度'
  if (location !== 'device') return '正在等待任务启动'
  switch (health) {
    case 'starting': return '正在准备执行环境'
    case 'recovering': return '正在恢复设备连接'
    case 'offline': return '网络连接中断，正在重连'
    case 'session': return '请重新登录以接续任务'
    case 'unavailable': return '请更新浏览器或在其他设备上接续任务'
    default: return '正在等待设备接手'
  }
}
