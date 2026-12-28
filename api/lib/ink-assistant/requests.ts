import type { InkAction, InkReply } from '../../../shared/contracts/ink-assistant.js'
import { maskAuthorQuotations } from '../../../shared/author-quotation.js'
import type { Account, RecordEntry } from './store.js'
import { watchCondition } from './book-attention.js'
import { visibleNotes } from './memory.js'
import { appointmentLabel, scheduleRequest, type ScheduleContext } from './schedule.js'

export { reminderInstant } from './schedule-clock.js'
export { addressedText } from '../../../shared/ink-work-intent.js'

const personal = { kind: 'personal' } as const

type Chat = Extract<InkAction, { kind: 'chat' }>
type FollowUp = RecordEntry['privateQuestion']
type Request = InkAction | (InkReply & { privateQuestion?: FollowUp }) | undefined
function valid(raw: string, max: number) {
  return !!raw.trim() && raw.trim().length <= max && !/[\r\n\0]/u.test(raw)
}

function nameReply(s: string, account: Account): Request {
  const short = s.replace(/(?:就好|就行|吧)$/u, '').trim()
  // Short, name-like answers only. Ordinary first messages are chat.
  if (/^(?:[阿小老][\p{Script=Han}]{1,2}|[\p{Script=Han}]老师|([一-龥])\1|[A-Z][a-z]{1,15})$/u.test(short)
    && !/^(?:小墨|小伙伴|小助手|小朋友|老师|老实说|谢谢|哈哈|呵呵|嗯嗯|好好|Hi|Hey|Hello|Thanks|Okay|Yes|No)$/iu.test(short)
    && short !== account.profile?.name) {
    return { kind: 'remember', scope: personal, version: account.version, label: '称呼', value: short }
  }
}

// Only the author's current direct request can change the assistant's
// public display name. "叫我…" names the author; "我叫你…" names the assistant.
function assistantName(input: string) {
  const s = input.replace(/^(?:麻烦|请|帮我)[，,\s]*/u, '').replace(/[。！!~～]+$/u, '').trim()
  const prefix = /^(?:从现在(?:开始|起)|从今往后|从今(?:天)?起|以后|今后|往后)[，,\s]*/u
  const request = s.replace(prefix, '')
  const direct = /^(?:你(?:以后|今后|从现在起|从今天起)(?:就)?叫(?!我)|你就叫(?!我)|我(?:以后|今后)(?:就)?叫你|(?:给你|你(?:以后|今后)?)(?:改名|改个名字?)(?:为|叫|成)|(?:把|将)?你的(?:名字|昵称|名称)(?:改成|改为|换成|设为|设置为|以后叫|就叫))\s*(.+)$/u.exec(request)
  const short = request !== s || /吧$/u.test(s) ? /^(?:你叫(?!我)|我(?:就)?叫你)\s*(.+)$/u.exec(request) : null
  const directive = direct ?? short
  if (!directive) return
  const raw = directive[1].replace(/(?:吧|就好|就行|好了)$/u, '').trim()
  const quoted = /^(?:「([^」]+)」|“([^”]+)”|"([^"]+)"|'([^']+)')$/u.exec(raw)
  const name = (quoted?.slice(1).find(Boolean) ?? raw).trim()
  if (!valid(name, 24) || !/^[\p{L}\p{N}][\p{L}\p{N}\p{M}·_.\- ]*$/u.test(name)) return
  if (!quoted && (/^(?:我|你|他|她|它|谁|什么|啥|怎么|哪|这个|那个|别人|大家|人家|角色|主角|不|别|帮|写|看|做|改|把|发|去|读|查|提醒|画|一声|一下|起床|外卖)/u.test(name)
    || /(?:吗|呢|么|如何|怎么样|好不好|行不行|好听|合适|可以|还是|或者|的时候|过来|出去|回来|去做|帮我|提醒我)/u.test(name))) return
  return name
}

const authorName = /^(?:你(?:以后|今后|从现在起)|(?:以后|今后|从现在起)?你?)(?:就|请)?(?:叫我|喊我|称呼我|可以叫我|我叫)\s*([\p{L}\p{N}·_.\- ]{1,20}?)(?:吧|就好|就行)?$/u

