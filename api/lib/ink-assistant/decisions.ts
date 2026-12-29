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

export function preferenceLabel(fact: string) {
  const like = /^我(?:最|更|很|一直|特别)?不?喜欢(?:的是|的)?(.+)$/u.exec(fact)
  if (like) return '喜好·' + like[1].trim().slice(0, 40)
  return undefined
}
