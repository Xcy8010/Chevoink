import { styleCallIdentity } from './style-selection.js'
import { closedBatchNotice } from './write-batch-progress.js'
import { replacementGuidance } from './replacement-draft.js'
import { planWriteRecoveryMaxChars } from './write-sections.js'
import { stripSerializedAgentToolCalls } from '../../../shared/agent-output.js'
import { stripAssistantHistoryTime } from '../../../shared/agent-author-view.js'
import type { ChatCompletionResult, ChatMessage, ToolCallRequest } from '../ai-service.js'

// A reasoning-only exhaustion has no public answer or native call to carry
// forward. Keep the durable receipt and the executor's continuation instruction.
function emptyContinuation(messages: readonly ChatMessage[], index: number) {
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
export const recoveryExhausted = '模型未能完成下一步，已停止自动重试，进度已保留。'

// Both execution paths allow one correction. Never stop a genuine continuation
// that adds new text, or a completed answer merely because it is short.
export function repeatedOutput(previous: string | undefined, answer: string, finishReason?: string | null) {
  const text = stripAssistantHistoryTime(answer).trim()
  return (!text || finishReason === 'length') && previous === text
}

export function repeatedUnproductiveAnswer(before: ChatMessage[], answer: string, finishReason?: string | null) {
  if (repeatedOutput(previousRecoveryAnswer(before), answer, finishReason)) return true
  // A promise interleaved with exactly the same truncated text is not a
  // continuation. Only look through contiguous saved executor reminders;
  // a user input, successful tool call or changed delivery starts anew.
  const text = stripAssistantHistoryTime(answer).trim()
  if (!text || finishReason !== 'length') return false
  for (let end = before.length; end >= 2; end -= 2) {
    const note = before[end - 1], reply = before[end - 2]
    if (note.role !== 'system' || !/^\[执行器恢复提示 [a-f0-9]{64}\] /u.test(note.content)
      || reply.role !== 'assistant' || reply.toolCalls?.length) break
    if (note.content.includes('原模型输出被截断。') && stripAssistantHistoryTime(reply.content ?? '').trim() === text) return true
  }
  return false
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

// After the ordinary strategies, only a task with a real tool window can
// attempt these. A new tool receipt or author input starts a different turn.
export const nativeCutoffTactics = [
  '先核对当前还缺哪一步，使用一个获准原生工具完成最小有效动作，不重复任何已执行操作。' + replacementGuidance,
  '上一轮没有发出请求。跳过背景分析，只使用一个获准原生工具，沿用已有回执中的对象和版本，只传必需参数。不得重做已保存内容。',
  '只核对尚缺事实的最小范围，用原生调用读取该处或核验先前交付，不要从头调研。已有事实足够时直接提交相应产物。',
] as const

export const nativeCallTactics = [
  '从本轮工具定义中选择与未完成工作直接对应的一项，用实际调用通道发出，不要在正文中演示。',
  '只核对选中工具的必填参数及已有对象标识，省略无关参数。不要复用之前的调用编号，不要伪造结果。',
  '上次没有发出原生工具调用。不要再说明步骤，直接执行未完成的最小动作。若确实缺少必要信息，只提出具体问题。',
] as const

// A completed sentence can still leave an action outstanding. Offer both a
// direct route and a smaller, verifiable one before handing back progress.
export const actionTactics = [...nativeCallTactics, ...nativeCutoffTactics]

const originalObservation = (content: string) => content.replace(/^\[系统\] 重复调用已拦截，本次没有执行。相同工具与参数在当前状态已成功执行，请使用以下既有结果推进下一项；不要重试未变化的目标。\n/u, '')

// A cached reference carries neither a new page nor a new version. Compare
// paired tool evidence, excluding transient call IDs, before resetting the
// strategy. Scan only the recovery suffix, in chronological order.
function readBatch(history: readonly ChatMessage[], end: number) {
  const batch = rejectedBatch(history, end)
  if (!batch || batch.rejected.length) return
  const keys: string[] = []
  for (const call of batch.verified) {
    const page = readPage(call)
    const row = history.slice(batch.index + 1, end).find(r => r.role === 'tool' && r.toolCallId === call.id)
    if (!page || row?.role !== 'tool') return
    keys.push(JSON.stringify([page, row.historyReceipt?.target ?? null, row.historyReceipt?.resultHash ?? originalObservation(row.content)]))
  }
  return { keys, index: batch.index }
}

function sinceNewPage(steps: (string[] | 'repair' | 'todo')[]) {
  const seen = new Set<string>()
  let stage = 0, unchanged = 0
  for (let i = steps.length - 1; i >= 0; i--) {
    const step = steps[i]
    if (step === 'repair') stage++
    else if (step === 'todo') unchanged++
    else for (const key of step) {
      if (!seen.has(key)) { stage = 0; unchanged = 0 }
      seen.add(key)
    }
  }
  return { stage, unchanged }
}

// Only a fully paired, unchanged todo receipt can bridge two executor
// reminders. Neither user text, empty arguments nor a matching tool name
// proves that a list is unchanged. Mixed batches may contain real work.
function unchangedTodoStart(history: readonly ChatMessage[], end: number) {
  let index = end - 1
  while (index >= 0 && history[index].role === 'tool') index--
  const request = history[index]
  if (request?.role !== 'assistant' || !request.toolCalls?.length || request.toolCalls.length !== end - index - 1) return -1
  for (const [offset, call] of request.toolCalls.entries()) {
    const receipt = history[index + 1 + offset]
    if (call.name !== 'todo_write' || call.incomplete || receipt.role !== 'tool' || receipt.toolCallId !== call.id || receipt.argumentRejected) return -1
    const body = originalObservation(receipt.content)
    if (!body.startsWith('<tool_output tool="todo_write">\n待办清单未变更，') || !body.endsWith('\n</tool_output>')) return -1
  }
  return index
}

const todoTactics = [
  '刚才清单没有变化。不要重提清单。先核对首个未完成项实际缺了哪一步。',
  '直接完成那一步原任务，已有内容不要重写。只有取得对应结果才能更新待办。',
  '用当前可用的资料和工具交付最小可核验成果。未获得回执的工作不能标成完成。',
  '如果工作已做完，请对照实际结果和既有待办的原编号，只更新真实变化的状态。',
  '若确实缺少资料或权限，请说明具体缺口。不能用重新创建、取消或虚构进度来绕过。',
  '对照最后的有效交付逐项核实，给出结果或指出尚未完成的具体原因。不要再提交未变化的待办。',
] as const

function actionRecovery(messages: readonly ChatMessage[]) {
  let end = messages.length
  const steps: (string[] | 'repair' | 'todo')[] = []
  while (end >= 2) {
    const note = messages[end - 1], reply = messages[end - 2]
    if (note.role === 'tool') {
      const index = unchangedTodoStart(messages, end)
      if (index >= 0) {
        steps.push('todo')
        end = index
        continue
      }
      const read = readBatch(messages, end)
      if (!read) break
      steps.push(read.keys)
      end = read.index
      continue
    }
    if (reply.role !== 'assistant' || reply.toolCalls?.length || note.role !== 'system'
      || !/^\[执行器恢复提示 [a-f0-9]{64}\] /u.test(note.content)) break
    if (note.content.includes('原回复仅承诺下一步动作') || note.content.includes('本任务已建立的待办仍有未完成项')) steps.push('repair')
    else if (!emptyContinuation(messages, end - 2) && !note.content.includes('原模型输出被截断。')) break
    end -= 2
  }
  return sinceNewPage(steps)
}

export function actionReminderStage(messages: readonly ChatMessage[]) {
  return actionRecovery(messages).stage
}

export function todoCorrection(messages: readonly ChatMessage[]) {
  const unchanged = messages.at(-1)?.role === 'tool' ? actionRecovery(messages).unchanged : 0
  return { tactic: todoTactics[unchanged - 1], exhausted: unchanged > todoTactics.length }
}

export function nativeCallStage(messages: ChatMessage[]) {
  let stage = 0
  for (let i = messages.length - 1; i > 0; i -= 2) {
    const hint = messages[i], answer = messages[i - 1]
    if (hint.role !== 'system' || !/^\[执行器恢复提示 [a-f0-9]{64}\] 上次正文中的工具调用文本没有发出原生工具调用/u.test(hint.content)
      || answer.role !== 'assistant' || answer.toolCalls?.length) break
    stage++
  }
  return stage
}

export function cutoffRecoveryStage(messages: ChatMessage[]) {
  let stage = 0
  for (let i = messages.length - 1; i > 0; i -= 2) {
    const reminder = messages[i], answer = messages[i - 1]
    if (reminder?.role !== 'system' || !/^\[执行器恢复提示 [a-f0-9]{64}\] 原模型输出被截断。/u.test(reminder.content)
      || answer.role !== 'assistant' || answer.content?.trim() || answer.toolCalls?.length) break
    stage++
  }
  return stage
}

export function withCutoffRecovery(messages: ChatMessage[], stage: number): ChatMessage[] {
  const tactic = stage > cutoffRecoveryTactics.length
    ? nativeCutoffTactics[Math.min(stage - cutoffRecoveryTactics.length, nativeCutoffTactics.length) - 1]
    : cutoffRecoveryTactics[stage - 1]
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

// A native attempt or a new page is new evidence. Plain claims after a
// recovery instruction are not. Read this from the persisted frame so a
// different worker cannot restart a spent strategy.
export function writeRepairStage(history: readonly ChatMessage[]) {
  const steps: (string[] | 'repair')[] = []
  for (let end = history.length; end > 0;) {
    const read = readBatch(history, end)
    if (read) { steps.push(read.keys); end = read.index; continue }
    if (isRepairReminder(history[end - 1])) steps.push('repair')
    else if (!emptyContinuation(history, end - 2)) break
    end--
    const answer = history[end - 1]
    if (answer?.role === 'assistant' && !answer.toolCalls?.length) end--
  }
  return sinceNewPage(steps).stage
}

const directRepair = '上一条答复没有写入回执。沿用已核实的目标并用真实保存工具提交完整参数，不能只报告已完成。'
const sectionRepair = '改为只交付尚未保存的最小完整片段，沿用先前的批次与目标。不能覆盖或重复追加已保存的段落。'
const verifyRepair = '对照暂存进度与最后一次成功回执，先核对缺失部分。只补缺口，已完整时按原协议结束批次并核验目标版本。'
const planRepair = [directRepair]
const chapterRepair = [directRepair, '只处理一个已获准的原文目标。按已读取的章节版本调用对应的原生写入工具，完整替换必须保留原稿直到核验完成。']
const continuedRepair = [directRepair, sectionRepair, verifyRepair]

export function writeRepairTactics(names: readonly string[], inProgress: boolean) {
  return inProgress ? continuedRepair : names.every(name => name === 'plan_save') ? planRepair : chapterRepair
}

// Vary the next provider view, not the persisted arguments. One batch
// counts once, independently of its call IDs or number of rejected siblings.
const argumentTactics = [
  '根据最近的字段错误补齐必填项，使用原请求指定的目标。',
  '重新核对字段类型、枚举与嵌套层级，先去掉不必要的可选参数。',
  '只提交一个独立操作，不沿用被拒的对象。只缺少真实标识时先按授权读取。',
  '先完成最小可独立核验的一步。长稿只缩短这次提交，不改变原定交付。',
  '若原方式不可用，按现有权限改用能达成同一目的的工具。无法安全提交就说明缺少的条件。',
] as const

// A long, truncated write can be restructured as an atomic replacement,
// a continuation or a minimal independent section. Schema errors alone
// cannot buy these extra writing steps. A real saved fragment starts anew.
const draftArgumentTactics = [
  '将本次正文缩到一个自然段，暂不生成后续段落的说明。',
  '只提交一个完整句子，核对所有括号与引号闭合后结束本次调用。',
  '从最近已核验的版本边界开始，不重复发送前文和大纲。',
  ...argumentTactics.slice(0, 3), sectionRepair, verifyRepair, ...nativeCutoffTactics,
]

// Compare only selectors of complete reference requests. Call IDs, field
// order and an invalid page size do not distinguish two reads of a page.
// These keys are only for detecting progress, never for routing an operation.
function readPage(call: ToolCallRequest) {
  if (!isDraftReferenceRead(call.name) || call.incomplete) return
  try {
    const args = JSON.parse(call.arguments || '{}')
    if (!args || typeof args !== 'object' || Array.isArray(args)) return
    // Use the selectors supported by each tool. A changing unknown field,
    // blank space around a key or an omitted default cannot create progress.
    const text = (field: string) => typeof args[field] === 'string' ? args[field].trim() || null : null
    const offset = Number.isSafeInteger(args.offset) && args.offset > 0 ? args.offset : 0
    switch (call.name) {
      case 'chapter_read':
        return JSON.stringify([call.name, text('chapterId'), args.chapterOrder ?? null, offset])
      case 'chapter_list_summaries':
        return JSON.stringify([call.name, text('aroundChapterId')])
      case 'plan_read':
        return JSON.stringify([call.name, text('planId'), offset])
      case 'memory_search':
        return JSON.stringify([call.name, text('query'), text('memoryType'), text('atChapterId'), text('viewpointMemoryId')])
      case 'skill_load':
        return JSON.stringify([call.name, text('skillId')])
      default:
        return call.name
    }
  } catch { return }
}

function firstReadAfterRejection(history: readonly ChatMessage[], failure: number, call: ToolCallRequest, readBack: Set<string>) {
  const key = readPage(call)
  if (!key || !readBack.has(key)) return false
  // Do not renew the same failed argument sequence by replaying the cached
  // first page. A new task or successful mutation starts a new context.
  for (let i = failure - 1; i > 0; i--) {
    const receipt = history[i]
    if (receipt.role === 'user') break
    if (receipt.role !== 'tool' || receipt.argumentRejected) continue
    let j = i - 1
    while (history[j]?.role === 'tool') j--
    const source = history[j]
    const prior = source?.role === 'assistant' && source.toolCalls?.find(item => item.id === receipt.toolCallId)
    if (!prior) continue
    if (draftWriters.has(prior.name)) break
    if ((receipt.verifiedRead || receipt.historyReceipt) && readPage(prior) === key) return false
  }
  return true
}

function argumentCorrection(history: readonly ChatMessage[]) {
  let end = history.length, count = 0
  const tactics = pendingRejection(history, end)?.truncated ? draftArgumentTactics : argumentTactics
  while (count <= tactics.length) {
    const previous = pendingRejection(history, end, true)
    if (!previous) break
    // A reference read can complete a prior read, but never an uncommitted
    // write. Only paired success receipts count, not a new call ID or prose.
    if (previous.rejected.every(call => firstReadAfterRejection(history, previous.index, call, previous.readBack))) break
    count++
    end = previous.index
  }
  return { exhausted: count > tactics.length, tactic: tactics[count - 1] ?? '' }
}

export function argumentRecoveryExhausted(history: readonly ChatMessage[]) {
  return argumentCorrection(history).exhausted
}

export function withArgumentRepair(messages: ChatMessage[], active: boolean, history: readonly ChatMessage[] = messages): ChatMessage[] {
  if (!active) return messages
  const recovery = draftCutoffRecovery(history)
  const { tactic } = argumentCorrection(history)
  if (recovery) return [...(recovery.replan ? compactRejectedDrafts(messages) : messages), { role: 'system', content: recovery.guidance + tactic }]
  const rejected = argumentRepairTools(history)
  const batch = rejectedBatch(history, history.length)
  const retry = batch?.names.length && pendingRejection(history, batch.index)
    ? '参数仍未通过校验。逐项对照最近的字段错误与工具定义，从必填字段重新构建，保留原目标、版本和完整内容，不猜测可选值。' : ''
  const plan = rejected.includes('plan_save')
  const detail = plan ? '新建细纲时保留 planKind=detail、已读取的 parentPlanId 和原章节 target。仅截断时按回执临时缩小本次提交，成功后恢复合并相邻小节，按顺序写全再交付。' + replacementGuidance : ''
  const review = rejected.includes('chapter_review_batch')
    ? '批量检查要求至少两章，不要为凑数扩展范围。只有一章时，在授权范围内按原检查类型选 continuity_validate 或 quality_analyze；自定义检查保留原技能和要求。' : ''
  const memory = rejected.includes('memory_save')
    ? '档案按当前定义提供 title、content 和 importance，正文写入 content，不用 name、type、sections 代替。更新时保留已核实的 memoryId；支持小节时只传单个 section 和该节完整内容。不确定先用 memory_search 核对。' : ''
  return [...messages, { role: 'system', content: argumentRepairGuidance + retry + detail + review + memory + tactic }]
}

const draftWriters = new Set(['plan_save', 'chapter_write', 'chapter_append', 'chapter_edit_range'])
const draftReads = new Set(['chapter_read', 'chapter_list_summaries', 'plan_read', 'memory_search', 'volume_list', 'novel_get_context', 'skill_load'])

export function isDraftReferenceRead(name: string) {
  return draftReads.has(name)
}

/** Follow paired server receipts, never tool prose. A confirmed reference
 * read can supply missing fields but does not itself save the draft. */
function rejectedBatch(messages: readonly ChatMessage[], end: number, countClosed = false) {
  let start = end
  while (start > 0 && messages[start - 1].role === 'tool') start--
  const source = messages[start - 1]
  if (source?.role !== 'assistant' || !source.toolCalls?.length || source.toolCalls.length !== end - start) return
  const calls = new Map(source.toolCalls.map(call => [call.id, call.name]))
  const rejectedIds = new Set<string>()
  for (let j = start; j < end; j++) {
    const output = messages[j]
    if (output.role !== 'tool') return
    const name = calls.get(output.toolCallId)
    if (!name || !calls.delete(output.toolCallId)) return
    if (output.argumentRejected && !countClosed && draftWriters.has(name) && closedBatchNotice(output.content)) return
    if (output.argumentRejected) rejectedIds.add(output.toolCallId)
    else if (!(output.verifiedRead || output.historyReceipt) || !isDraftReferenceRead(name)) return
  }
  const rejected = source.toolCalls.filter(call => rejectedIds.has(call.id))
  const truncated = rejected.some(call => call.incomplete && draftWriters.has(call.name))
  const verified = source.toolCalls.filter(call => !rejectedIds.has(call.id))
  return { index: start - 1, verified, names: [...new Set(rejected.map(call => call.name))], rejected, truncated }
}

function pendingRejection(messages: readonly ChatMessage[], end: number, countClosed = false) {
  let reminded = false
  const readBack = new Set<string>()
  while (end > 0) {
    while (isRepairReminder(messages[end - 1]) || emptyContinuation(messages, end - 2)) {
      reminded = true
      end--
      const answer = messages[end - 1]
      if (answer?.role === 'assistant' && !answer.toolCalls?.length) end--
    }
    const batch = rejectedBatch(messages, end, countClosed)
    if (!batch) return
    end = batch.index
    if (batch.names.length) return { ...batch, reminded, readBack }
    if (countClosed) for (const call of batch.verified) {
      const key = readPage(call)
      if (key) readBack.add(key)
    }
  }
}

// Derive the next request from paired rejections, including after a verified
// read. Never parse a truncated payload into executable text or a target.
export function draftCutoffRecovery(messages: readonly ChatMessage[]) {
  const latest = pendingRejection(messages, messages.length)
  const calls = latest?.rejected.filter(call => call.incomplete && draftWriters.has(call.name))
  if (!latest || !calls?.length) return
  const name = calls[0].name
  const size = Math.min(...calls.map(call => call.arguments.length))
  // A new call ID is not a new approach. Allow changing tactics without
  // forcing a replay or converting a sequence of rejections into a pause.
  const prior = pendingRejection(messages, latest.index)
  const repeated = !!prior?.rejected.some(call => call.incomplete && call.name === name)
  const replan = repeated && !correctingToolInput(messages)
  const read = messages.slice(latest.index + 1).some(message => message.role === 'tool'
    && !message.argumentRejected && (message.verifiedRead || message.historyReceipt))
  const route = name === 'plan_save'
    ? '新计划只保存首个完整小节，之后沿用回执的 planId、contentHash 作为 expectedContentHash，mode=append 逐节追加。已有计划只在明确续写时追加。细纲保留 planKind=detail、parentPlanId 和 target。'
    : name === 'chapter_edit_range'
      ? '先用 chapter_read 定位最短唯一原文。逐处提交独立修改，互相依赖的改动仍合并为一次原子替换。'
      : '确认空章才用 chapter_write 写首段，之后用 chapter_append 追加到同一章。已有稿只在明确续写时追加，局部修订可用 chapter_edit_range。'
  const target = planWriteRecoveryMaxChars(size, repeated)
  const limit = target >= 100 ? '建议本次分段正文不超过' + target + '字符。' : ''
  const tactic = replan
    ? '相同参数已经被拒绝，改变做法。' + (read ? '已取得参考回执，直接利用现有材料，不重复读取。' : '先核对保存位置和版本，只在缺少信息时读取对应目标。')
      + '将多个动作拆开，省去可选说明。先交付一个完整句子或最小独立修改，后续从已保存的末尾接着写。若该方式不适用，自主选择其他获准步骤。'
    : repeated ? '单独提交一个自然段或完整句子。' : '只取第一个尚未保存的独立小节，避免在推理中预写全文。'
  const guidance = '上轮写入参数截断，残文没有执行。请重新生成完整参数。' + route
    + '仅对可分段的部分，' + tactic + limit + '一轮一次原生调用，等成功回执后继续未保存部分，直到完成原篇幅。不要同时生成待办、总结或其他调用。'
    + '非空原稿的整份替换必须一次完整、原子写入。不能先覆盖首段、擅自追加、删减原目标或执行残文。' + replacementGuidance
  return { guidance, replan }
}

// Keep the latest receipt in the model view, without changing the stored
// history. Never collapse mixed batches, response bindings or read results.
function compactRejectedDrafts(messages: ChatMessage[]) {
  const seen = new Map<string, Set<string>>()
  const omit = new Set<number>()
  for (let end = messages.length; end > 0;) {
    const batch = rejectedBatch(messages, end)
    if (!batch) break
    const source = messages[batch.index]
    const call = batch.rejected[0]
    if (end === batch.index + 2 && source.role === 'assistant' && !source.responsesContinuation
      && !source.content?.trim() && call?.incomplete && draftWriters.has(call.name)) {
      const receipt = messages[end - 1].content
      if (typeof receipt === 'string') {
        const key = call.name + ':' + receipt
        const inputs = seen.get(key) ?? new Set<string>()
        if (inputs.has(call.arguments)) {
          omit.add(batch.index)
          omit.add(end - 1)
        } else inputs.add(call.arguments)
        seen.set(key, inputs)
      }
    }
    end = batch.index
  }
  return omit.size ? messages.filter((_, i) => !omit.has(i)) : messages
}

export function pendingDraftRepair(messages: readonly ChatMessage[]) {
  const batch = pendingRejection(messages, messages.length)
  if (!batch) return
  const names = batch.names.filter(name => draftWriters.has(name))
  if (names.length) return { names, truncated: batch.truncated, reminded: batch.reminded }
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

/** A replayed failure still means work is outstanding even when it must
 * not be used to force another request. */
export function hasRejectedToolBatch(messages: readonly ChatMessage[]) {
  return Boolean(rejectedBatch(messages, messages.length)?.names.length)
}

/** A reminder belongs to the rejected call it follows. Replayed receipts
 * cannot request more work. Gateways can reuse an ID with corrected input. */
export function argumentRepairTools(messages: readonly ChatMessage[]): string[] {
  const batch = rejectedBatch(messages, messages.length)
  if (!batch?.names.length) return []
  const previous = pendingRejection(messages, batch.index)
  if (!previous) return batch.names
  const prior = new Map(previous.rejected.map(call => [call.id, call]))
  return [...new Set(batch.rejected.filter(call => {
    const old = prior.get(call.id)
    return !old || old.name !== call.name || old.arguments !== call.arguments || old.incomplete !== call.incomplete
  }).map(call => call.name))]
}

// Compare inputs only for choosing a recovery tactic, never for execution.
function correctionKey(call: ToolCallRequest) {
  let args = call.arguments.trim()
  try {
    args = JSON.stringify(JSON.parse(args), (_, value) => value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])) : value)
  } catch { /* Malformed JSON remains opaque. */ }
  return JSON.stringify([call.name, Boolean(call.incomplete), args])
}

/** Keep guiding every fresh rejection. Only a changed attempt can force
 * another call or defer research stagnation. IDs and A/B cycles do not count. */
export function correctingToolInput(messages: readonly ChatMessage[]) {
  const batch = rejectedBatch(messages, messages.length)
  if (!batch?.names.length) return false
  let previous = pendingRejection(messages, batch.index)
  if (!previous) return true
  const unseen = new Set(batch.rejected.map(correctionKey))
  while (previous) {
    for (const call of previous.rejected) unseen.delete(correctionKey(call))
    if (!unseen.size) return false
    previous = pendingRejection(messages, previous.index)
  }
  return true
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
        const localSelection = Boolean(message.coverSelectionSource || calls.length === 1 && styleCallIdentity(calls[0]))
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
