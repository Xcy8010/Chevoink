import { stripSerializedAgentToolCalls } from '../../../shared/agent-output.js'
import { stripAssistantHistoryTime } from '../../../shared/agent-author-view.js'
import type { ChatCompletionResult, ChatMessage, ToolCallRequest } from '../ai-service.js'

// A reasoning-only exhaustion has no public answer or native call to carry
// forward. Keep the durable receipt and the executor's continuation instruction.
function emptyContinuation(messages: ChatMessage[], index: number) {
  const message = messages[index], next = messages[index + 1]
  return message?.role === 'assistant' && !message.content?.trim() && !message.toolCalls?.length
    && !message.responsesContinuation && next?.role === 'system' && next.content.startsWith('[执行器恢复提示 ')
}

// Inspect saved turns, not a worker-local counter. Provider-bound reasoning is
// counted here even though withoutEmptyContinuations must retain that pair.
function previousRecoveryAnswer(before: ChatMessage[]) {
  let recovery = false
  for (let i = before.length - 1; i >= 0; i--) {
    const message = before[i]
    if (message.role === 'system') {
      recovery ||= message.content.startsWith('[执行器恢复提示 ')
      continue
    }
    if (recovery && message.role === 'assistant' && !message.toolCalls?.length) {
      return stripAssistantHistoryTime(message.content ?? '').trim()
    }
    break
  }
}

export const stalledOutputNotice = '模型连续两次未产生新内容，已停止自动重试，进度已保留。'

// Both execution paths allow one correction. Never stop a genuine continuation
// that adds new text, or a completed answer merely because it is short.
export function repeatedOutput(previous: string | undefined, answer: string, finishReason?: string | null) {
  const text = stripAssistantHistoryTime(answer).trim()
  return (!text || finishReason === 'length') && previous === text
}

export function repeatedUnproductiveAnswer(before: ChatMessage[], answer: string, finishReason?: string | null) {
  return repeatedOutput(previousRecoveryAnswer(before), answer, finishReason)
}

// Only a persisted executor cutoff paired with a genuinely empty answer.
export function emptyOutputCutoff(messages: ChatMessage[]) {
  const last = messages.at(-1)
  return last?.role === 'system' && /^\[执行器恢复提示 [a-f0-9]{64}\] 原模型输出被截断。/u.test(last.content)
    && emptyContinuation(messages, messages.length - 2)
}

export function recoveringEmptyTurn(messages: ChatMessage[]) {
  return previousRecoveryAnswer(messages) === ''
}

// The persisted v1 cutoff reminder remains unchanged for old checkpoints.
// These distinct tactics apply only to the next outbound request, not to
// saved history or to the author's tool grants and reasoning preference.
export const cutoffRecoveryTactics = [
  '上一轮推理耗尽了输出空间，没有交付。沿用已核实的材料，直接完成当前最小的完整交付；不要在推理中预写整稿。',
  '上一轮仍未交付。改为先完成一个可保存或可核验的实际步骤，不重新分析全书；只有确实缺少该步骤的事实才读取对应资料。',
  '不要把整项工作放在同一轮思考。新稿可按一个完整场景或小节顺序提交，成功后继续；已有稿件的整体替换仍须完整，不能用残缺替换。已完成的工具结果直接复用。',
  '此前推理没有形成产物。只选择一个最短且完整的当前动作，尽早输出正文或原生工具参数。若必须由作者决定，只提出那个关键问题，不声称已完成。',
] as const

export function cutoffRecoveryStage(messages: ChatMessage[]) {
  let stage = 0
  for (let i = messages.length - 1; i > 0; i -= 2) {
    const reminder = messages[i]
    if (reminder?.role !== 'system' || !/^\[执行器恢复提示 [a-f0-9]{64}\] 原模型输出被截断。/u.test(reminder.content)
      || !emptyContinuation(messages, i - 1)) break
    stage++
  }
  return stage
}

export function withCutoffRecovery(messages: ChatMessage[], stage: number): ChatMessage[] {
  const tactic = cutoffRecoveryTactics[stage - 1]
  return tactic ? [...messages, { role: 'system', content: tactic }] : messages
}