// A question can be sent without punctuation, including as the first half
// of a combined nickname and voice request.
export function authorNickname(s: string) {
  const name = authorName.exec(s)?.[1].trim()
  if (!name) return
  const value = name.replace(/\s/gu, '')
  if (/^(?:你|他|她|它|别|不要|去|要|记得|明天|今天|起床|写|改|看|做|准备|帮|把|打开|谁|什么|啥|怎么|哪|几|多少)/u.test(value)
    || /(?:吗|呢|么|怎么样|如何|好不好|对不对|行不行|可以不|还是.+|是不是)$/u.test(value)) return
  return name
}

// This distinguishes a manuscript target from a correction of a remembered
// fact. It makes no decision about permission to edit (even “不要保存正文”
// refers to a manuscript). Do not infer an editing target from a book title.
export function isManuscriptCorrection(text: string) {
  const direct = text.trim().replace(/^(?:麻烦你?|请你?|帮我|替我|给我)[，,\s]*/u, '')
  if (!/^(?:我)?(?:更正|改)一下/u.test(direct)) return false
  const { masked, quoted } = maskAuthorQuotations(direct)
  const target = masked.replace(/\s/gu, '').replace(/^(?:我)?(?:更正|改)一下[，,：:]*/u, '')
  const book = /^(?:这本书|本书|这部作品|当前作品)/u
  const body = target.replace(book, '').replace(/^(?:里的?|中的?|的)?[，,：:]*/u, '')
  if (/^(?:把|将)?(?:第[零〇一二三四五六七八九十百千万两\d]+[卷章]|[这那本上下一前后原][卷章]|(?:这个|这份|当前的?)?(?:正文|章节|[书文]稿|稿子|大纲|细纲|章纲))/u.test(body)) return true
  if ((book.test(target) || quoted.some(q => q.kind === 'title')) && /^(?:结尾|开头|书名|标题|简介|段落|台词)/u.test(body)) return true
  return /(?:保存|写入|存入|追加|覆盖|替换|改写|修订|润色|重写)(?:到|进)?(?:正文|章节|书稿|大纲|细纲|章纲)/u.test(body)
}

export function nonMemoryCorrection(text: string) {
  return /^(?:我)?(?:改|更正)一下/u.test(text) &&
    (isManuscriptCorrection(text) || /[?？]|例如|比如|假设|举例|示例|例子|仅供参考|怎么样|好不好|吗$|保存|写入|存入|提交|改稿/u.test(text))
}

