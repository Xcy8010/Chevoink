import type { CreditResetCardInventory } from './contracts/credits.js'

export type CreditResetCardCommand = 'query' | 'history' | 'use'
export const creditResetCardCommandTool = {
  query: 'credit_reset_card_query',
  history: 'credit_reset_card_history',
  use: 'credit_reset_card_use',
} as const satisfies Record<CreditResetCardCommand, string>

/** A whole author command only. Quotes, context and ordinary writing prompts cannot grant permission. */
export function readCreditResetCardCommand(prompt: string, scheduled = false): CreditResetCardCommand | null {
  const text = prompt.trim().replace(/^小墨[，,：:\s]*/u, '')
  const history = /^(?:请(?:你)?\s*)?(?:帮我\s*)?(?:(?:查询|查看|看看|查查|查)(?:一下|下)?\s*)?(?:我的|本账户的)?\s*(?:额度|用量)?重置卡(?:的)?\s*(?:使用记录|使用历史|历史记录)[。！!？?\s]*$/u
  if (history.test(text)) return 'history'
  const query = /^(?:请(?:你)?\s*)?(?:帮我\s*)?(?:(?:查询|查看|看看|查查|查)(?:一下|下)?\s*(?:我的|可用的|剩余的)?\s*(?:额度|用量)?重置卡(?:库存|数量|有效期|还有几张|还剩几张)?|(?:我)?(?:还剩|还有|有)\s*(?:几|多少)\s*张?\s*(?:额度|用量)?重置卡|(?:我的)?\s*(?:额度|用量)?重置卡(?:还剩几张|还有几张|剩多少张|有几张|什么时候到期|何时到期|哪天到期|到期时间))[。！!？?\s]*$/u
  if (query.test(text)) return 'query'
  const use = /^(?:请(?:你)?\s*)?(?:帮我\s*)?(?:现在\s*|立刻\s*|立即\s*)?(?:使用|用|消耗|兑换)\s*(?:一\s*张|1\s*张)?\s*(?:额度|用量)?重置卡(?:\s*重置(?:本期|当前)?(?:套餐)?额度)?(?:吧)?[。！!\s]*$/u
  if (use.test(text)) return 'use'
  if (scheduled && /^(?:在)?(?:本期|当前)?(?:套餐)?额度(?:剩余)?(?:不足|低于|少于)\s*10[%％]\s*时[，,\s]*(?:请)?(?:使用|用)\s*(?:一|1)\s*张\s*(?:额度|用量)?重置卡[。！!\s]*$/u.test(text)) return 'use'
  return null
}

export function creditResetCardDate(date: Date | string) {
  return new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', dateStyle: 'medium', timeStyle: 'short' }).format(new Date(date))
}

export function creditResetCardInventoryText(inventory: CreditResetCardInventory) {
  if (!inventory.availableCount) return '当前没有仍在有效期内的重置卡。'
  return '当前有 ' + inventory.availableCount + ' 张可用重置卡。' + inventory.expiryGroups
    .map(({ count, expiresAt }) => count + ' 张将于 ' + creditResetCardDate(expiresAt) + ' 到期。').join('')
}