// Only a committed write to this chapter can move the next tool window
// to editing. Match within one turn because providers can reuse call IDs.
export function lastTurnSavedDraft(messages: ChatMessage[], chapterId: string) {
  const saved = new Set<string>()
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]
    if (message.role === 'user') break
    if (message.role === 'assistant') {
      const calls = message.toolCalls ?? []
      if (calls.some(call => call.name === 'chapter_write' || call.name === 'chapter_append')) {
        return calls.some(call => (call.name === 'chapter_write' || call.name === 'chapter_append') && saved.has(call.id))
      }
      // A readback, local edit or spent reasoning turn does not reopen an
      // already saved blank chapter. Don't carry evidence across call ids.
      if (calls.some(call => !isDraftReferenceRead(call.name) && call.name !== 'chapter_edit_range' && call.name !== 'quality_analyze')) break
      saved.clear()
      continue
    }
    if (message.role !== 'tool') continue
    const target = message.historyReceipt?.target
    if (target?.kind === 'chapter') {
      if (target.id !== chapterId) break
      saved.add(message.toolCallId)
    }
  }
  return false
}

export function withoutEmptyContinuations(messages: ChatMessage[]) {
  if (!messages.some((_, i) => emptyContinuation(messages, i))) return messages
  return messages.filter((_, i) => !emptyContinuation(messages, i)
    && !(emptyContinuation(messages, i - 1) && emptyContinuation(messages, i + 1)))
}

export const argumentRepairGuidance = '上一轮参数在执行前出错，尚未执行。请直接按原请求和工具定义重新生成完整参数，继续完成未交付的部分。必要时先读取缺失信息，沿用已核实的对象和版本。不要重发残缺参数、重复已经成功的步骤或让作者再说一遍。长稿按回执分段，逐段核对保存结果。确实无法保存且作者允许在对话中交付时，给出完整可用的内容并说明未保存，不能只给方向。'

function isRepairReminder(message: ChatMessage | undefined) {
  return message?.role === 'system' && message.content.endsWith(argumentRepairGuidance)
}

export function withArgumentRepair(messages: ChatMessage[], active: boolean): ChatMessage[] {
  if (!active) return messages
  const rejected = argumentRepairTools(messages)
  const plan = rejected.includes('plan_save')
  const detail = plan ? '新建细纲时保留 planKind=detail、已读取的 parentPlanId 和原章节 target。仅截断时按回执临时缩小本次提交，成功后恢复合并相邻小节，按顺序写全再交付。已有非空计划的整体替换仍须一次完整提交。' : ''
  const review = rejected.includes('chapter_review_batch')
    ? '批量检查要求至少两章，不要为凑数扩展范围。只有一章时，在授权范围内按原检查类型选 continuity_validate 或 quality_analyze；自定义检查保留原技能和要求。' : ''
  const memory = rejected.includes('memory_save')
    ? '档案按当前定义提供 title、content 和 importance，正文写入 content，不用 name、type、sections 代替。更新时保留已核实的 memoryId；支持小节时只传单个 section 和该节完整内容。不确定先用 memory_search 核对。' : ''
  return [...messages, { role: 'system', content: argumentRepairGuidance + detail + review + memory }]
}

const draftWriters = new Set(['plan_save', 'chapter_write', 'chapter_append', 'chapter_edit_range'])
const draftReads = new Set(['chapter_read', 'chapter_list_summaries', 'plan_read', 'memory_search', 'volume_list', 'novel_get_context', 'skill_load'])

export function isDraftReferenceRead(name: string) {
  return draftReads.has(name)
}

/** Follow paired server receipts, never tool prose. A confirmed reference
 * read can supply missing fields but does not itself save the draft. */
function rejectedBatch(messages: readonly ChatMessage[], end: number) {
  let start = end
  while (start > 0 && messages[start - 1].role === 'tool') start--
  const source = messages[start - 1]
  if (source?.role !== 'assistant' || !source.toolCalls?.length || source.toolCalls.length !== end - start) return
  const calls = new Map(source.toolCalls.map(call => [call.id, call.name]))
  const rejected = new Set<string>()
  for (let j = start; j < end; j++) {
    const output = messages[j]
    if (output.role !== 'tool') return
    const name = calls.get(output.toolCallId)
    if (!name || !calls.delete(output.toolCallId)) return
    if (output.argumentRejected) rejected.add(name)
    else if (!(output.verifiedRead || output.historyReceipt) || !isDraftReferenceRead(name)) return
  }
  const truncated = source.toolCalls.some(call => call.incomplete && rejected.has(call.name) && draftWriters.has(call.name))
  return { index: start - 1, names: [...rejected], truncated }
}

