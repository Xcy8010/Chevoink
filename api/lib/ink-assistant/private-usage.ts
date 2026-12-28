import { maskAuthorQuotations } from '../../../shared/author-quotation.js'
import { allowance, type Budget, type Plan, type Policy } from './allowance.js'
import { localTime } from './usage-insights.js'

const companion = /小墨|私人助[手理]|智能伙伴|聊天(?:额度|用量|限额)|桌宠|你(?:的|自己|还|这边|目前|现在|用量|额度)/u
const quantity = /(?:剩余|还剩|还有多少|额度|用量|余量|限额|余额|重置|恢复|还能(?:用|聊|发)|能聊几|百分比)/u
const followup = /^(?:那|再|还有|以及|那你|你呢|我呢)*(?:多久|何时|几号|几点|什么时候|还有多少|还剩多少|多少|你呢|你自己呢|用完了|能聊几次|百分比)?(?:会|才|能|自动)?(?:恢复|重置|用|用完|剩下多少|继续聊|过期)?[呢呀吗了?。!]*$/u

export function asksPrivateUsage(input: string, name: string, previous = false) {
  const source = maskAuthorQuotations(input).masked.normalize('NFKC').replace(/[\s\p{Cf}]/gu, '')
  if (!source || /他人|其他人|别人|手机号|密码|登录|充值|怎么查|能不能查|可以查|(?:能|可以)看到|故事|小说|台词|翻译|改写|不(?:能|要|许)查/u.test(source)) return false
  if (previous && followup.test(source)) return true
  // A greeting is not the subject in “小墨，我的创作区额度还剩多少”.
  const request = source.replace(/^(?:小墨|私人助理|伙伴)[,、!]/u, '')
  const text = name && request.startsWith(name) && !/^[,、!]/u.test(request.slice(name.length))
    ? '小墨' + request.slice(name.length) : request
  if (!quantity.test(text)) return previous && /^(?:那)?(?:你自己|你这边|你)呢[?。]*$/u.test(text)
  if (/(?:创作区|写作助手|会员|套餐|重置卡|奖励|作品)/u.test(text) &&
      !/(?:和|与|还有|包括|以及|、|,)(?:你的?|小墨|伙伴|创作区|聊天|套餐)|(?:小墨|聊天).{0,8}(?:创作区|写作助手).{0,8}(?:各|分别)/u.test(text)) return false
  return companion.test(text)
}

export type PrivateUsage = { 剩余: string; 恢复方式: string; 下次恢复时间?: string; 核对中?: true }
export function privateUsage(budget: Budget, plan: Plan, policy: Policy, now: number, minimum: number): PrivateUsage {
  // Calculate the balance and the time to resume separately. A positive
  // balance below the minimum for one answer is still part of the account.
  const current = allowance(budget, plan, policy, now)
  const capacity = allowance(budget, plan, policy, now, false, minimum)
  const percent = current.cap ? Math.min(100, 100 * current.free / current.cap) : 0
  const left = percent > 0 && percent < 1 ? '不足1%' : Math.floor(percent) + '%'
  return {
    剩余: left, 恢复方式: plan === 'free' ? '一次性体验，无每日重置' : '使用后满24小时逐笔恢复',
    ...(capacity.next && plan !== 'free' && { 下次恢复时间: localTime(new Date(capacity.next)) }),
    ...(capacity.awaitingReceipt && { 核对中: true as const }),
  }
}

// A balance remains inspectable after chat funds run out. Do not charge
// another request, manufacture a model response, or reserve a second hold.
export function usageNotice(usage: PrivateUsage) {
  return '小墨额度剩余' + usage.剩余 + '。' +
    (usage.核对中 ? '有一笔用量还在核对。' : '') +
    (usage.下次恢复时间 ? '下次恢复时间为 ' + usage.下次恢复时间 + '。' : usage.恢复方式 + '。')
}
