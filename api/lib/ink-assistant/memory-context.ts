import type { Note, RecordEntry } from './store.js'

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

export function compact(text: string, limit: number) {
  if (text.length <= limit) return text
  const front = Math.ceil((limit - 1) * .62)
  const tail = limit - front - 1
  return text.slice(0, front).replace(/[\uD800-\uDBFF]$/u, '') + '…' +
    text.slice(-tail).replace(/^[\uDC00-\uDFFF]/u, '')
}

const voice = /^(?:称呼|昵称|交流偏好|语气|回复风格)$/u
type Match = { note: Note; score: number }

// A small, stable top-k avoids sorting or copying the author's full archive.
// Retain enough room for a relevant older decision and the author's voice.
export function selectedNotes(notes: Note[], text: string, limit = 10, includeUnmatched = false) {
  const focus = text.slice(0, 1000).toLowerCase()
  const terms = topicTerms(focus)
  const fold = /\p{Lowercase}/u.test(focus)
  const ranked: Match[] = []
  for (const note of notes) {
    const label = fold ? note.label.toLowerCase() : note.label
    const direct = label.length > 1 && focus.includes(label)
    const personal = note.scope.kind === 'personal'
    const pinned = personal && voice.test(note.label)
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

export function noteContext(notes: Note[], text: string) {
  let remaining = 1280
  const result: string[][] = []
  for (const note of selectedNotes(notes, text)) {
    if (remaining < 100) break
    const personal = note.scope.kind === 'personal'
    // relevantNotes already checked any referenced chapter revision. Only
    // describe the basis and server update time, never its internal IDs.
    const source = note.basis ? '章节版本已核对' : note.origin ? '对话' : '记忆'
    const updated = new Date(note.updated)
    const stamp = Number.isFinite(updated.getTime()) ? source + '，更新于' + updated.toISOString() : source
    const space = remaining - note.label.length - stamp.length
    if (space < 3) break
    const value = compact(note.value, Math.min(space, result.length < 3 ? 384 : 168))
    result.push([personal ? '个人偏好' : '当前作品', note.label, value, stamp])
    remaining = space - value.length
  }
  return result
}

// The unabridged originals remain available for paging and deliberate recall.
// Fit recent pairs independently of manuscript excerpts and the live question.
export function recentPairs(rows: RecordEntry[]) {
  const pairs = []
  let remaining = 1850
  for (let i = rows.length - 1; i >= Math.max(0, rows.length - 6) && remaining >= 110; i--) {
    if (rows[i].accountContext || rows[i].communityPrivate || rows[i].noArchive) continue
    const { turn } = rows[i]
    const limit = Math.min(pairs.length === 0 ? 430 : 210, Math.floor(remaining / 2))
    const stamp = turn.message && Number.isFinite(Date.parse(turn.at)) ? '[' + new Date(turn.at).toISOString() + '] ' : ''
    const message = stamp + compact(turn.message ?? '', limit - stamp.length)
    const answer = compact(turn.reply.text, limit)
    const emoji = turn.reactions?.ink?.emoji
    const question = compact(turn.reactions?.ink?.question ?? '', 100)
    remaining -= message.length + answer.length + question.length
    pairs.push({ message, answer, emoji, question })
  }
  return pairs.reverse()
}
