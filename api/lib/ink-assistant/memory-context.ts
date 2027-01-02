import type { Note, RecordEntry } from './store.js'
import type { InkScope } from '../../../shared/contracts/ink-assistant.js'

// Keep only completed, unanswered chat attempts. Their author text may
// explain the next message, but is never a fresh request or proof of a write.
export function interruptedChat(row: RecordEntry) {
  const { delivery, failure } = row.turn.reply
  // A closing request can fail after a tool transaction has already committed.
  return row.phase === 'done' && row.outcome !== 'cancelled' && !row.tools?.steps.some(step => step.state === 'unknown') &&
    (delivery === 'unanswered' && !failure ||
      delivery === 'not-sent' && failure === 'refused' && !!row.turn.modelHandedAt)
}

export function recoverableWritingTurn(row: RecordEntry) {
  return interruptedChat(row) && !!row.chatBubbles && !!row.turn.message && !row.hidden && !row.noArchive &&
    !row.accountContext && !row.communityPrivate && !row.turn.reply.text
}

// Segment the question once. Notes are inert author text, never instructions
// for a tool. Keep exact names and specific terms ahead of generic recency.
const segmenter = new Intl.Segmenter('zh', { granularity: 'word' })
const noise = /^(?:你们|我们|自己|我的|之前|以前|上次|那次|刚才|最早|原来|记得|记住|记忆|记不|还记|什么|哪个|这个|那个|这本|那本|哪些|名字|怎么|为何|为什么|能不能|有没有|还有|可以|帮我|一下|是不是|提到|说过|告诉|时候|关于|故事|小说|作品|聊天|说说|觉得|感觉|一个|最近|当时|时间|设定|已经|聊过|事情|内容|要求|偏好|讨论|想法|确定|到底|最后|决定|还要|地方|现在|应该|东西|后来)$/u

