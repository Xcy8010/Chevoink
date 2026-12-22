// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { generateCoverPrompt, requestData } from '../../src/features/studio/api'

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

it('keeps a slow design alive past one minute without submitting twice', async () => {
  vi.useFakeTimers()
  const fetch = vi.fn(async (_url: string, init: RequestInit) => {
    await new Promise(resolve => window.setTimeout(resolve, 250_000))
    expect(init.signal?.aborted).toBe(false)
    return Response.json({ success: true, data: { prompt: '封面' } })
  })
  vi.stubGlobal('fetch', fetch)
  const result = generateCoverPrompt({ novelTitle: '书名', summary: '简介', genre: '都市' })
  await vi.advanceTimersByTimeAsync(250_000)
  await expect(result).resolves.toEqual({ prompt: '封面' })
  expect(fetch).toHaveBeenCalledTimes(1)
})

it('explains a design timeout without showing provider details', async () => {
  vi.stubGlobal('fetch', async () => Response.json({ success: false, error: { code: 'AI_PROVIDER_TIMEOUT', message: 'secret' } }, { status: 504 }))
  await expect(requestData('/api/ai/cover-prompt')).rejects.toThrow('封面设计等待超时，暂未收到方案。请稍后再试。')
})

it.each([
  ['/api/ai/cover-prompt', '生图模型供应商额度耗尽，请等待管理员恢复后重试'],
  ['/api/ai/cover-image', '生图模型供应商额度耗尽，请等待管理员恢复后重试'],
  ['/api/agent/tasks', '所选模型供应商额度耗尽。可换其它可用模型，或等待管理员恢复后重试。'],
])('shows the correct quota notice for %s without upstream details', async (path, message) => {
  const code = 'AI_PROVIDER_QUOTA_EXCEEDED'
  vi.stubGlobal('fetch', async () => Response.json({ success: false, error: { code, message: 'private upstream details' } }, { status: 502 }))
  await expect(requestData(path)).rejects.toMatchObject({
    status: 502, code, message,
  })
})

it('keeps unrelated upstream errors private', async () => {
  vi.stubGlobal('fetch', async () => Response.json({ success: false, error: { code: 'AI_PROVIDER_ERROR', message: 'secret' } }, { status: 502 }))
  await expect(requestData('/api/ai/cover-image')).rejects.toMatchObject({ message: '服务暂时不可用，请稍后再试。' })
})

it.each([
  [401, 'AUTH_INVALID_SESSION', '登录状态已失效，请重新登录后再试。'],
  [403, 'MODEL_PLAN_REQUIRED', '当前套餐无法使用此模型。'],
  [403, 'AUTH_PHONE_VERIFICATION_REQUIRED', '验证手机号后即可使用小墨的创作功能。'],
])('preserves the reason for %s %s', async (status, code, message) => {
  const fetcher = vi.fn(async () => Response.json({ success: false, error: { code, message } }, { status }))
  vi.stubGlobal('fetch', fetcher)
  await expect(requestData('/api/ai/cover-prompt')).rejects.toMatchObject({ status, code, message })
  expect(fetcher).toHaveBeenCalledOnce()
})

it('does not surface a proxy error page as a login failure', async () => {
  vi.stubGlobal('fetch', async () => new Response('<html>Forbidden</html>', { status: 403 }))
  await expect(requestData('/api/ai/cover-prompt')).rejects.toMatchObject({ status: 403, message: '请求失败，请稍后再试。' })
})
