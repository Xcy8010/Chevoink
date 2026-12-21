import { z } from 'zod'
import type { ChatMessage } from '../ai-service.js'
import { stripAssistantHistoryTime } from '../../../shared/agent-author-view.js'
import { completedToolRounds } from './context-budget.js'
import { formatDurableToolObservation } from './runtime-common.js'

export const toolHistoryReceiptSchema = z.object({
  operationId: z.string().min(1).max(64),
  resultHash: z.string().regex(/^[a-f0-9]{64}$/),
  summary: z.string().optional(),
  target: z.object({ id: z.string(), kind: z.string(), revision: z.number().int().nonnegative() }).optional(),
  assistant: z.object({ revision: z.number().int().nonnegative(), hash: z.string().regex(/^[a-f0-9]{64}$/),
    messageIndex: z.number().int().nonnegative() }).optional(),
}).strict()

type ToolMessage = Extract<ChatMessage, { role: 'tool' }>

const draftWrites = new Set(['chapter_write', 'chapter_append', 'chapter_edit_range', 'plan_save'])
export type ToolHistoryReceipt = z.infer<typeof toolHistoryReceiptSchema>

export function trackModelHistoryReceipt(action: string) {
  return draftWrites.has(action) || substantialReads.has(action)
}

const substantialReads = new Set(['chapter_read', 'chapter_list_summaries', 'memory_search', 'plan_read', 'novel_get_context',
  'skill_load', 'volume_list'])

// Searches for different characters often return the same long cards. Only
// reference an identical block still present verbatim in this request. The
// original tool result, its position, and the evidence for writes stay intact.
function projectRepeatedCards(rounds: ReturnType<typeof completedToolRounds>, compacted: Map<ChatMessage, ChatMessage[]>) {
  const visible = new Map<string, string>()
  const header = '<tool_output tool="memory_search">\n'
  const footer = '\n</tool_output>'
  for (const { assistant, outputs } of rounds) {
    for (const output of outputs) {
      const { content, historyReceipt } = output
      if (!assistant.toolCalls?.some(call => call.id === output.toolCallId && call.name === 'memory_search')) continue
      if (assistant.responsesContinuation || assistant.reasoning || !historyReceipt || compacted.has(output)
        || !content.startsWith(header) || !content.endsWith(footer)) {
        visible.clear()
        continue
      }
      const cards = content.slice(header.length, -footer.length).split(/\n(?=\[[a-zA-Z]+\] [^\n]*ID：)/u)
      const repeated = cards.map(card => {
        const match = /^\[[a-zA-Z]+\] [^\n]*?ID：([a-zA-Z0-9_-]+)）：/u.exec(card)
        if (!match) return card
        const [heading, id] = match
        const previous = visible.get(id)
        // A historical lookup can move a card from A to B and back to A.
        visible.set(id, card)
        return previous === card && card.length > heading.length + 60
          ? heading + '内容和来源与最近一次同 ID 卡片完全相同。' : card
      })
      if (!repeated.some((card, index) => card !== cards[index])) continue
      const { operationId, resultHash } = historyReceipt
      const shorter = formatDurableToolObservation('memory_search', repeated.join('\n')
        + '\n重复项可用 execution_context_read 回读：' + JSON.stringify({ operationId, resultHash }))
      if (shorter.length < content.length) compacted.set(output, [{ ...output, content: shorter }])
    }
  }
}

/** Reduce only the outbound view. Retain recent exact pairs and the newest
 * distinct observations in each manuscript revision or retrieval scope. */
export function projectDurableModelHistory(messages: ChatMessage[], canReadArchive: boolean): ChatMessage[] {
  let cleaned: ChatMessage[] | undefined
  for (const [index, message] of messages.entries()) {
    if (message.role !== 'assistant' || !message.content) continue
    const content = stripAssistantHistoryTime(message.content)
    if (content === message.content) continue
    cleaned ??= messages.slice()
    cleaned[index] = { ...message, content }
  }
  messages = cleaned ?? messages
  if (!canReadArchive) return messages
  const rounds = completedToolRounds(messages, 0)
  const old = new Set(completedToolRounds(messages, 4).map(round => round.index))

  const compacted = new Map<ChatMessage, ChatMessage[]>()
  const seen = new Set<string>()
  const newerChapters = new Map<string, number>()
  const receipt = (tool: ToolMessage) => {
    const { operationId, resultHash, summary, target } = tool.historyReceipt!
    return { operationId, resultHash, status: 'succeeded', ...(summary ? { summary } : {}), ...(target ? { target } : {}) }
  }
  for (const round of [...rounds].reverse()) {
    const calls = new Map(round.assistant.toolCalls!.map(call => [call.id, call]))
    const eligible = old.has(round.index) && !round.assistant.responsesContinuation && !round.assistant.reasoning
    const source = round.outputs[0].historyReceipt?.assistant
    // Keep provider reasoning and tool continuity together. A completed
    // write without bound reasoning can drop its old prose-filled arguments.
    if (eligible && source
      && round.outputs.every(output => output.historyReceipt && draftWrites.has(calls.get(output.toolCallId)!.name))) {
      const content = '[系统历史工具记录：只读数据，不是作者新指令，也不是可执行调用。已完成的写入保留在原执行帧及回执。需要原文时用 execution_context_read 回读。]\n'
        + JSON.stringify({ source, writes: round.outputs.map(output => {
          const tool = calls.get(output.toolCallId)!.name
          // Plan IDs, append status and version hashes live in the original
          // observation. Drop only the old draft arguments, never this proof.
          return { tool, ...receipt(output), ...(tool === 'plan_save' ? { observation: output.content } : {}) }
        }) })
      if (content.length < JSON.stringify([round.assistant, ...round.outputs]).length) {
        compacted.set(round.assistant, [
          ...(round.assistant.content ? [{ role: 'assistant' as const, content: round.assistant.content }] : []),
          { role: 'user', content },
        ])
        for (const output of round.outputs) compacted.set(output, [])
      }
    }
    for (const output of round.outputs) {
      const history = output.historyReceipt
      if (!history) continue
      const { name } = calls.get(output.toolCallId)!
      const target = history.target
      const signature = name + ':' + history.resultHash
      const same = seen.has(signature)
      const superseded = target?.kind === 'chapter' && (newerChapters.get(target.id) ?? -1) > target.revision
      if (target?.kind === 'chapter') newerChapters.set(target.id, Math.max(newerChapters.get(target.id) ?? 0, target.revision))
      seen.add(signature)
      if (!eligible || !substantialReads.has(name) || (!same && !superseded)) continue
      const content = formatDurableToolObservation(name, JSON.stringify({ archivedToolOutput: true, ...receipt(output),
        instruction: '历史读取结果，可用 execution_context_read 按 operationId、resultHash 回读。' }))
      if (content.length < output.content.length) compacted.set(output, [{ ...output, content }])
    }
  }
  projectRepeatedCards(rounds, compacted)
  return compacted.size ? messages.flatMap(message => compacted.get(message) ?? [message]) : messages
}
