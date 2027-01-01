// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { InkTurn } from '../../shared/contracts/ink-assistant'
import { messageOptions, optionRow, quickReplyOptions } from '../../src/features/ink-assistant/thread/message-options'
import { messageActions } from '../../src/features/ink-assistant/thread/chat-actions.js'
import { transcript } from '../../src/features/ink-assistant/thread/transcript'

afterEach(() => { document.body.replaceChildren(); vi.unstubAllGlobals() })

function commands() { return { act: vi.fn(() => true), navigate: vi.fn() } }
function mount(retryOne?: (id: string) => Promise<void>) {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('matchMedia', () => ({ matches: true }))
  const thread = document.createElement('div')
  thread.innerHTML = '<header></header><div class="history"><div class="paper"></div></div><footer><textarea></textarea></footer>'
  document.body.append(thread)
  const log = thread.querySelector<HTMLElement>('.history')!, paper = thread.querySelector<HTMLElement>('.paper')!
  const actions = messageActions({ paper, log, thread, name: () => '小墨', input: thread.querySelector('textarea')!,
    onReaction: vi.fn(), onViewport: vi.fn(), openPhoto: vi.fn() })
  const events = commands()
  const list = transcript(paper, actions, { ...events, retryOne, end: vi.fn(), photo: vi.fn() })
  return { events, list, paper, actions }
}
const question: InkTurn = { id: '00000000-0000-4000-8000-000000000001', at: '2026-12-18T01:00:00Z',
  reply: { text: '修改哪一章？', quickReplies: ['第3章', '第4章', '第5章'] } }
const request: InkTurn = { id: '00000000-0000-4000-8000-000000000002', at: '2026-12-18T01:01:00Z',
  message: '第4章', reply: { text: '' }, pending: true }

