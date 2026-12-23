import { z } from 'zod'
import { withoutEmptyContinuations } from './tool-turn-history.js'
import type { ChatMessage } from '../ai-service.js'
import { stripAssistantHistoryTime } from '../../../shared/agent-author-view.js'
import { completedToolRounds, estimateChatMessageTokens } from './context-budget.js'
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

const stableReads = new Set(['plan_read', 'skill_load', 'volume_list'])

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
export function projectDurableModelHistory(messages: ChatMessage[], canReadArchive: boolean, readBudget = Infinity): ChatMessage[] {
  messages = withoutEmptyContinuations(messages)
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
  let remaining = readBudget
  const budgeted = new Map<string, string>()
  const activeChapters = new Set<string>()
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
      // Revision-bound reads are deduplicated forward below. Archiving the
      // first copy merely because it crossed the recent-round cutoff would
      // move the full text on each turn and invalidate the cached prefix.
      if (name === 'chapter_read' && target?.kind === 'chapter' && !superseded) {
        if (!old.has(round.index)) activeChapters.add(target.id)
        if (!Number.isFinite(remaining)) continue
        // A later identical page will be reduced to a receipt in the forward
        // pass. Charge the full page once; never collapse provider-bound turns.
        if (!round.assistant.responsesContinuation && !round.assistant.reasoning) {
          const key = JSON.stringify([target.id, target.revision, history.resultHash])
          if (budgeted.get(key) === output.content && activeChapters.has(target.id)) continue
          budgeted.set(key, output.content)
        }
        const tokens = estimateChatMessageTokens(output)
        // Keep all pages of the currently referenced chapters intact. Retire
        // only older editions outside the working set, with a real readback key.
        if (!eligible || activeChapters.has(target.id) || remaining >= tokens) {
          remaining -= tokens
          continue
        }
        const archived = formatDurableToolObservation(name, JSON.stringify({ archivedToolOutput: true, ...receipt(output),
          instruction: '旧章原文已归档。需要逐字核对时用 execution_context_read 回读这一页。' }))
        if (archived.length < output.content.length) compacted.set(output, [{ ...output, content: archived }])
        continue
      }
      if (stableReads.has(name) || name === 'novel_get_context' || name === 'chapter_list_summaries') continue
      if (!eligible || !substantialReads.has(name) || (!same && !superseded)) continue
      const content = formatDurableToolObservation(name, JSON.stringify({ archivedToolOutput: true, ...receipt(output),
        instruction: '历史读取结果，可用 execution_context_read 按 operationId、resultHash 回读。' }))
      if (content.length < output.content.length) compacted.set(output, [{ ...output, content }])
    }
  }
  // Preserve the first visible, revision-bound read and the full call pair.
  // Repeated reads still execute: the fetched response must match verbatim.
  const visibleReads = new Map<string, string>()
  for (const { assistant, outputs } of rounds) {
    if (assistant.responsesContinuation || assistant.reasoning) continue
    for (const output of outputs) {
      const history = output.historyReceipt
      const target = history?.target
      if (!history || compacted.has(output)) continue
      const call = assistant.toolCalls?.find(item => item.id === output.toolCallId)
      if (!call) continue
      const chapter = call.name === 'chapter_read' && target?.kind === 'chapter'
      const stable = stableReads.has(call.name)
      if (!stable && !chapter && call.name !== 'novel_get_context' && call.name !== 'chapter_list_summaries') continue
      // Chapter pages are bound to a revision. For plans, skills and volumes
      // also require identical arguments, since scope can change their meaning.
      const key = JSON.stringify([call.name, stable ? call.arguments : null, target?.id, target?.revision, history.resultHash])
      if (visibleReads.get(key) === output.content) {
        const content = formatDurableToolObservation(call.name, JSON.stringify({ ...receipt(output),
          instruction: chapter ? '本次读取与上文同章同版本同范围的结果完全一致，原文仍在本轮上下文。请使用已有证据推进，缺少其他段落再调整范围。'
            : stable ? '本次结果与上文相同参数的读取完全一致，按上文原文继续，勿重复读取。'
            : '本次目录或摘要与上文读取结果完全一致，沿用已有内容。' }))
        if (content.length < output.content.length) compacted.set(output, [{ ...output, content }])
      } else visibleReads.set(key, output.content)
    }
  }
  projectRepeatedCards(rounds, compacted)
  return compacted.size ? messages.flatMap(message => compacted.get(message) ?? [message]) : messages
}
