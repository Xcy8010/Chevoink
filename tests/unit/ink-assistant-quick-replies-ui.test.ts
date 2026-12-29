// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { InkTurn } from '../../shared/contracts/ink-assistant'
import { messageOptions, optionRow, quickReplyOptions } from '../../src/features/ink-assistant/thread/message-options'
import { messageActions } from '../../src/features/ink-assistant/thread/chat-actions.js'
import { transcript } from '../../src/features/ink-assistant/thread/transcript'

afterEach(() => { document.body.replaceChildren(); vi.unstubAllGlobals() })

function commands() { return { act: vi.fn(() => true), navigate: vi.fn() } }
function mount() {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('matchMedia', () => ({ matches: true }))
  const thread = document.createElement('div')
  thread.innerHTML = '<header></header><div class="history"><div class="paper"></div></div><footer><textarea></textarea></footer>'
  document.body.append(thread)
  const log = thread.querySelector<HTMLElement>('.history')!, paper = thread.querySelector<HTMLElement>('.paper')!
  const actions = messageActions({ paper, log, thread, name: () => '小墨', input: thread.querySelector('textarea')!,
    onReaction: vi.fn(), onViewport: vi.fn(), openPhoto: vi.fn() })
  const events = commands()
  const list = transcript(paper, actions, { ...events, end: vi.fn(), photo: vi.fn() })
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
    expect(events.act).toHaveBeenCalledExactlyOnceWith({ kind: 'chat', text: '第4章', replyTo: { turnId: question.id, side: 'ink' } })
    expect(buttons.every(b => b.disabled)).toBe(true)
    list.render([question, request])
    expect([...paper.querySelectorAll<HTMLButtonElement>('.message-options button')].every(b => b.disabled)).toBe(true)
    list.dispose()
  })
  it('keeps historical options visible but inactive when the author typed their own answer', () => {
    const { events, list, paper } = mount()
    list.render([question, { ...request, message: '先写第6章' }])
    const buttons = [...paper.querySelectorAll<HTMLButtonElement>('.message-options button')]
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
