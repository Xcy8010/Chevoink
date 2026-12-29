// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import type { InkTurn } from '../../shared/contracts/ink-assistant'
import { inkVisits } from '@/features/ink-assistant/ink-situation'
import { transcript } from '@/features/ink-assistant/thread/transcript'
import { createInkOutbox } from '@/features/ink-assistant/thread/ink-outbox'

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

it.each(['uncertain', 'failed'] as const)('isolates a live cancellation through %s delivery and a late original response', result => {
  const box = createInkOutbox('a', 1)
  const request = (id: string, offerId: string, kind: 'actionConfirm' | 'actionCancel' = 'actionCancel') =>
    ({ command: { id, epoch: 1, action: { kind, offerId } } })
  const active = request('original', 'first', 'actionConfirm')
  const cancel = request('stop', 'second')
  const other = request('another', 'third')
  expect(box.start(active, false)).toBe(true)
  expect(box.start(request('revert', 'first'), false)).toBe(false)
  expect(box.start(cancel, false)).toBe(true)
  expect(box.start(request('again', 'second'), false)).toBe(false)
  expect(box.start(other, false)).toBe(true)
  box.finish(cancel, result === 'uncertain' ? result : { text: '', delivery: 'not-sent' })
  expect(box.start(request('new-command', 'second'), false)).toBe(false)
  expect(box.start(cancel, true)).toBe(true)
  box.finish(active, { text: '已完成' })
  expect(box.active('stop')).toBe(true)
  expect(box.active('another')).toBe(true)
  box.finish(cancel, { text: '已取消' })
  expect(box.active('another')).toBe(true)
  box.finish(other, { text: '已取消' })
  expect(box.read().sending).toBe(false)
})

it('captures committed context before opening, and never serializes draft or stale selection text', () => {
  vi.useFakeTimers()
  const visits = inkVisits()
  const route = visits.route('/studio/novel/story', false)
  const hooks = { open: vi.fn(), settings: vi.fn(), sessionId: 'first' }
  route.binding.current = hooks
  route.visit()
  const chapter = { id: 'chapter', savedAt: 30, start: 12, end: 20, text: 'private draft' }
  route.binding.current = { ...hooks, sessionId: 'second', chapter }
  expect(route.situation(true)).toMatchObject({
    previous: 'editor', page: 'editor', entry: 'pet',
    chapter: { id: 'chapter', savedAt: 30, start: 12, end: 20 },
    recent: { novelId: 'story', sessionId: 'second' },
  })
  expect(JSON.stringify(route.situation(true))).not.toContain('private')
  route.binding.current = { ...hooks, chapter: { id: 'unsaved', start: 4, end: 5 } }
  expect(route.situation(true).chapter).toBeUndefined()
  route.binding.current = { ...hooks, setting: 'appearance', chapter }
  expect(route.situation(true)).toMatchObject({ page: 'settings', setting: 'appearance', chapter: undefined })
  visits.fromPet()
  route.binding.current = null
  const assistant = visits.route('/studio', true)
  expect(assistant.novelId).toBeUndefined()
  expect(assistant.situation(false)).toMatchObject({ page: 'assistant', entry: 'pet', previous: 'settings',
    recent: { novelId: 'story', sessionId: 'first' }, chapter: undefined })
  expect(inkVisits().route('/studio', true).situation(false).recent).toBeUndefined()
  vi.advanceTimersByTime(30 * 60_000)
  expect(assistant.situation(false)).toMatchObject({ previous: undefined, recent: undefined })
})

it('keeps each cancellation on its live server row across later completions, revocation and promotion', () => {
  const paper = document.createElement('div')
  const act = vi.fn()
  const actions = { record: vi.fn(), paint: vi.fn(), forget: vi.fn() } as unknown as Parameters<typeof transcript>[1]
  const list = transcript(paper, actions, { act, navigate: vi.fn(), photo: vi.fn(), end: vi.fn() })
  const at = new Date().toISOString()
  const turns: InkTurn[] = [
    { id: 'approval', at, reply: { text: '继续吗？', component: { kind: 'action', label: '确认', detail: '核对' } } },
    { id: 'waiting', at, acknowledgement: '等待上一张', pending: true, reply: { text: '' } },
    { id: 'cover', at, reply: { text: '哪本书？', component: { kind: 'books', url: '', askTitle: true, options: [] } } },
    { id: 'completion', at, reply: { text: '任务已完成' } },
  ]
  const state = { nickname: '', version: 2 }
  const choices = { ...state, coverQuestionId: 'cover', pendingReplacement: { turnId: 'waiting', offerId: 'draw' } }
  const buttons = () => Array.from(paper.querySelectorAll<HTMLButtonElement>('.message-options button'))
  list.render(turns, undefined, choices)
  expect(buttons().map(b => b.textContent)).toEqual(['确认', '取消', '取消改画', '取消'])
  buttons()[2].click()
  buttons()[3].click()
  expect(act.mock.calls).toEqual([[{ kind: 'actionCancel', offerId: 'draw' }], [{ kind: 'actionCancel', offerId: 'cover' }]])
  list.render(turns, undefined, { ...choices, pendingReplacement: { turnId: 'waiting', offerId: 'next' } })
  buttons()[2].click()
  expect(act).toHaveBeenLastCalledWith({ kind: 'actionCancel', offerId: 'next' })
  list.render(turns, undefined, state)
  expect(buttons().map(b => b.textContent)).toEqual(['确认', '取消'])
  list.render(turns.map(t => ({ ...t, pending: false })), undefined, { ...choices, coverQuestionId: 'missing' })
  expect(buttons().map(b => b.textContent)).toEqual(['确认', '取消'])
  list.dispose()
})
