import type { ApiFailure, ApiResponse } from '../../shared/contracts'
import { buildAuthHeader } from '@/lib/auth-token'
import { buildApiUrl } from './api-base'
import { readApiResponse } from './read-recovery'

export const ACCOUNT_REQUIREMENT_EVENT = 'chevoink:account-requirement'

export function notifyAccountRequirement(status: number, code?: string) {
  const required = status === 403 && code === 'AUTH_PHONE_VERIFICATION_REQUIRED'
  if (required && typeof window !== 'undefined') {
    window.dispatchEvent(new Event(ACCOUNT_REQUIREMENT_EVENT))
  }
  return required
}

export class ApiClientError extends Error {
  status: number
  code?: string
  fieldErrors?: Record<string, string>

  constructor(message: string, status: number, fieldErrors?: Record<string, string>, code?: string) {
    super(message)
    this.name = 'ApiClientError'
    this.status = status
    this.fieldErrors = fieldErrors
    this.code = code
  }
}

export async function requestJson<T>(path: string, init?: RequestInit, recovery?: { retryRead?: boolean }): Promise<T> {
  const { response, rawText } = await readApiResponse(buildApiUrl(path), {
    credentials: 'include',
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init?.method === 'POST' && /^\/api\/auth\/(?:(?:email|sms)\/)?(?:login|register)$/.test(path)
        ? { 'X-Chevoink-Foreground-Protocol': '1' } : {}),
      ...(init?.credentials === 'omit' ? {} : buildAuthHeader()),
      ...(init?.headers ?? {}),
    },
  }, recovery)

  let payload: ApiResponse<T>
  try { payload = JSON.parse(rawText) as ApiResponse<T> }
  catch (error) {
    if (!response.ok) throw new ApiClientError('请求失败', response.status)
    throw error
  }

  if (!response.ok || !payload.success) {
    const errorPayload = payload as ApiFailure
    if (!payload.success) notifyAccountRequirement(response.status, errorPayload.error.code)

    throw new ApiClientError(
      payload.success ? '请求失败' : errorPayload.error.message,
      response.status,
      payload.success ? undefined : errorPayload.error.fieldErrors,
      payload.success ? undefined : errorPayload.error.code,
    )
  }

  return payload.data
}