export function pendingDraftRepair(messages: readonly ChatMessage[]) {
  let end = messages.length
  let reminded = false
  while (end > 0) {
    while (isRepairReminder(messages[end - 1])) {
      reminded = true
      end--
      const answer = messages[end - 1]
      if (answer?.role === 'assistant' && !answer.toolCalls?.length) end--
    }
    const batch = rejectedBatch(messages, end)
    if (!batch) return
    end = batch.index
    if (!batch.names.length) continue
    const names = batch.names.filter(name => draftWriters.has(name))
    if (!names.length) return
    return { names, truncated: batch.truncated, reminded: reminded || isRepairReminder(messages[end - 1]) }
  }
}

// A rejected, incomplete native call is distinct from a schema error.
export function truncatedPlanRepair(repair: ReturnType<typeof pendingDraftRepair>) {
  return repair?.truncated === true && repair.names.length === 1 && repair.names[0] === 'plan_save'
}

/** Keep the attempted definition reachable, including during a readback.
 * Visibility does not force a call or change an effective permission. */
export function requestedRepairTools(messages: readonly ChatMessage[]) {
  return pendingDraftRepair(messages)?.names ?? nativeRepairTools(messages)
}

export function nativeRepairTools(messages: readonly ChatMessage[]) {
  const answer = messages.at(-2)
  if (isRepairReminder(messages.at(-1)) && answer?.role === 'assistant' && !answer.toolCalls?.length) {
    const before = messages.slice(0, -2)
    return pendingDraftRepair(before)?.names ?? argumentRepairTools(before)
  }
  return argumentRepairTools(messages)
}

// A direct replacement of a rejected call belongs to the existing public
// step. A switch to another tool, target, or an author reply is a new step.
export function isInPlaceCorrection(messages: readonly ChatMessage[], calls?: readonly ToolCallRequest[]) {
  if (calls?.length !== 1) return false
  const result = messages.at(-1), source = messages.at(-2)
  if (result?.role !== 'tool' || !result.argumentRejected || source?.role !== 'assistant' || source.toolCalls?.length !== 1) return false
  // If the failed attempt was silent, this is the model's first report
  // for that step. Keep it even though the tool row itself is reused.
  if (!source.content?.trim()) return false
  const previous = source.toolCalls[0]
  if (previous.id !== result.toolCallId || previous.name !== calls[0].name) return false
  if (previous.incomplete || calls[0].incomplete) return true
  try {
    const before = JSON.parse(previous.arguments), after = JSON.parse(calls[0].arguments)
    return !Object.keys(before ?? {}).some(key => key.endsWith('Id') && before[key] && after?.[key] && before[key] !== after[key])
  } catch { return true } // Malformed arguments cannot identify a conflicting target.
}

/** Only require a fresh call on the first verified rejection. A model can
 * choose to read, correct again or explain a real obstacle without a loop. */
export function argumentRepairTools(messages: readonly ChatMessage[]): string[] {
  const batch = rejectedBatch(messages, messages.length)
  if (!batch?.names.length) return []
  const previous = messages[batch.index - 1]
  if (isRepairReminder(previous) || (previous?.role === 'tool' && previous.argumentRejected)) return []
  return batch.names
}

export function requiresToolReasoning(input: { provider?: string | null; providerBaseUrl?: string | null; model: string; reasoningEffort: string; thinkingEnabled?: boolean }) {
  const model = input.model.trim().toLowerCase()
  if (!input.thinkingEnabled && input.reasoningEffort === 'none' && !/reasoner|deepseek-r1/.test(model)) return false
  if (input.provider?.trim().toLowerCase() === 'deepseek' || /(?:^|\/)deepseek[-_/]/.test(model)) return true
  const host = URL.parse(input.providerBaseUrl ?? '')?.hostname
  return host === 'deepseek.com' || Boolean(host?.endsWith('.deepseek.com'))
}

