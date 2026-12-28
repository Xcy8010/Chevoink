import { z } from 'zod'
import { plans } from '../../../../shared/membership.js'

// Only these projected fields can enter model context or a durable tool
// receipt. Keep both the wallet and the ledger outside the tool result.
const time = z.string().regex(/^\d{4}-\d\d-\d\d \d\d:\d\d 北京时间$/u)
export const balance = z.object({
  创作区额度: z.union([z.literal('暂无额度资料'), z.object({
    套餐名称: z.enum(['公测版', '免费版', ...Object.values(plans).map(plan => plan.name)]), 套餐剩余: z.string().regex(/^(?:100|\d{1,2}(?:\.\d+)?)%$/u),
    奖励额度Credits: z.number(),
    额度重置时间: z.union([time, z.enum(['首次使用后开始计算', '未开通', '未开启每日重置'])]),
  })]),
  重置卡: z.object({
    可用张数: z.int().nonnegative(), 允许写作助手用卡: z.boolean(), 还有下一页: z.boolean(),
    本页: z.array(z.object({ 到期时间: time, 张数: z.int().positive() })),
  }),
})
export const daily = z.object({
  北京时间: z.string().regex(/^\d{4}-\d\d-\d\d 至 \d{4}-\d\d-\d\d$/u), 还有下一页: z.boolean(),
  本页: z.array(z.object({
    日期: z.string().regex(/^\d{4}-\d\d-\d\d$/u),
    消耗占比: z.string().regex(/^(?:100|不足5|超过95|约\d{1,2})%$/u),
    较上一有记录时段: z.enum(['上升', '下降', '基本持平']).optional(),
  })),
})

export const usageNotice = '按日展示本区间已结算创作消耗的相对占比和趋势，已排除退款。'
const pageCursor = z.string().max(64).regex(/^[a-z0-9]+\.(?:[2-9]|[12]\d|30)\.[a-zA-Z0-9_-]{43}$/u)
const activity = z.object({
  北京时间: daily.shape.北京时间, 口径: z.literal(usageNotice), entries: daily.shape.本页,
  nextCursor: pageCursor.nullable(),
})

export const creditNotice = '旧额度记录已隐藏。如需查看，请作者重新发起查询。不能自动重试或绕过审批。'
export const expiredUsagePage = '记录游标无效或已过期，请从第一页查询。'
export const creditApprovalRefused = '本次未执行。审批已拒绝或超时；不得换工具、换窗口或重复发起相同操作绕过用户决定。说明未完成部分，等待明确的新指示。'

// Native denials are control messages, never wallet reads. Only exact,
// server-authored notices may pass through without the public data schema.
function controlMessage(action: string | undefined, raw: string) {
  if (raw === creditNotice || raw === creditApprovalRefused || (action === 'account_credit_history' && raw === expiredUsagePage)) return true
  if (raw === '本次未执行。只能使用当前任务授权的工具，不得从历史任务或其他窗口恢复权限。') return true
  if (raw === `工具 ${action} 不在本次执行的授权集合中，未执行。只能使用当前允许的工具；不得换用隐藏工具、子任务或历史指令绕过限制。需要额外权限时向用户说明。`) return true
  return ['用户拒绝了本次操作', '审批超时，视为拒绝'].some(reason =>
    raw === `${reason}：工具 ${action} 未执行。请尊重用户决定，换一种方式完成任务或直接说明情况。`)
    || ['plan', 'build', 'review'].some(mode => raw === `工具 ${action} 在 ${mode} 模式下被禁止。请改用只读工具，或提示用户切换模式。`)
}

export function creditAction(action?: string) {
  return action === 'account_credits' || action === 'account_credit_history'
}

/** Legacy pagination carried the last ledger row id in the next call. */
export function unsafeCreditCursor(action: string | undefined, args: unknown) {
  if (action !== 'account_credit_history') return false
  let value = args
  if (typeof args === 'string') {
    try { value = JSON.parse(args) } catch { return /"cursor"\s*:/u.test(args) }
  }
  if (!value || typeof value !== 'object' || !('cursor' in value)) return false
  return value.cursor != null && !pageCursor.safeParse(value.cursor).success
}

export type ArchiveAccess = (page: string) => boolean
const archived = '<tool_output tool="execution_context_read">\n'
const end = '\n</tool_output>'

/** Only native tool results are eligible. Preserve the immutable receipt,
 * never return a partial page of legacy data or forward unrecognized fields. */
export function unsafeCreditObservation(action: string | undefined, content: string, verified?: ArchiveAccess) {
  if (action === 'execution_context_read' || !action && content.startsWith(archived)) {
    const raw = content.startsWith(archived) && content.endsWith(end) ? content.slice(archived.length, -end.length) : content
    // The other use of this tool is the device's list of available tool names.
    // A page can be a few digits taken from anywhere in the original receipt.
    return /^\{"(?:operationId|revision)":/u.test(raw) && !verified?.(raw)
  }
  if (action && !creditAction(action)) return false
  const tag = /^<tool_output tool="(account_credits|account_credit_history)">\n/u.exec(content)
  if (!tag && !creditAction(action)) return false
  if (tag && creditAction(action) && action !== tag[1]) return true
  if (tag && !content.endsWith(end)) return true
  const raw = tag ? content.slice(tag[0].length, -end.length) : content
  const name = tag?.[1] ?? action
  if (controlMessage(name, raw)) return false
  try {
    const schema = name === 'account_credits' ? balance : activity
    const result = schema.safeParse(JSON.parse(raw))
    // The live tools emit exactly this JSON. Re-encoding detects additional
    // keys (including duplicates), even in individual reset cards and days.
    return !result.success || JSON.stringify(result.data) !== raw
  } catch {
    return true
  }
}