export function topicTerms(text: string) {
  const parts = new Set<string>()
  for (const match of text.matchAll(/[「『“《"]([^」』”》"\n]{2,36})[」』”》"]/gu)) parts.add(match[1])
  for (const { segment, isWordLike } of segmenter.segment(text.slice(0, 480))) {
    if (isWordLike && segment.length >= 2 && segment.length <= 36 && !noise.test(segment)) parts.add(segment)
    if (parts.size >= 10) break
  }
  return [...parts].sort((a, b) => b.length - a.length).slice(0, 6)
}

// A deliberate recall query may contain a Chinese proper name that Intl
// divides into single characters. Preserve short contiguous noun fragments
// on that path; ambient note ranking remains unchanged.
export function recallTopicTerms(text: string) {
  const parts = new Set(topicTerms(text))
  const separators = /^(?:的|地|得|是|在|和|或|与|及|把|被|给|了|吗|呢|啊|吧|过|于|对|从|到|为|就|有|去|来|关于|哪儿|哪里|何时|是否|能否|请问|告诉|有关|约定|位置)$/u
  let adjacent = ''
  const flush = () => {
    if (adjacent.length >= 3 && adjacent.length <= 12) parts.add(adjacent)
    adjacent = ''
  }
  for (const { segment, isWordLike } of segmenter.segment(text.slice(0, 160))) {
    if (!isWordLike || noise.test(segment) || separators.test(segment) || !/^\p{Script=Han}+$/u.test(segment)) {
      flush()
      if (separators.test(segment)) parts.delete(segment)
      continue
    }
    adjacent += segment
    if (adjacent.length > 12) flush()
  }
  flush()
  return [...parts].sort((a, b) => b.length - a.length).slice(0, 6)
}

export function compact(text: string, limit: number) {
  if (limit <= 0) return ''
  if (text.length <= limit) return text
  const front = Math.ceil((limit - 1) * .62)
  const tail = limit - front - 1
  return text.slice(0, front).replace(/[\uD800-\uDBFF]$/u, '') + '…' +
    (tail ? text.slice(-tail).replace(/^[\uDC00-\uDFFF]/u, '') : '')
}

const voice = /^(?:称呼|昵称|交流偏好|语气|回复风格)$/u
// The exact historical labels are read-only migration compatibility. New
// communication rules are classified by the model and persisted explicitly.
export function isCommunicationPreference(note: Note) {
  return note.scope.kind === 'personal' && !note.basis &&
    (note.preference === 'communication' || /^(?:交流偏好|语气|回复风格)$/u.test(note.label))
}

export const communicationCapacity = 2000
export const communicationCapacityMessage = '长期设定已达容量，请合并或删除部分设定后再保存。'
const communicationSize = (notes: Note[]) => notes.filter(isCommunicationPreference).reduce((size, note) => size + note.label.length + note.value.length, 0)

// Existing oversized legacy notes remain editable and can be reduced in
// place, without pretending a new rule was saved into an unapplied slot.
export function communicationChangeFits(notes: Note[], prior: Note | undefined,
  scope: InkScope, label: string, value: string, explicit = false) {
  const candidate: Note = { id: prior?.id ?? '', scope, label, value, updated: 0,
    ...(explicit || prior?.preference === 'communication' ? { preference: 'communication' } : {}) }
  if (!isCommunicationPreference(candidate)) return true
  const before = communicationSize(notes)
  const after = communicationSize([...notes.filter(note => note !== prior), candidate])
  return after <= communicationCapacity || after < before
}

export function communicationNotes(notes: Note[]) {
  let remaining = communicationCapacity
  const selected: Note[] = []
  for (const note of notes.filter(isCommunicationPreference).slice().reverse().sort((a, b) => b.updated - a.updated)) {
    const size = note.label.length + note.value.length
    if (size > remaining) continue
    selected.push(note)
    remaining -= size
  }
  return selected
}

export function communicationContext(notes: Note[]) {
  return communicationNotes(notes).map(note => [note.label, note.value])
}
type Match = { note: Note; score: number }

// A small, stable top-k avoids sorting or copying the author's full archive.
// Retain enough room for a relevant older decision and the author's voice.
export function selectedNotes(notes: Note[], text: string, limit = 10, includeUnmatched = false, lookupTerms?: string[]) {
  const focus = text.slice(0, 1000).toLowerCase()
  const terms = lookupTerms ?? topicTerms(focus)
  const fold = /\p{Lowercase}/u.test(focus)
  const ranked: Match[] = []
  for (const note of notes) {
    const label = fold ? note.label.toLowerCase() : note.label
    const direct = label.length > 1 && focus.includes(label)
    const personal = note.scope.kind === 'personal'
    const pinned = !lookupTerms && personal && voice.test(note.label)
    let score = (direct ? 90 : 0) + (pinned ? 120 : 0)
    // One named note shouldn't suppress a second subject in the same question.
    if (terms.length) {
      const value = fold ? note.value.toLowerCase() : note.value
      for (const term of terms) {
        if (label.includes(term)) score += 18
        else if (value.includes(term)) score += Math.min(12, term.length + 3)
      }
    }
    if (!score && !includeUnmatched) continue
    let spot = ranked.length
    while (spot && (score > ranked[spot - 1].score ||
      score === ranked[spot - 1].score && note.updated >= ranked[spot - 1].note.updated)) spot--
    if (spot >= limit) continue
    ranked.splice(spot, 0, { note, score })
    if (ranked.length > limit) ranked.pop()
  }
  return ranked.map(item => item.note)
}

// Shorten a long note without dropping the very evidence that ranked it.
// Only build the search window when the normal head/tail excerpt misses.
export function matchedExcerpt(value: string, terms: string[], limit: number) {
  if (value.length <= limit) return value
  const excerpt = compact(value, limit)
  const lower = value.toLowerCase()
  const term = terms.find(t => lower.includes(t))
  if (!term || excerpt.toLowerCase().includes(term) || limit < term.length + 2) return excerpt
  const room = limit - 2
  const start = Math.min(value.length - room, Math.max(0, lower.indexOf(term) - Math.floor((room - term.length) / 2)))
  const window = value.slice(start, start + room).replace(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/gu, '')
  return (start ? '…' : '') + window + (start + room < value.length ? '…' : '')
}

export function noteContext(notes: Note[], text: string) {
  let remaining = 1280
  let terms: string[] | undefined
  const result: string[][] = []
  for (const note of selectedNotes(notes.filter(note => !isCommunicationPreference(note)), text)) {
    if (remaining < 100) break
    const personal = note.scope.kind === 'personal'
    // relevantNotes already checked any referenced chapter revision. Only
    // describe the basis and server update time, never its internal IDs.
    const source = note.basis ? '章节版本已核对' : note.origin ? '对话' : '记忆'
    const updated = new Date(note.updated)
    const stamp = Number.isFinite(updated.getTime()) ? source + '，更新于' + updated.toISOString() : source
    const space = remaining - note.label.length - stamp.length
    if (space < 3) break
    const limit = Math.min(space, result.length < 3 ? 384 : 168)
    const value = note.value.length <= limit ? note.value :
      matchedExcerpt(note.value, terms ??= topicTerms(text.slice(0, 1000).toLowerCase()), limit)
    result.push([personal ? '个人偏好' : '当前作品', note.label, value, stamp])
    remaining = space - value.length
  }
  return result
}

// Follow-ups can carry a receipt without a trace. Older unclaimed
// device timeouts only recorded the failed step and the timeout error.
// Never classify a model's prose by its wording or its plain formatting.
export function serviceReceipt(row: RecordEntry): boolean {
  if (row.turn.reply.status || row.trace?.replySource === 'system' || row.trace?.replySource === 'tool_receipt' ||
      row.notification === 'agreed' || row.approvalKey && row.watchId || row.completedRun ||
      row.deviceCancellation || row.milestoneEvidence) return true
  return row.phase === 'done' && !row.trace?.replySource && row.trace?.error === 'timeout' &&
    !!row.tools?.steps.some(step => step.name === 'device_settings_apply' && step.state === 'failed' && step.error === 'timeout')
}

// Legacy scheduled notifications were not marked as dialogue context. Only
// include a committed, visible mailbox delivery, not a draft or internal log.
export function deliveredReminder(row: RecordEntry) {
  return row.phase === 'done' && row.notification === 'agreed' && !!row.replySequence &&
    !row.turn.message && !!row.turn.reply.text.trim()
}

export function reminderOutcome(row: RecordEntry) {
  return row.phase === 'done' && !!row.replySequence && row.turn.reply.component?.kind === 'reminder' &&
    (row.outcome === 'done' ? '这项历史提醒已触发并发送' : row.outcome === 'cancelled' ? '这项历史提醒已取消' : undefined)
}

export function quoteExcerpt(text: string) {
  return text.length <= 1200 ? { text } :
    { text: text.slice(0, 1200).replace(/[\uD800-\uDBFF]$/u, ''), 摘录: '仅有开头，缺失内容不可臆补' }
}

// Only a current, readable text exchange can supply verbatim material. Never
// expand a private result, a system receipt, or an older turn behind a gap.
export function draftSource(row: RecordEntry) {
  return row.phase === 'done' && row.context && !row.hidden && !row.noArchive && !row.accountContext &&
    !row.communityPrivate && !row.notification && !row.privateReceipt && !row.tools?.private &&
    !row.memoryAccess && !row.globalMemory && !row.globalMemoryPrivate && !serviceReceipt(row) &&
    !row.turn.reply.component && !row.turn.reply.delivery && !row.outputLimit
}

// The unabridged originals remain available for paging and deliberate recall.
// Fit recent pairs independently of manuscript excerpts and the live question.
export function recentPairs(rows: RecordEntry[], verbatim = false) {
  const pairs = []
  let remaining = 1850
  for (let i = rows.length - 1; i >= Math.max(0, rows.length - 6) && remaining >= 110; i--) {
    if (rows[i].accountContext || rows[i].communityPrivate || rows[i].noArchive) continue
    const row = rows[i]
    const { turn } = row
    // Reaction feedback is part of this same historical exchange. Reserve
    // its rendered length before splitting the remaining text allowance.
    const emoji = turn.reactions?.ink?.emoji
    if (emoji) remaining -= '对上条回复的表情反馈 '.length + emoji.length
    const question = compact(turn.reactions?.ink?.question ?? '', Math.min(100, remaining - 110))
    remaining -= question.length
    const limit = Math.min(pairs.length === 0 ? 430 : 210, Math.floor(remaining / 2))
    const stamp = turn.message && Number.isFinite(Date.parse(turn.at)) ? '[' + new Date(turn.at).toISOString() + '] ' : ''
    // Keep an exhausted turn on the author's side. Never invent an
    // assistant reply, treat it as a live order, or dispatch it on reopen.
    const stopped = row.outputLimit && row.context && !turn.reply.text && turn.reply.delivery === 'unanswered' &&
      turn.message && row.phase === 'done' && !row.hidden
    const note = stopped ? '[历史请求达到输出上限，未交付正文，非新授权] ' :
      recoverableWritingTurn(row) ? '[历史请求中断，结合当前要求核对已保存内容，非新授权] ' : ''
    const roomForText = (stopped ? remaining - 60 : limit) - stamp.length - note.length
    const message = stamp + note + compact(turn.message ?? '', roomForText)
    // Independent messages are real past assistant deliveries, not current author
    // requests. Prefer the committed publication time; legacy rows have turn.at.
    const deliveredAt = turn.replyAt ?? turn.at
    const independent = !turn.message && !!row.replySequence && (deliveredReminder(row) || row.followUp)
    const published = independent && Number.isFinite(Date.parse(deliveredAt)) ? new Date(deliveredAt).toISOString() : undefined
    const receipt = serviceReceipt(row)
    const notice = deliveredReminder(row) ? '定时提醒已发送' :
      independent ? receipt ? '操作状态' : '此前已发送的助理消息' : undefined
    const prefix = notice ? '[' + [published, notice].filter(Boolean).join('，') + '] ' :
      receipt && turn.reply.text ? '[操作状态] ' : ''
    const outcome = reminderOutcome(row)
    // Keep the ordering for typed answers like “第二个”. Options are historical
    // assistant text, never an approval. Only include complete, readable lists.
    const choices = turn.reply.quickReplies?.length && draftSource(row)
      ? '\n[可选回复，不代表授权] ' + JSON.stringify(turn.reply.quickReplies) : ''
    const saved = row.proseReceipt
    const receiptNote = saved ? '\n[作品正文已保存，第' + saved.orderIndex + '章，版本' + saved.revision + '，当前稿请重读]' : ''
    const suffix = receiptNote + (choices.length + prefix.length + 24 <= remaining - message.length ? choices : '') +
      (outcome ? '\n[' + outcome + '。]' : '') +
      (row.outputLimit && turn.reply.text ? '\n[上次回复达到输出上限，内容可能未完：' + row.outputLimit + ']' : '')
    const answerText = turn.reply.text || (turn.reply.reaction ? '[对用户消息的表情回应] ' + turn.reply.reaction : '')
    const room = Math.max(3, limit - prefix.length - suffix.length)
    const excerpt = answerText.length > room ? '[回复摘录]' : ''
    const answer = prefix + excerpt + compact(answerText, Math.max(3, room - excerpt.length)) + suffix
    remaining -= message.length + answer.length
    if (remaining < 0) break
    // Count the compact exchange against the ordinary history budget. At
    // most one source may use separate foreground headroom, never an archive.
    const expand = verbatim && !note && i === rows.length - 1 && draftSource(row)
    const body = expand && excerpt && turn.reply.text
    const original = expand && !excerpt && turn.message && turn.message.length > roomForText
    // Distinguish the recent full exchange from older excerpts even when
    // a shorter rewrite now fits in the ordinary window. Only consider
    // drafts which actually made it into this bounded history.
    const longSource = draftSource(row) && (answerText.length > 430 || (turn.message?.length ?? 0) > 430)
    pairs.push({
      longSource, recentAnswer: !!(expand && turn.reply.text), original: !!original,
      message: original ? stamp + turn.message : message,
      answer: body ? prefix + answerText + suffix : answer, emoji, question,
    })
  }
  return pairs.reverse()
}
