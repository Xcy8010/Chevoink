/** Wait for the gateway deadline, then let the active view refresh once. */
export function yunshuRefresh(data?: { retryAt?: string; accessFailure?: number }, interval: number | false = 60_000) {
  if (data?.accessFailure) return false
  if (!data?.retryAt) return interval
  const remaining = Date.parse(data.retryAt) - Date.now()
  return Number.isFinite(remaining) && remaining > 0 ? Math.min(2_147_483_647, Math.max(1000, remaining + 500)) : interval
}

export function limitLabel(retryAt: string) {
  const time = new Date(retryAt).toLocaleTimeString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false })
  return '限流至 ' + time
}