describe('real message option controls', () => {
  it('shows exactly the selected strings and submits a chat reply, locking all options after one accepted click', () => {
    const { events, list, paper } = mount()
    list.render([question])
    const buttons = [...paper.querySelectorAll<HTMLButtonElement>('.message-options button')]
    expect(buttons.map(b => b.textContent)).toEqual(['第3章', '第4章', '第5章'])
    expect(buttons.every(b => !b.disabled)).toBe(true)
    buttons[1].click()
    buttons[1].click()
    buttons[0].click()
    expect(events.act).toHaveBeenCalledExactlyOnceWith({ kind: 'chat', buttonReply: true, text: '第4章', replyTo: { turnId: question.id, side: 'ink' } })
    expect(buttons.every(b => b.disabled)).toBe(true)
    list.render([question, request])
    expect([...paper.querySelectorAll<HTMLButtonElement>('.message-options button')].every(b => b.disabled)).toBe(true)
    list.dispose()
  })
  it('keeps a click in its original row from optimistic delivery through replay without a bubble, quote or receipt', () => {
    const { list, paper } = mount()
    const clicked: InkTurn = { ...request, buttonReply: true, replyTo: { turnId: question.id, side: 'ink' } }
    list.render([question])
    const row = paper.querySelector('.message-options')!
    const selected = row.querySelectorAll('button')[1]
    selected.click()
    expect(selected.getAttribute('aria-pressed')).toBe('true')
    const rows = [question, clicked]
    list.render(rows, clicked.id)
    const verify = () => {
      expect(paper.querySelector('.message-options')).toBe(row)
      expect(row.querySelectorAll('button')[1]).toBe(selected)
      expect(paper.querySelector('.bubble.user,.rx-quote,.ink-receipt')).toBeNull()
      expect(paper.querySelector('.message-options button[aria-pressed=true]:disabled')?.textContent).toBe('第4章')
      expect(paper.textContent?.match(/第4章/g)).toHaveLength(1)
    }
    verify()
    list.render([question, { ...clicked, modelHandedAt: clicked.at }])
    verify()
    list.render([question, { ...clicked, pending: false, modelReadAt: clicked.at, reply: { text: '我们从雨夜开场。' } }])
    verify()
    expect(paper.textContent).toContain('我们从雨夜开场。')
    list.dispose()
  })
  it.each([true, false])('preserves typed exact options as normal messages, quoted=%s', quoted => {
    const { list, paper, events } = mount()
    list.render([question, { ...request, replyTo: quoted ? { turnId: question.id, side: 'ink' } : undefined }])
    expect(paper.querySelector('.bubble.user')?.textContent).toContain('第4章')
    expect(paper.querySelector('[aria-pressed=true]')?.textContent).toBe('第4章')
    expect(events.act).not.toHaveBeenCalled()
    list.dispose()
  })
  it('marks an unambiguous typed ordinal but leaves its exact wording intact', () => {
    const { list, paper, events } = mount()
    list.render([question, { ...request, message: '第二个' }])
    expect(paper.querySelector('.bubble.user')?.textContent).toContain('第二个')
    expect(paper.querySelector('[aria-pressed=true]')?.textContent).toBe('第4章')
    list.render([question, { ...request, message: '第二个先别动' }])
    expect(paper.querySelector('[aria-pressed=true]')).toBeNull()
    expect(events.act).not.toHaveBeenCalled()
    list.dispose()
  })
  it('retries the original failed click without adding another visible message', () => {
    const retry = vi.fn(async () => {})
    const { list, paper, events } = mount(retry)
    const failed: InkTurn = { ...request, pending: false, buttonReply: true, replyTo: { turnId: question.id, side: 'ink' },
      reply: { text: '', delivery: 'not-sent' } }
    list.render([question, failed])
    const button = paper.querySelector<HTMLButtonElement>('.retry-one')!
    button.click()
    button.click()
    expect(retry).toHaveBeenCalledExactlyOnceWith(request.id)
    expect(events.act).not.toHaveBeenCalled()
    list.render([question, { ...failed, reply: { text: '继续。' } }])
    expect(paper.querySelector('.retry-one,.bubble.user,.rx-quote,.ink-receipt')).toBeNull()
    list.dispose()
  })
  it('keeps historical options visible but inactive when the author typed their own answer', () => {
    const { events, list, paper } = mount()
    list.render([question, { ...request, message: '先写第6章' }])
    const buttons = [...paper.querySelectorAll<HTMLButtonElement>('.message-options button')]
    expect(paper.querySelector('[aria-pressed=true]')).toBeNull()
    expect(paper.querySelector('.bubble.user')?.textContent).toContain('先写第6章')
    expect(buttons.map(b => b.textContent)).toEqual(question.reply.quickReplies)
    expect(buttons.every(b => b.disabled)).toBe(true)
    buttons[0].click()
    expect(events.act).not.toHaveBeenCalled()
    list.dispose()
  })
  it('does not lock the options if the normal composer cannot accept the chat reply', () => {
    const event = commands()
    event.act.mockReturnValueOnce(false)
    const row = optionRow('one', quickReplyOptions(question.id, ['第3章'], event, true))
    document.body.append(row)
    const button = row.querySelector('button')!
    button.click()
    expect(button.disabled).toBe(false)
    expect(button.getAttribute('aria-pressed')).toBe('false')
    button.click()
    expect(button.disabled).toBe(true)
    expect(event.act).toHaveBeenCalledTimes(2)
  })
  it('retains independently authorized one- and two-button actions rather than creating hidden grants', () => {
    const event = commands()
    const one = messageOptions(question.id, { kind: 'craft', label: '确认启用文笔' }, event)
    expect(one.map(c => c.label)).toEqual(['确认启用文笔'])
    one[0].select()
    expect(event.act).toHaveBeenLastCalledWith({ kind: 'craftConfirm', offerId: question.id })
    const two = messageOptions(question.id, { kind: 'action', label: '确认创建任务', detail: '使用创作额度' }, event)
    expect(two.map(c => c.label)).toEqual(['确认创建任务', '取消'])
    two[0].select()
    expect(event.act).toHaveBeenLastCalledWith({ kind: 'actionConfirm', offerId: question.id })
  })
})