// Recognize only a direct instruction authored in the current message.
// No history, manuscript, emoji, assistant text or quoted reply is parsed.
export function privateRequest(input: Chat, account: Account, now: number, previous?: ScheduleContext): Request {
  const { novelId } = input
  const version = account.version
  const s = input.text.trim().replace(/^(?:麻烦你|请你|请|帮我)[，,\s]*/u, '').replace(/[。！!~～]+$/u, '').trim()
  if (/[\n\r]/u.test(s) || !s) return
  const agreements = account.agreements.filter(item => !item.novelId || item.novelId === novelId)
  if (/^(?:看下|看看|列出|我(?:还)?有)?(?:哪些|什么|所有|我的)?(?:定时提醒|提醒(?:事项|和关注)?|订好(?:的)?提醒)(?:了|呢|吗|[？?])*$/u.test(s)) {
    const lines = agreements.map(a => appointmentLabel(a) + ' · ' + a.text)
    return { text: lines.length ? lines.join('\n\n') : '目前还没有约好的提醒。' }
  }
  if (/[？?]$/.test(s)) return
  if (previous?.kind === 'subject' || previous?.kind === 'agreement' || previous?.kind === 'timezone' || previous?.kind === 'quiet') {
    return scheduleRequest(s, input, account, now, previous)
  }
  if (account.profile) {
    const name = assistantName(input.text.trim())
    if (name) return { kind: 'profile', name, look: account.profile.look, version }
  }
  const condition = watchCondition(s)
  if (condition) return novelId ? { kind: 'watch', text: condition, novelId } : { text: '想让我留意哪部作品？' }
  const scheduled = scheduleRequest(s, input, account, now, previous)
  if (scheduled) return scheduled
  if (previous?.kind === 'name') {
    const completed = nameReply(s, account)
    if (completed) return completed
  }
  const watch = /^(?:帮我|替我)?(?:盯着|留意一下|盯一下|持续关注|关注一下|留意|关注)(?:这本书|这部作品)?[，,：:\s]*(.+)$/u.exec(s)
  if (watch) {
    if (!novelId) return { text: '要留意哪本书？在那本书里告诉我就行。' }
    return valid(watch[1], 160) ? { kind: 'watch', novelId, text: watch[1].trim() } : { text: '最需要我留意的是哪一点？' }
  }
  const forget = /^(?:忘掉|忘记|不要再记|清除记忆)[，,：:\s]*(?:之前的)?(.+)$/u.exec(s)
  if (forget) {
    const key = forget[1].trim()
    const personalOnly = key.startsWith('我的')
    const matches = visibleNotes(account.notes, novelId).filter(n => {
      if (n.scope.kind === 'work') return !personalOnly && (n.label === key || n.value === key)
      return n.label.replace(/^我的/u, '') === key.replace(/^我的/u, '') || n.value === key
    })
    return matches.length === 1 ? { kind: 'forget', noteId: matches[0].id, version }
      : { text: '要忘掉哪一条？把那句话发给我就行。' }
  }
  if (authorName.test(s.split(/[，,。]/u, 1)[0])) {
    const value = authorNickname(s)
    if (value) return { kind: 'remember', scope: personal, version, label: '称呼', value }
    return
  }
  const style = /^(?:记住[，,：:\s]*)?(?:以后|今后|和我聊天时|跟我说话时|给我汇报时)[，,\s]*(.{1,180})$/u.exec(s)
  if (style && /语气|称呼|跟我说话|回复|先说结论|简短|亲切|幽默|温柔|直接一点|聊天|汇报|口吻/u.test(style[1])) {
    return { kind: 'remember', scope: personal, version, label: '交流偏好', value: style[1] }
  }
  const setting = /^(?:记住|记一下|记下|改一下|更正一下|改个设定)[，,：:\s]*(这本书里|这本书的设定|这本书|本书设定|作品设定|人物关系)?[，,：:\s]*(.+)$/u.exec(s)
  if (!setting || !valid(setting[2], 640)) return
  const fact = setting[2].trim()
  const correction = /^(?:改|更正)一下/u.test(s)
  if (correction && (nonMemoryCorrection(s) || /^[“「『"‘']/u.test(fact))) return
  const isPersonal = !setting[1] && /^(?:我喜欢|我不喜欢|我的喜好|我的笔名|我的习惯|我的偏好)/u.test(fact)
  if (isPersonal) {
    const label = fact.match(/^我(?:的)?(?:不?喜欢|喜好|笔名|习惯|偏好)/u)![0]
    return { kind: 'remember', scope: personal, version, label, value: fact }
  }
  const named = /^([^，。：:,\s]{1,24}?)(?:是|在|从|的|[：:])/u.exec(fact)
  const explicit = Boolean(setting[1]) || s.startsWith('改个设定')
  // A possessive such as “这个场景的结尾” identifies an object, not a fact.
  if (correction && !/设定|人物关系/u.test(setting[1] ?? '') && !/^[^，。：:,\s]{1,24}(?:是|在|从|改为|改成|[：:]).+/u.test(fact)) return
  if (!novelId) return { text: '这条设定属于哪本书？在那本书里告诉我吧。' }
  if (!explicit && !named) return
  const specific = /^(?:他|她|它|他们|她们)$/u.test(named?.[1] ?? '') ? undefined : named?.[1]
  const prior = visibleNotes(account.notes, novelId).filter(note => note.scope.kind === 'work')
  const label = specific ?? (/^改|^更正/u.test(s) && prior.length === 1 ? prior[0].label : fact.slice(0, 24))
  return { kind: 'remember', scope: { kind: 'work', novelId }, label, value: fact, version }
}
