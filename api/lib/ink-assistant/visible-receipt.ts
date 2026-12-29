import { dialogueCopy } from './conversation-copy.js'
import type { RecordEntry } from './store.js'

export type Projection = {
  turn: string; owner: string; epoch: number; version: number
  books?: number; usage?: string[]
}

// Only the fields returned by these read tools, never arbitrary account
// strings, eligibility, balances in internal units or a provider response.
export function usageLines(data: Record<string, unknown>) {
  const lines: string[] = []
  const credits = data.创作区额度
  const cards = data.重置卡
  if (credits && typeof credits === 'object') {
    const remaining = '套餐剩余' in credits && credits.套餐剩余
    const reset = '额度重置时间' in credits && credits.额度重置时间
    if (typeof remaining === 'string' && /^(?:100|[1-9]?\d(?:\.\d+)?)%$/u.test(remaining)) {
      lines.push('创作区套餐剩余 ' + remaining)
    }
    if (typeof reset === 'string' && /^(?:首次使用后开始计算|未开通|未开启每日重置|\d{4}-\d\d-\d\d (?:[01]\d|2[0-3]):[0-5]\d 北京时间)$/u.test(reset)) {
      lines.push('额度重置时间 ' + reset)
    }
  }
  if (cards && typeof cards === 'object' && '可用张数' in cards) {
    const count = cards.可用张数
    if (typeof count === 'number' && Number.isSafeInteger(count) && count >= 0) lines.push('可用重置卡 ' + count + ' 张')
  }
  return lines.filter(line => dialogueCopy(line, data))
}

export function confirmedIdentity(name?: string, address?: string) {
  return [name && '我的名字现在是「' + name + '」。', address && '我会私下称呼你「' + address + '」。']
    .filter((line): line is string => !!line && !!dialogueCopy(line))
}

export function visibleReceipt(entry: RecordEntry, name?: string, address?: string, projection?: Projection) {
  const steps = entry.tools?.steps
  if (!steps?.length || steps.some(s => s.state !== 'ok') || entry.tools?.private) return ''
  const committed = steps.filter(step => !step.readOnly && step.commit === 'ok')
  const lines = confirmedIdentity(
    committed.some(s => s.name === 'assistant_profile_update' && s.profileFields?.includes('name')) ? name : undefined,
    committed.some(s => s.name === 'user_address_preference_update') ? address : undefined,
  )
  if (projection?.books !== undefined && entry.readTools?.includes('account_novels') &&
      steps.some(s => s.name === 'account_books_count' && s.readOnly)) lines.push('全库作品 ' + projection.books + ' 本')
  if (projection?.usage && entry.readTools?.includes('account_credits') &&
      steps.some(s => s.name === 'account_usage_get' && s.readOnly)) lines.push(...projection.usage)
  return lines.length ? ['这次没生成回复说明。已核实的结果如下。', ...lines].join('\n') : ''
}
