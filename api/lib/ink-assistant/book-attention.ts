import type { InkReply } from '../../../shared/contracts/ink-assistant.js'
import type { Account, RecordEntry } from './store.js'
import type { StudioBridge } from './workspace.js'

// These are per-work editorial suggestions. An appointment, a pending
// approval and a result owed to the author have independent lifecycles.
const preference = /^(?:请你?|帮我)?(?:把)?(?:这本书|这部作品|这本小说|《([^《》\r\n]{1,160})》)(?:的)?[，,\s]*(?:先|暂时)?(?:主动)?(恢复|重新开启|继续|别再?|不要再?|不用再?|停止|关闭|暂停)(?:主动)?(?:关注|提醒|提示|通知|打扰)(?:我)?(?:了|吧)?[。！!]*$/u
export async function bookAttention(studio: StudioBridge, owner: string, account: Account, text: string,
  entry: RecordEntry, current: string | undefined, now: number): Promise<InkReply | undefined> {
  const match = preference.exec(text.trim())
  if (!match) return
  const ids = match[1] ? await studio.booksNamed(owner, match[1]) : current ? [current] : []
  if (ids.length !== 1 || !await studio.hasBook(owner, ids[0])) {
    return { text: ids.length > 1 ? '有几本书同名。请在要调整的那本书里告诉我。' : '要调整哪部作品的提醒？' }
  }
  const novelId = ids[0]
  const muted = !/^(?:恢复|重新开启|继续)$/u.test(match[2])
  entry.scope = novelId
  const rules = account.bookAttention ??= []
  const prior = rules.find(rule => rule.novelId === novelId)
  if (muted !== (prior?.muted ?? false)) {
    if (prior) Object.assign(prior, { muted, since: now })
    else rules.push({ novelId, muted, since: now })
    account.memoryRevision ??= account.version
    account.version++
  }
  return { text: muted ? '这本书的变化我先不主动提醒了。约好的时间我还是会提醒你，任务有结果也会告诉你。' :
    '好，这本书有重要的新变化，我再提醒你。' }
}

export function watchCondition(s: string) {
  if (/(?:不想|无需|别|不要|不必|不许|不用|不要再|别再|不需要|无需再|不用再)(?:你)?\s*(?:提醒我|告诉我|叫我|通知我|跟我说)/u.test(s)) return
  const body = /^(?:以后|下次|后面)?(?:如果|要是)?(?:你)?(?:再|又)?(?:发现|看到|遇到|注意到)([^？?！!。；;\r\n]{2,160}?)\s*[，,]?(?:就|再|请|记得|及时)?(?:提醒我|告诉我|叫我|通知我|跟我说)(?:一下|一声|吧)?$/u.exec(s)?.[1].trim()
  if (body && !/^(?:不要|别|不必)|[“”「」]|发给|转发|用卡|重置卡|授权|付款/u.test(body)) return body
}
