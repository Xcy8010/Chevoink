import type { QueryFunctionContext } from '@tanstack/react-query'
import { readAdminView, revokeYunshuLogs } from '../admin-read'
import { ApiClientError } from '@/app/api-client'

type ReadFailure = { localFailure: string; retryAt?: never; accessFailure?: 401 | 403 }

// Replace cached results after a local refusal so a subsequent network failure
// cannot resurrect the last authorized snapshot. Transport errors still reject.
export async function readYunshuView<T extends { state: string; accessFailure?: 401 | 403 }>(context: QueryFunctionContext, read: (signal: AbortSignal) => Promise<T>): Promise<T | ReadFailure> {
  try {
    const result = await readAdminView(context, read)
    if (result.state === 'error' && (result.accessFailure === 401 || result.accessFailure === 403)) {
      revokeYunshuLogs(context, result.accessFailure)
    }
    return result
  } catch (error) {
    if (error instanceof ApiClientError) {
      if (error.status === 401) return { localFailure: '管理后台登录已失效，请重新登录。', accessFailure: 401 }
      if (error.status === 403) return { localFailure: '当前管理员无权查看此数据。', accessFailure: 403 }
      if (error.status === 400) return { localFailure: '查询条件无效，请检查筛选和分页参数。' }
    }
    throw error
  }
}

export function yunshuReadError(error: Error | null) {
  if (error instanceof ApiClientError) {
    if (error.status === 401) return '管理后台登录已失效，请重新登录。'
    if (error.status === 403) return '当前管理员无权查看此数据。'
    if (error.status === 429) return '管理后台请求过于频繁，请稍后重试。'
    if (error.status === 408 || error.status === 504) return '管理后台读取超时，请稍后重试。'
    if (error.status >= 500) return '管理后台服务暂不可用，请稍后重试。'
  }
  return null
}
