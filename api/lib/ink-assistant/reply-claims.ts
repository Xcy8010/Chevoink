import { reminderInstant, timeZone } from './schedule-clock.js'
import type { ReplyFacts } from './reply-facts.js'
import type { RecordEntry } from './store.js'

// Only applied to generated text, after the tools have finished. Compare
// entire fields, including the direction of address. Never search the user's
// message for a name, a command, or permission to make a change.
const clean = (s: string) => s.replace(/\*\*|[「」“”『』‘’"']/gu, '').trim()
const end = (s: string) => clean(s).replace(/[。！？!；;，,：:\n]+$/u, '').trim()
const mine = 'assistant_profile_update'
const theirs = 'user_address_preference_update'
const display = /^我(?:现在|目前)?的?(?:助理|助手|伙伴)?(?:显示名|名字|昵称|名称)(?:已经|已|现在|就|刚刚)*(?:从(.+?))?(?:是|叫做?|改成|改为|改回|换成|更名为)(?:了)?(.+)$/u
const fieldText = (raw: string) => end(raw).replace(/^(?:(?:从)?现在起?|以后|从此|今后|之后|往后|接下来|那|就)+/u, '').trim()
// A verb with a result complement ("called someone by the wrong name")
// does not state the speaker's identity. Keep checking adjacent clauses.
const addressCorrection = /^我(?:刚才|刚刚|又)?叫错(?:人|你|名字|称呼)?了$/u
function matches(value: string, expected?: string) {
  const text = value.trim().replace(/[\p{Extended_Pictographic}\uFE0F]+$/gu, '').trim()
  return !!expected && [value.trim(), text, text.replace(/(?:了|啦|哦|呀|呢)$/u, '').trim()].includes(expected)
}

// In generated prose “叫我” may also introduce a request for help.
// Only the naming construction can attest to the companion's identity.
function invitation(clause: string, name?: string) {
  const match = /^(?:你|您)?(?:以后|现在|就|可以|直接|也)*(叫我|称呼我)(?:为)?(.+?)(?:就(?:可以|行|好)了?)?$/u.exec(
    clause.replace(/[\s~～\p{Extended_Pictographic}\uFE0F]+$/gu, ''))
  if (!match) return
  const value = match[2].trim()
  if (matches(value, name) || matches(value.replace(/吧$/u, ''), name)) return mine
  const alias = value.replace(/吧$/u, '')
  if (matches(alias, '小墨') || matches(alias.toLowerCase(), 'moki')) return
  // An adverb of time followed by an action can also precede the
  // requested errand. A bare name or explicit form of address still fails.
  if (clause.startsWith('叫我') && /^(?:得空|有空|抽空|回头|稍后|记得)(?:再)?(?:去|来|帮|把|到|看|送|带|给|找|替)\p{Script=Han}+/u.test(value)) return
  if (match[1] === '叫我' && /^(?:帮(?:忙|你|您|着)|来|去|一起|替你|给你|看看|找(?:一?[个位名家辆张条件把]|人)|一声|一下|吧$)/u.test(value)) return
  return false
}

// A statement of the current name is independently verifiable even on
// a read-only turn. A role, a former name or an invitation to use the
// default alias is not a claim about the current display field.
export function conflictsWithName(raw: string, name?: string, introduction = false) {
  if (!name || /^(?:如果|假如|假设|倘若|要是|若是|比如|例如|是否|一旦|[“「『《"'])|[?？]$/u.test(raw.trim())) return false
  const clause = fieldText(raw)
  if (addressCorrection.test(clause)) return false
  const value = display.exec(clause)?.[2] ??
    /^(?:我|小墨)(?:现在|以后|从此|已经|就|改)*(?:叫做?|是名为|名为)(?!你|我|用户|作者)(.+)$/u.exec(clause)?.[1] ??
    (introduction ? /^我是(?:启创墨域的?(?:私人)?(?:助理|助手|伙伴))?\s*(?!AI$)([a-zA-Z][\w.-]{0,23})$/iu.exec(clause)?.[1] : undefined)
  if (value) return !matches(value, name)
  return invitation(clause, name) === false ||
    /^我(?:也|还|现在|目前)?(?:不知道|不清楚|不记得)(?:自己|我)的?(?:名字|显示名|昵称|叫什么)(?:是什么|名字)?[了呢]?$/u.test(clause)
}

export function assignment(raw: string, name?: string, address?: string, before?: string) {
  const clause = fieldText(raw)
  if (addressCorrection.test(clause)) return
  const stated = /^(?:(?:我|以后|今后|现在|私下|会|就|也|直接|将|改)*(?:叫你|称呼你)(?:为)?|我对你的(?:私人)?称呼(?:现在)?是)(.*)$/u.exec(clause)
  if (stated) return matches(stated[1], address) ? theirs : false
  const statedName = display.exec(clause)
  if (statedName) return (!statedName[1] || statedName[1].trim() === before) && matches(statedName[2], name) ? mine : false
  const self = /^我(?:现在|以后|今后|从此|就|改|也|将)*(?:叫做?|名为|就是)(.+)$/u.exec(clause)
  if (self) return matches(self[1], name) ? mine : false
  return invitation(clause, name)
}

export function liveResume(entry: RecordEntry, now: number) {
  const offer = entry.actionOffer
  const card = entry.tools?.presentation?.component
  const step = offer?.traceIndex === undefined ? undefined : entry.tools?.steps[offer.traceIndex]
  return offer && !entry.actionConsumedBy && offer.deadline > now && offer.action.kind === 'submit' &&
    offer.action.delivery.resume && step?.name === 'studio_task_manage' && step.state === 'pending' &&
    card?.kind === 'action' && card.label === offer.label && card.detail === offer.detail ? offer.label : undefined
}

export function resumeNotice(sentence: string, label?: string) {
  if (!label) return false
  const claim = end(sentence)
  if (!claim.includes(label)) return false
  return /^(?:我|已|已经|为你|帮你|向你)*(?:提交|发出|发起|发送)(?:了)?(?:一张|一个)?的?(?:确认卡?|确认请求)$/u
    .test(claim.replace(label, '').replace(/\s/gu, ''))
}

// A task page is never evidence of completeness or of what was applied to
// the author's manuscript. A scoped absence on a verified empty pending
// page is narrower than "there are no records".
export function exceedsTaskHistory(copy: string, emptyPending: boolean) {
  if (emptyPending && /^(?:本页|这一页|当前页)(?:待确认事项|待授权事项|待办确认)(?:为空|没有记录|没有匹配)[。!！]?$/u.test(copy)) return false
  if (/(?:全|都|所有|每个|每条).{0,14}(?:查|搜|翻|检索|看|核对|核实)(?:过|完|了|遍)|(?:查|搜|翻|检索|看|核对|核实)(?:完|遍|全)|从未|从没|压根没/u.test(copy)) return true
  if (/(?:正文|章节|全书|作品|原文|稿子).{0,12}(?:没有|没|并未|未|不曾|无).{0,6}(?:改|动|变|删|写)|(?:没有|没|并未|未|不曾).{0,8}(?:改|动|变|删|写).{0,8}(?:正文|章节|全书|作品|原文|稿子)/u.test(copy)) return true
  return /(?:没有|没找到|没搜到|没查到|不存在|找不到|没看到|没有找到|无任何).{0,18}(?:记录|指令|要求|命令|任务|消息|对话|历史|交代|让我|叫我|提过|说过|写过)|(?:任务历史|任务记录|会话记录|执行记录|指令).{0,12}(?:为空|是空的|一条都没有|没有找到|没找到|没查到)|(?:你|您).{0,4}(?:没|未).{0,8}(?:要求|让|说|提|写)|^(?:没找到|没查到|没搜到|没有匹配)[。!！]?$/u.test(copy)
}

// Use the same calendar/DST rules as the reminder editor. A card by itself
// does not identify the requested change. finalFacts checks it against the
// current agreement and the unambiguous write before this comparison.
export function matchesReschedule(sentence: string, card: ReplyFacts['reminder'], now: number) {
  if (!card || card.repeat) return false
  const copy = end(sentence)
  if (!copy.includes(card.text)) return false
  const timing = copy.replace(card.text, '').replace(/\s/gu, '').replace(/[，,]/gu, '')
    .replace(/^(?:我|已经|已|帮你|为你|把|将|的|那个|这个|这条|那条|提醒|时间|改好|改到|调到|改成|改为|调整到|调整为|了|[：:])+/u, '')
    .replace(/(?:会|再|我|提醒你|提醒|到时|到时候|哦|了|啦)+$/u, '')
  const parts = /^(?:(.{1,24}?时间))?(.+)$/u.exec(timing)
  if (!parts || parts[1] && timeZone(parts[1]) !== timeZone(card.zone)) return false
  const local = parts[2].replace(/^(\d{4})-(\d\d)-(\d\d)/u, '$1年$2月$3日')
  return reminderInstant(local, now, card.zone) === Date.parse(card.due)
}

export function matchesSave(sentence: string, saved: ReplyFacts['saved']) {
  if (!saved?.personal) return false
  if (!saved.replaced && /改好|更正|更新/u.test(sentence)) return false
  const copy = end(sentence).replace(/^(?:好[的嘞]?[,，]|我|已经|已|帮你|给你|把这条|记住|记下|保存|改好|更正|更新|了|[，,：:])+/u, '').trim()
  const value = end(saved.value).replace(/^我(?!们)/u, '你')
  return copy === value
}

// Deletion and withdrawal invalidate any free-form description of the
// underlying notes. Only retain content-free status statements here.
export function memoryStatus(sentence: string, facts: ReplyFacts | undefined, changed: boolean) {
  const state = facts?.memory
  if (!state) return false
  return end(sentence).split(/[，,、]/u).every(part => {
    const text = part.replace(/\s/gu, '')
    const status = text.replace(/^(?:我|也|已经|已|将|把|为你|帮你|小墨|长期|记忆|开关|现在|目前|处于|重新)+/u, '')
      .replace(/(?:状态|了|小墨|长期|记忆|开关|啦|哦)+$/u, '')
    if (['关闭', '关掉', '关上'].includes(status)) return !state.enabled && (changed || !/已|了/u.test(text))
    if (['打开', '开启', '启用'].includes(status)) return state.enabled && (changed || !/已|了/u.test(text))
    const removal = /^(?:删除|删掉|移除|忘记)了?(?:那|这|一|1)条(?:记忆|记录)?了?$/u.test(status)
    return removal && state.removed.length === 1
  })
}