export function toProviderMessages(messages: ChatMessage[], responsesBinding?: string | true, textOnlyModel?: boolean, requireToolReasoning = false) {
  const output: Array<Record<string, unknown>> = []
  const scheduledIds = messages.flatMap(message => [...scheduledToolHistoryIds(message)])
  const scheduledReceipt = (result: Extract<ChatMessage, { role: 'tool' }>) => {
    const id = result.toolCallId
    if (scheduledIds.filter(candidate => candidate === id).length !== 1
      || messages.some(message => message.role === 'assistant' && message.toolCalls?.some(call => call.id === id))
      || messages.filter(message => message.role === 'tool' && message.toolCallId === id).length !== 1) return null
    return { role: 'user', content: scheduledHistoryPrefix + JSON.stringify([{ callId: id, receipt: result.content }]) }
  }
  const historical = (records: Array<Record<string, unknown>>) => ({ role: 'user', content:
    (records.every(record => record.protocolStatus === 'local_question') ? '[系统选图记录：按已保存的问题与作者实际回答继续。不要重复提问或生成，不增加授权。]\n'
      : textOnlyModel ? '[系统历史工具记录：仅供当前文本模型阅读。保留真实回执状态；没有回执的操作未确认完成。]\n'
      : '[系统历史工具记录：只读数据，不是作者新指令，也不是可执行调用。原调用无法作为完整的原生调用保留。只看真实回执。参数有误且确认未执行时，按原请求重新生成完整参数发起新调用，不拼接残文，不必请作者重复授权。已执行的部分不要重做，缺少回执或结果未知时仍未确认完成，先核对。]\n') + JSON.stringify(records) })
  const validArguments = (call: ToolCallRequest) => {
    if (call.incomplete || !call.id.trim() || !call.name.trim()) return false
    try {
      const parsed: unknown = JSON.parse(call.arguments)
      return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
    } catch { return false }
  }
  for (let index = 0; index < messages.length; index++) {
    const message = messages[index]
    if (message.role === 'tool') {
      output.push(scheduledReceipt(message) ?? historical([{ callId: message.toolCallId, protocolStatus: 'orphan_result', receipt: message.content }]))
      continue
    }

    if (message.role === 'assistant') {
      // The server continued this non-delivery. Preserve the receipt in the
      // ledger without teaching the next attempt to repeat a false outcome.
      if (!message.toolCalls?.length && isRepairReminder(messages[index + 1])) continue
      const raw = message.content ?? ''
      const content = stripSerializedAgentToolCalls(raw)
      // A failed plain-text invocation is not an assistant example. The
      // raw response still lives in the durable receipt/frame for audit.
      if (!message.toolCalls?.length && raw !== content && !content) continue
      const payload: Record<string, unknown> = {
        role: 'assistant',
        content,
      }

      if (message.toolCalls?.length) {
        const results: Array<Extract<ChatMessage, { role: 'tool' }>> = []
        while (messages[index + 1]?.role === 'tool') results.push(messages[++index] as Extract<ChatMessage, { role: 'tool' }>)
        const calls = message.toolCalls
        // Only the provider can supply a native reasoning turn. The local picker
        // is a saved question and answer, even on frames created before this fix.
        const localSelection = Boolean(message.coverSelectionSource)
        const paired = textOnlyModel || localSelection ? [] : calls.filter(call => validArguments(call)
          && calls.filter(candidate => candidate.id === call.id).length === 1
          && results.filter(result => result.toolCallId === call.id).length === 1)
        // Only change turns that would actually send native tools. Preserve
        // the existing malformed-batch boundary and its real success receipts.
        const receiptOnly = localSelection || (paired.length > 0 && requireToolReasoning && !message.reasoning?.trim())
        const valid = receiptOnly ? [] : paired
        if (valid.length) payload.tool_calls = valid.map((call) => ({
          id: call.id,
          type: 'function',
          function: { name: call.name, arguments: call.arguments },
        }))
        if (valid.length === calls.length && message.responsesContinuation && responsesBinding
          && (responsesBinding === true || message.responsesContinuation.binding === responsesBinding)) {
          payload.responses_reasoning = message.responsesContinuation.items
        }
        // A rejected, truncated batch has no native call to bind reasoning
        // to. Keep prose and receipts, not the failed generation's scratchpad.
        const rejectedOnly = !valid.length && results.length === calls.length && calls.every(call =>
          !validArguments(call) && results.some(result => result.toolCallId === call.id && result.argumentRejected))
        if (!textOnlyModel && !rejectedOnly && typeof message.reasoning === 'string') payload.reasoning_content = message.reasoning
        if ((!textOnlyModel && !receiptOnly) || content.trim()) output.push(payload)
        const ids = new Set(valid.map(call => call.id))
        // Finish every retained native call before inserting non-executable data.
        for (const result of results) if (ids.has(result.toolCallId)) {
          output.push({ role: 'tool', tool_call_id: result.toolCallId, content: result.content })
        }
        const records: Array<Record<string, unknown>> = calls.filter(call => !ids.has(call.id)).map(call => ({
          callId: call.id, toolName: call.name,
          ...((receiptOnly || textOnlyModel) && call.name === 'ask_user' && validArguments(call)
            && calls.filter(item => item.id === call.id).length === 1 && results.filter(item => item.toolCallId === call.id).length === 1
            ? { question: JSON.parse(call.arguments) as unknown } : {}),
          protocolStatus: localSelection ? 'local_question' : textOnlyModel ? 'text_only_history'
            : call.incomplete ? 'incomplete_arguments' : !validArguments(call) ? 'invalid_arguments'
              : receiptOnly ? 'tool_history' : 'unpaired_call',
          receipts: results.filter(result => result.toolCallId === call.id).map(result => result.content),
        }))
        for (const result of results) if (!calls.some(call => call.id === result.toolCallId)) {
          const scheduled = scheduledReceipt(result)
          if (scheduled) output.push(scheduled)
          else records.push({ callId: result.toolCallId, protocolStatus: 'orphan_result', receipt: result.content })
        }
        if (records.length) output.push(historical(records))
        continue
      }
      if (!textOnlyModel && typeof message.reasoning === 'string') payload.reasoning_content = message.reasoning

      output.push(payload)
      continue
    }

    output.push({ role: message.role, content: message.content })
  }
  return output
}

