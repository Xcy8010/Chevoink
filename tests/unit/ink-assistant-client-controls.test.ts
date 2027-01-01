import { expect, it, vi } from 'vitest'
import { renderForClient } from '../../api/lib/ink-assistant/client-controls.js'
import type { InkHistoryDelta, InkReply, InkView } from '../../shared/contracts/ink-assistant.js'
import { inkApi } from '../../src/features/ink-assistant/ink-client.js'

const request = vi.hoisted(() => vi.fn(async (_path: string, _init?: RequestInit) => ({})))
vi.mock('@/app/api-client', () => ({ requestJson: request }))
vi.mock('@/features/studio/agent/device-runtime-support', () => ({ deviceRequestId: () => 'current' }))

const pending: InkReply = { text: '请核对收件人和内容。', component: { kind: 'communitySend', label: '确认发送' } }
const turn = { id: 'offer', reply: pending, at: '2026-12-28T01:00:00Z' }

it('keeps approvals pending across old tabs, history reloads and upgrades without mutating the receipt', () => {
  const view: InkView = { epoch: 1, version: 0, profile: null, silence: null,
    inbox: { epoch: 1, received: 1, seen: 0 }, turns: [turn] }
  const delta: InkHistoryDelta = { epoch: 1, version: 0, inbox: view.inbox, changed: [turn], missing: [] }
  const notice = { text: expect.stringContaining('刷新页面'), component: undefined }
  expect(renderForClient(view, undefined)).toMatchObject({ turns: [{ reply: notice }] })
  expect(renderForClient(delta, '1')).toMatchObject({ changed: [{ reply: notice }] })
  expect(renderForClient(pending, undefined)).toMatchObject(notice)
  expect(renderForClient(view, '2')).toEqual(view)
  expect(renderForClient(delta, '2')).toEqual(delta)
  expect(renderForClient(pending, '2')).toBe(pending)
  expect(pending.component?.kind).toBe('communitySend')
  const greeting: InkReply = { text: '你好', component: { kind: 'greeting' } }
  expect(renderForClient(greeting, undefined)).toBe(greeting)
})

it('negotiates the same controls for sending, reconciling and both history paths', async () => {
  await inkApi.execute({ id: 'first', epoch: 1, action: { kind: 'chat', text: '发一条消息' } })
  await inkApi.status('first')
  await inkApi.view()
  await inkApi.checkHistory({ epoch: 1, items: [] })
  expect(request).toHaveBeenCalledTimes(4)
  for (const [, init] of request.mock.calls) expect(init?.headers).toMatchObject({ 'X-Ink-Controls': '3' })
})

it('keeps the exact private approval visible in v2 tabs while v3 separates the receipt', () => {
  const reply = { ...pending, statusText: '发给小海的内容：周五见' }
  const expected = { text: pending.text + '\n\n' + reply.statusText, component: pending.component }
  expect(renderForClient(reply, '2')).toEqual(expected)
  expect(renderForClient(reply, '3')).toBe(reply)
  expect(renderForClient(reply, undefined)).toMatchObject({ component: undefined, text: expect.stringContaining(reply.statusText) })
  expect(reply.text).toBe(pending.text)
})
