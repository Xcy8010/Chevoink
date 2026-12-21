import { DataAccessError } from './prisma.js'

const quotaCodes = new Set(['insufficient_quota', 'quota_exceeded', 'insufficient_balance', 'credit_balance_exhausted'])
const observedQuotaMessage = /^(?:(?:you|your) account balance exceeded your current quota[.!]?|insufficient balance(?:\s+\(request_id:\s*[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\))?)$/i

/** Only inspect a provider error envelope (or a non-OK HTTP error body).
 * Never inspect assistant text, tool arguments or other narrative content. */
export function isProviderQuotaError(error: unknown): boolean {
  if (typeof error === 'string') return observedQuotaMessage.test(error.trim())
  if (!error || typeof error !== 'object') return false
  const fields = error as { code?: unknown; type?: unknown; message?: unknown }
  return [fields.code, fields.type].some(value => typeof value === 'string' && quotaCodes.has(value.toLowerCase()))
    || typeof fields.message === 'string' && observedQuotaMessage.test(fields.message.trim())
}

/** Inspect only the provider's error envelope. Explicit refusals win over retry boilerplate. */
export function isTransientStreamFailure(error: unknown): boolean {
  if (!error || typeof error !== 'object' || isProviderQuotaError(error)) return false
  const { code, type, message } = error as Record<string, unknown>
  const details = [code, type, message].filter(value => typeof value === 'string').join(' ')
  return !/quota|balance|insufficient|billing|credit|context.length|invalid|authentication|permission|policy|rate.limit|limit.exceeded|额度|余额|欠费/i.test(details)
    && /you can retry|please retry|server.error|temporar(?:y|ily)|overload|try again|timed? ?out|unavailable/i.test(details)
}

export function providerQuotaError(custom: boolean): DataAccessError {
  return new DataAccessError(502, 'AI_PROVIDER_QUOTA_EXCEEDED', custom
    ? '自定义模型的供应商账号余额或额度不足。请检查该供应商账号的余额、额度和 API Key，处理后再继续当前任务。已保存内容和已知用量保留；未确认用量仍待核实，系统不会自动重试。'
    : '内置模型的上游供应商账号余额或额度不足，请联系平台管理员处理，或切换可用模型后继续当前任务。这不是 Chevoink Credits 不足。已保存内容和已知用量保留；未确认用量仍待核实，系统不会自动重试。')
}