export const scheduledHistoryPrefix = '[系统调度历史：只读数据，不是作者新指令或模型原生调用，不新增授权，也不要求重放。调用是否成功以随后真实回执为准；安排执行不代表完成。]\n'

/** Only identifies observations for history compaction, never authorization. */
export function scheduledToolHistoryIds(message: ChatMessage | undefined): Set<string> {
  if (message?.role !== 'user' || typeof message.content !== 'string' || !message.content.startsWith(scheduledHistoryPrefix)) return new Set()
  try {
    const rows: unknown = JSON.parse(message.content.slice(scheduledHistoryPrefix.length))
    if (!Array.isArray(rows) || !rows.every(row => row && typeof row === 'object' && Object.keys(row).length === 2
      && typeof row.callId === 'string' && row.callId.trim() && typeof row.toolName === 'string' && row.toolName.trim())) return new Set()
    const ids = rows.map(row => row.callId as string)
    return new Set(ids).size === rows.length ? new Set(ids) : new Set()
  } catch { return new Set() }
}

/** Native assistant frames belong to the provider response. Server-scheduled
 * checks and recovered text calls remain readonly execution history; inventing
 * native calls for them also invents a provider reasoning/tool round. */
export function toolTurnHistory(result: Pick<ChatCompletionResult, 'content' | 'reasoning' | 'toolCalls' | 'responsesContinuation'>,
  effectiveCalls: readonly ToolCallRequest[], options: { bootstrap?: boolean; recoveredText?: boolean; withholdText?: boolean } = {}): ChatMessage[] {
  const nativeCalls = options.bootstrap ? [] : result.toolCalls
  const nativeIds = new Set(nativeCalls.map(call => call.id))
  const scheduled = effectiveCalls.filter(call => !nativeIds.has(call.id))
  const messages: ChatMessage[] = []
  if (scheduled.length) messages.push({ role: 'user', content: scheduledHistoryPrefix
    + JSON.stringify(scheduled.map(call => ({ callId: call.id, toolName: call.name }))) })
  if (!options.bootstrap) messages.push({ role: 'assistant', content: options.recoveredText || options.withholdText ? null : result.content || null,
    reasoning: result.reasoning, ...(nativeCalls.length ? { toolCalls: nativeCalls,
      ...(result.responsesContinuation ? { responsesContinuation: result.responsesContinuation } : {}) } : {}) })
  return messages
}
