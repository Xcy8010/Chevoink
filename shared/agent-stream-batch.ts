import type { AgentStreamEvent } from './contracts/index.js'

/** 合并同一帧内相邻的同源 delta：text/reasoning 拼接文本，tool.delta 取最新进度；跨源保持原顺序 */
export function mergePendingEvents(
  pending: Array<{ event: AgentStreamEvent }>,
  runId: string | null,
  sequence: number,
): AgentStreamEvent[] {
  const merged: AgentStreamEvent[] = []
  for (const { event } of pending) {
    // A stale delta must not hitchhike on a newer cumulative update.
    if (event.runId !== runId || !Number.isSafeInteger(event.seq) || event.seq <= sequence) continue
    sequence = event.seq
    const last = merged[merged.length - 1]
    if (event.durableTiming !== undefined || last?.durableTiming !== undefined) {
      merged.push(event)
      continue
    }

    if (
      last &&
      (event.type === 'text.delta' || event.type === 'reasoning.delta') &&
      last.type === event.type &&
      last.messageId === event.messageId
    ) {
      // 用后一条的 seq/ts，保证 store 的 lastSeq 正确推进
      merged[merged.length - 1] = {
        ...event,
        delta: last.delta + event.delta,
        ...(event.type === 'reasoning.delta' && last.type === 'reasoning.delta' && (event.activity || last.activity)
          ? { activity: true as const }
          : {}),
      }
      continue
    }

    if (
      last &&
      event.type === 'tool.delta' &&
      last.type === 'tool.delta' &&
      last.messageId === event.messageId &&
      last.callId === event.callId &&
      (!last.draft || event.draft) &&
      (!last.toolName || event.toolName === last.toolName)
    ) {
      // argsChars 是累计值，只保留最新一条
      merged[merged.length - 1] = event
      continue
    }

    merged.push(event)
  }

  return merged
}
