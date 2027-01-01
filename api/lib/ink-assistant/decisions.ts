import { isSensitiveMemory } from '../agent/sensitive-memory.js'
import { privateAccountValue } from './account-insights.js'
export function noLongTermMemory(text: string) {
  const raw = text.normalize('NFKC').replace(/[\p{Cf}\s]/gu, '')
  return /(?:不(?:要|用|许|必|想|需要|愿|允许|想让你|希望你)?|别|勿|禁止|无需|请勿|不准)(?:你|给我|替我|再){0,3}(?:把.{0,28})?(?:放进|写进|加入|存入|当成|形成|长期|永久|再){0,3}(?:保存|记住|记下|记录|留存|留下记忆|存档|记到|入库|长期记忆|记忆里|记在|记[，。,!！]?$)/u.test(raw)
    || /(?:仅限|只在|只限)(?:本次|这次|这轮|今天|这段|当前)(?:聊天|对话|会话|有效)|(?:临时|私密|无痕)(?:聊天|对话|模式)/u.test(raw)
}

export function privateMemory(text: string) {
  return isSensitiveMemory(text) || privateAccountValue(text)
}

// A clock attached to a call describes when it happened, not a contact
// number. Exclude only that noun from the chat-scope test. Keep the raw
// message for account checks and every explicit or automatic memory write.
export function privateChatInput(text: string) {
  if (privateAccountValue(text)) return true
  if (!text.includes('电话')) return isSensitiveMemory(text)
  const scoped = text.replace(/(打给[\p{Script=Han}]{1,12}的|打的|这通|那通)电话(?=(?:是|在|改为|改成|改到|时间是)(?:上午|中午|下午|晚上|凌晨|早上)(?:十[一二]?|[一二三四五六七八九两]|1[0-2]|0?[1-9])点(?:半|整|一刻|三刻|[一二三四五]?十[一二三四五六七八九]?分?|(?:[零〇]?[一二三四五六七八九]|[0-5]?\d)分)?(?:[，,。；;！!？?]|$))/gu, '$1')
  return isSensitiveMemory(scoped)
}

export function preferenceLabel(fact: string) {
  const like = /^我(?:最|更|很|一直|特别)?不?喜欢(?:的是|的)?(.+)$/u.exec(fact)
  if (like) return '喜好·' + like[1].trim().slice(0, 40)
  return undefined
}
