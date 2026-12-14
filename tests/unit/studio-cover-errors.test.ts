// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { requestData } from '../../src/features/studio/api'

afterEach(() => vi.unstubAllGlobals())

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
