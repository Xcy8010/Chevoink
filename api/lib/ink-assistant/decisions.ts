import type { InkAction, InkReply } from '../../../shared/contracts/ink-assistant.js'
import { isSensitiveMemory } from '../agent/sensitive-memory.js'
import { privateAccountValue } from './account-insights.js'
import { sameScope } from './memory.js'
import { topicTerms } from './memory-context.js'
import { authorNickname, nonMemoryCorrection } from './requests.js'
import type { Account, Note, RecordEntry } from './store.js'
import type { StudioBridge } from './workspace.js'

type Save = Extract<InkAction, { kind: 'remember' }> & { basisId?: string }
type Forget = Extract<InkAction, { kind: 'forget' }>
export type Decision = { main: Save; voice?: Save }
const personal = { kind: 'personal' } as const
const hypothetical = /[?？\r\n“”「」『』"‘’]|(?:如果|假如|假设|比如|例如|试试|要不|备选|或许|没想好|想了想再|也许|可能|说不定|你觉得|怎么样|吗$|好不好|暂时|这次|今天先|这一次|台词|示例|角色说|他说|她说|文中说|这句话|帮我改|不要记|别记|不必记|仅限|先别|不确定|考虑一下|想试|没决定)/u
const task = /(?:帮我|代我|替我|记得提醒|改正文|改稿|重写|发给|交给|联网|执行|打开|搜索|帮忙|发消息|画一张|生成一张|通知我|创建|充值|付款|购买|重置卡|删除|权限|授权)/u

export function noLongTermMemory(text: string) {
  const raw = text.normalize('NFKC').replace(/[\p{Cf}\s]/gu, '')
  return /(?:不(?:要|用|许|必|想|需要|愿|允许|想让你|希望你)?|别|勿|禁止|无需|请勿|不准)(?:你|给我|替我|再){0,3}(?:把.{0,28})?(?:放进|写进|加入|存入|当成|形成|长期|永久|再){0,3}(?:保存|记住|记下|记录|留存|留下记忆|存档|记到|入库|长期记忆|记忆里|记在|记[，。,!！]?$)/u.test(raw)
    || /(?:仅限|只在|只限)(?:本次|这次|这轮|今天|这段|当前)(?:聊天|对话|会话|有效)|(?:临时|私密|无痕)(?:聊天|对话|模式)/u.test(raw)
}

export function privateMemory(text: string) {
  return isSensitiveMemory(text) || privateAccountValue(text)
}

function clean(text: string) {
  return text.trim().replace(/^(?:请你?|麻烦你|帮我)[，,\s]*/u, '').replace(/[。！!~～]+$/u, '').trim()
}

export function retractPreference(account: Account, text: string): Forget | undefined {
  const s = clean(text)
  const label = /^(?:(?:把)?(?:语气|回复风格|交流方式|聊天风格|口吻)(?:调|改|恢复)(?:成|到)?默认(?:的)?|恢复默认(?:的)?(?:语气|回复风格|交流方式|聊天风格|口吻))$/u.test(s)
    ? '交流偏好' : /^(?:忘掉|忘了|忘记|不要再用|别再用)(?:刚才|之前|原来)?(?:的)?(?:那个|这个)?(?:对我的|我的)?称呼(?:吧)?$/u.test(s)
      ? '称呼' : undefined
  const note = label && account.notes.find(n => n.scope.kind === 'personal' && n.label === label)
  if (note) return { kind: 'forget', noteId: note.id, version: account.version }
}

// Explicit first-person preferences are private. A new like should not
// overwrite every other unrelated like under a generic “我喜欢” key.
export function preferenceLabel(fact: string) {
  const like = /^我(?:最|更|很|一直|特别)?不?喜欢(?:的是|的)?(.+)$/u.exec(fact)
  if (like) return '喜好·' + like[1].trim().slice(0, 40)
  return undefined
}

function preference(s: string, version: number): Decision | undefined {
  const paired = /^(?:以后|今后|从现在起)?(?:请)?((?:叫我|喊我|称呼我)[^，,。]+)[，,。]\s*(.{2,180})$/u.exec(s)
  if (paired && /汇报|回复|聊天|语气|先说|表情|重点|详细|称呼|简短|口吻/u.test(paired[2])) {
    const value = authorNickname(paired[1])
    if (!value) return
    return {
      main: { kind: 'remember', version, label: '称呼', scope: personal, value },
      voice: { kind: 'remember', version, label: '交流偏好', scope: personal, value: paired[2].trim() },
    }
  }
  if (/^(?:以后|今后|从现在起|跟我(?:聊天|说话)(?:时)?|给我汇报时)/u.test(s) &&
    /汇报|回复|聊天|语气|先说|表情|emoji|口吻|简短|亲切|幽默|温柔|直接一点/iu.test(s)) {
    const value = s.replace(/^(?:以后|今后|从现在起|跟我(?:聊天|说话)(?:时)?|给我汇报时)[，,\s]*/u, '')
    if (value.length > 1 && value.length <= 180) return { main: { kind: 'remember', scope: personal, version, label: '交流偏好', value } }
  }
  if (s.length > 140 || /(?:主人公|主角|凶手|伏笔|台词|角色|人物|人设|身世|文中|书里|章节|这个版本|这版|这个名字|这张|这个方案|这句|的人|以上|上面|刚才|这段)/u.test(s)) return
  const pen = /^我的笔名(?:一直)?(?:是|叫|改为|改成)([\p{L}\p{N}·_.\- ]{1,24})$/u.exec(s)
  if (pen?.[1].trim()) return { main: { kind: 'remember', version, scope: personal, label: '我的笔名', value: pen[1].trim() } }
  const label = preferenceLabel(s)
  if (label && !/[，,。；;]|喜欢(?:你|她|他|我|这|那|它)|《|》/u.test(s)) {
    return { main: { kind: 'remember', version, scope: personal, label, value: s } }
  }
  if (/^我(?:平时|通常|一直|习惯|每天).{1,40}(?:写作|写稿|码字|写小说|构思|改稿)$/u.test(s)) {
    return { main: { kind: 'remember', version, scope: personal, label: '写作习惯', value: s } }
  }
}

const correction = /^(?:我)?(?:改主意了|换主意了|想改一下|重新决定|想了想[，,]还是|更正一下|改一下)[，,：:\s]*/u
const foreshadow = /(?:这[里个段处些]?是(?:我(?:故意|特意)?(?:留|埋|设)[下的]*|个|一[条处个])?伏笔|故意(?:留|埋|保留).{0,18}伏笔|是我埋的伏笔|作为伏笔|是伏笔[，,。]?|是故意留的)/u
function linkedChoice(notes: Note[], statement: string, parent?: RecordEntry) {
  const fromTurn = parent && notes.find(n => n.origin === parent.turn.id)
  if (fromTurn) return fromTurn
  const terms = topicTerms(statement)
  const matching = notes.filter(n => statement.includes(n.label) || terms.some(t => n.value.includes(t)))
  if (matching.length === 1) return matching[0]
  if (!matching.length && notes.length === 1 && /^(?:这|那|他|她|它|刚才|之前)/u.test(statement)) return notes[0]
}

// Preserve decisions in the author's words. A tentative idea, passage or
// quoted line cannot make a decision or promote dialogue to a work fact.
export async function authoredDecision(studio: StudioBridge, owner: string, account: Account, text: string,
  scope?: string, parent?: RecordEntry): Promise<Decision | InkReply | undefined> {
  let s = clean(text)
  if (!s || s.length > 640 || hypothetical.test(s) || task.test(s) || noLongTermMemory(s) || privateMemory(s)) return
  if (nonMemoryCorrection(s)) return
  const personalDecision = !/[《》]/u.test(s) && preference(s, account.version)
  if (personalDecision) return personalDecision
  // A named work overrides the editor even when it follows the verb.
  // A comparison or more than one named work cannot choose a destination.
  const names = [...s.matchAll(/《([^《》\n]{1,160})》(?:里(?:的)?|中(?:的)?|的)?[，,：:\s]*/gu)]
  const title = names[0]
  if (title) s = s.replace(title[0], '')
  const change = correction.test(s)
  const fact = s.replace(correction, '')
  const ending = /^(?:我(?:们)?(?:已经)?|最后|最终)?(?:正式)?(?:决定|确定|就定|就用|选定|采用|定下)(?:采用|用|选|为|的是|了)?[，,：:\s]*(?:第.{1,6}个)?(?:结局|结尾|版本|方案|分支|大纲).{1,100}$/u.test(fact)
  const clue = foreshadow.test(fact) && !/不是伏笔|并非伏笔|没有伏笔|别当(?:成|作)?伏笔/u.test(fact)
  const fixed = /^(?:我(?:们)?(?:已经)?(?:决定|确定)了?|正式定下来|就这么定了)[，,：:\s]*(?:让|把)?[^，,]{1,32}(?:是|不再|改为|改成|设定为|身世|身份|结局|不去|死于|其实).{1,160}$/u.test(fact)
  if (!ending && !clue && !fixed && !(change && /写错|不再|其实|确实|不是|是|改成|改为|错误|笔误/u.test(fact))) return
  if (names.length > 1 || /[《》]/u.test(s)) return { text: '这条决定是给哪一本书的？' }
  if (title) {
    const books = await studio.booksNamed(owner, title[1])
    if (books.length !== 1) return { text: books.length ? '有几本同名的作品，你指的是哪一本？' : '在你的作品里没找到这个书名。' }
    scope = books[0]
    if (parent?.scope !== scope) parent = undefined
  }
  if (!scope) return { text: '这是哪本书里的事？告诉我书名，我好把它记在正确的作品里。' }
  const prior = account.notes.filter(n => sameScope(n.scope, scope))
  const decision = change ? linkedChoice(prior, fact, parent) : undefined
  let label = decision?.label
  let basisId: string | undefined
  if (!label && ending) label = /结局|结尾/u.test(fact) ? '结局选择' : '版本选择'
  if (!label && clue) {
    const subject = fact.split(/[，,。；;]/u)[0]
    if (/^(?:这|那|是|刚才|前面)/u.test(subject)) {
      const source = parent?.passage ?? parent?.observation
      if (!parent || !source || source.novelId !== scope || parent.scope !== scope) return { text: '你指的是哪一处伏笔？' }
      const card = parent.turn.reply.component
      if (parent.noArchive) return
      const name = parent.passage?.chapterTitle || (parent.observation && card?.kind === 'passage' ? card.title : '')
      basisId = parent.turn.id
      label = name ? '线索·' + Array.from(name).slice(0, 20).join('') : '章节线索'
    } else label = '线索·' + subject.replace(/(?:这)?是.{0,8}伏笔.*$/u, '').slice(0, 42)
  }
  if (!label && fixed) label = fact.replace(/^(?:我(?:们)?(?:已经)?(?:决定|确定)了?|正式定下来|就这么定了)[，,：:\s]*(?:让|把)?/u, '').split(/是|不再|改为|改成|设定为|身世|身份|结局/u)[0].slice(0, 36)
  if (!label) return
  return { main: { kind: 'remember', scope: { kind: 'work', novelId: scope }, version: account.version, label, value: fact, ...(basisId && { basisId }), ...(decision && { noteId: decision.id }) } }
}
