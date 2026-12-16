import type { AgentUIMessage } from '../../../../../shared/contracts'
import { validExportUrl } from '../../lib/export-delivery'
import type { MessageBlock } from './message-projection'

export type Delivery = { url: string; name: string; live: boolean; detail: string }
export function exportReplies(messages: readonly AgentUIMessage[], blocks: ReadonlyMap<string, MessageBlock>, live: ReadonlySet<string>) {
  const replies = new Map<string, Delivery[]>()
  const seen = new Set<string>()
  for (const message of messages) {
    if (message.role !== 'assistant') continue
    for (const part of message.parts) {
      // Missing optional advice can mark the tool failed even when the ZIP was published.
      if (part.type !== 'tool-call' || part.toolName !== 'novel_export' || part.display?.kind !== 'exportReady'
        || part.status === 'running' || !validExportUrl(part.display.downloadUrl) || seen.has(part.display.downloadUrl)) continue
      const { downloadUrl: url, fileName: name, detail } = part.display
      seen.add(url)
      const id = blocks.get(message.id)?.lastId ?? message.id
      const list = replies.get(id) ?? []
      list.push({ url, name, detail, live: live.has(JSON.stringify([message.id, part.subagentCallId ?? null, part.callId])) })
      replies.set(id, list)
    }
  }
  return replies
}
