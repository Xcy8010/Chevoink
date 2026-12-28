// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useShellStore } from '@/store/useShellStore'
import { InkActivityPanel } from '@/features/ink-assistant/InkActivityPanel'
import { useInspector, useInspectorSession } from '@/features/ink-assistant/thread/use-activity-panel'
import { useInkDraftScope } from '@/features/ink-assistant/thread/use-ink-draft'
import { InkNoticeSettings } from '@/features/ink-assistant/InkNoticeSettings'
import { InkResetDialog } from '@/features/ink-assistant/InkResetDialog'
import { inkApi } from '@/features/ink-assistant/ink-client'
import * as context from '@/features/ink-assistant/ink-context'
import type { InkThread } from '@/features/ink-assistant/use-ink-thread'
import { inkCommand, type InkTurn, type InkView } from '../../shared/contracts/ink-assistant'

const view: InkView = {
  version: 7, epoch: 3, profile: { name: '小墨', look: 'ink' }, silence: null,
  inbox: { epoch: 3, received: 2, seen: 2 }, turns: [],
  agreements: [
    { id: crypto.randomUUID(), kind: 'watch', text: '留意渡船的时间' },
    { id: crypto.randomUUID(), kind: 'remind', text: '核对航海日志', repeat: 'weekdays', due: Date.parse('2027-02-03T12:10:00Z'), zone: 'Asia/Shanghai' },
  ],
}
const target = { sessionId: 'a', novelId: 'b', title: '第一稿', novelTitle: '海港' }
const id = crypto.randomUUID()
const answer = crypto.randomUUID()
const first: InkTurn = {
  id, at: '2026-03-02T09:00:00Z', message: '查一下第一艘船出发的时间', acknowledgement: '收到，我去查。',
  answeredBy: answer, reply: { text: '' },
  activity: { kind: 'assigning', state: 'done', title: '交给「第一稿」', summary: '第一艘船周二离港', steps: [
    { side: 'user', title: '已收到你的消息', state: 'done' },
    { side: 'ack', title: '查找记录', state: 'done' },
    { side: 'ink', title: '已找到记录', state: 'done' },
  ] },
}
const reply: InkTurn = {
  id: answer, resultOf: id, at: '2026-03-04T17:00:00Z',
  reply: { text: '第一艘船周二离港', component: { kind: 'task', target, by: '小墨', status: 'done' } },
}
const queued: InkTurn = {
  ...first, id: crypto.randomUUID(), at: '2026-03-06T09:00:00Z', answeredBy: undefined, message: '再看一下第二艘船',
  reply: { text: '排队中', component: { kind: 'task', target, by: '小墨', status: 'queued' } },
  activity: { ...first.activity!, state: 'running', summary: '等待回复', steps: first.activity!.steps.slice(0, 2) },
}

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.useRealTimers(); sessionStorage.clear() })

function activity(turns: InkTurn[], state: Partial<InkThread> = {}) {
  const jump = vi.fn(), resume = vi.fn(), send = vi.fn(() => true)
  const thread = { view, turns, send, ...state } as InkThread
  function Panel() {
    const scope = useInkDraftScope('writer', 3)
    const inspector = useInspector({ draft: scope, full: true, mini: false, owner: 'writer', identity: view })
    return createElement(InkActivityPanel, { thread, inspector, jump, resume, edit: vi.fn(), settings: vi.fn() })
  }
  const ui = render(createElement(Panel))
  return { ...ui, jump, resume, send }
}

describe('activity navigation', () => {
  it('distinguishes same-name requests by date and source, and locates each step and the later result', () => {
    const { jump, container } = activity([first, reply, queued])
    expect(screen.getAllByText('交给「第一稿」')).toHaveLength(2)
    expect(Array.from(container.querySelectorAll('time'), el => el.dateTime)).toEqual([queued.at, first.at])
    fireEvent.click(screen.getByText(queued.message!))
    fireEvent.click(screen.getByText(first.message!))
    fireEvent.click(screen.getByText('查看结果'))
    fireEvent.click(screen.getByText('3 步'))
    fireEvent.click(screen.getByText('查找记录'))
    fireEvent.click(screen.getByText('已找到记录'))
    expect(jump.mock.calls).toEqual([[queued.id, 'user'], [id, 'user'], [answer, 'ink'], [id, 'ack'], [answer, 'ink']])
  })

  it('keeps a late result navigable while its request is on an older page', () => {
    const { jump } = activity([reply])
    fireEvent.click(screen.getByText('回到委托'))
    fireEvent.click(screen.getByText('查看结果'))
    expect(jump.mock.calls).toEqual([[id, 'user'], [answer, 'ink']])
  })

  it('locates the assistant side even when the result shares the original turn', () => {
    const { jump } = activity([{ ...first, answeredBy: undefined, reply: reply.reply }])
    fireEvent.click(screen.getByText('查看结果'))
    expect(jump).toHaveBeenCalledWith(id, 'ink')
  })

  it('withdraws only the queued delivery and resumes this conversation', () => {
    const { send, resume } = activity([first, reply, queued])
    fireEvent.click(screen.getByText('撤回委托'))
    expect(send.mock.calls).toEqual([[{ kind: 'withdraw', deliveryId: queued.id }]])
    expect(resume).toHaveBeenCalledTimes(1)
  })

  it.each(['done', 'running', 'attention', 'pending', 'withdrawn'] as const)('hides withdrawal for %s', status => {
    activity([{ ...queued, reply: { text: '', component: { kind: 'task', target, by: '小墨', status } } }])
    expect(screen.queryByText('撤回委托')).toBeNull()
  })

  it.each([{ sending: true }, { reconnect: true }, { pending: queued }, { retry: vi.fn() }])('blocks another request while busy or offline', state => {
    const { send } = activity([queued], state)
    fireEvent.click(screen.getByText('撤回委托'))
    expect(send).not.toHaveBeenCalled()
  })

  it('does not repeat a withdrawal already accepted on another device', () => {
    const { send } = activity([{ ...queued, withdrawing: true }])
    fireEvent.click(screen.getByText('撤回中…'))
    expect(send).not.toHaveBeenCalled()
  })

  it('preserves panel choices across hosts, never across accounts or resets', () => {
    const session = renderHook(({ owner, epoch }) => useInkDraftScope(owner, epoch), { initialProps: { owner: 'writer', epoch: 3 } })
    const scope = session.result.current
    const host = { draft: scope, full: true, mini: false, owner: 'writer', identity: view }
    const one = renderHook(() => useInspector(host))
    act(() => { one.result.current.show(true); one.result.current.select({ tab: '文件', expanded: id }) })
    one.unmount()
    const back = renderHook(() => useInspector(host))
    expect(back.result.current.drawer).toBe(true)
    expect(back.result.current.selection).toEqual({ tab: '文件', expanded: id })
    back.result.current.carry()
    back.unmount()
    const popup = { ...host, full: false, mini: true }
    const two = renderHook(current => useInspector(current), { initialProps: popup })
    expect(two.result.current.selection).toEqual({ tab: '文件', expanded: id })
    expect(two.result.current.drawer).toBe(true)
    two.rerender({ ...popup, mini: false })
    expect(two.result.current.drawer).toBe(true)
    expect(JSON.parse(sessionStorage.getItem('chevoink:ink:inspector:writer:3')!).open).toBe(false)
    two.unmount()
    const reopened = renderHook(() => useInspector(popup))
    expect(reopened.result.current.drawer).toBe(false)
    expect(reopened.result.current.selection.tab).toBe('文件')
    reopened.unmount()
    for (const other of [{ owner: 'writer', epoch: 4 }, { owner: 'other', epoch: 4 }]) {
      session.rerender(other)
      const fresh = renderHook(() => useInspector({ ...host, owner: other.owner, identity: { ...view, epoch: other.epoch }, draft: session.result.current }))
      expect(fresh.result.current.selection.tab).toBe('活动')
      expect(fresh.result.current.selection.expanded).toBeUndefined()
      expect(fresh.result.current.drawer).toBe(false)
    }
  })

  it('restores only the selected tab and open state after reloading the same host', () => {
    const load = (full = true) => renderHook(() => useInspector({
      draft: useInkDraftScope('writer', 3), full, mini: !full, owner: 'writer', identity: view,
    }))
    const one = load()
    act(() => { one.result.current.show(true); one.result.current.select({ tab: '文件', expanded: id }) })
    one.unmount()
    const key = 'chevoink:ink:inspector:writer:3'
    expect(JSON.parse(sessionStorage.getItem(key)!)).toEqual({ tab: '文件', open: true, full: true })
    const two = load()
    expect(two.result.current.drawer).toBe(true)
    expect(two.result.current.selection).toEqual({ tab: '文件', expanded: undefined })
    two.unmount()
    const mini = load(false)
    expect(mini.result.current.drawer).toBe(false)
    expect(mini.result.current.selection.tab).toBe('文件')
    act(() => mini.result.current.show(true))
    mini.unmount()
    const reopened = load(false)
    expect(reopened.result.current.drawer).toBe(true)
    act(() => reopened.result.current.show(false))
    reopened.unmount()
    expect(load(false).result.current.drawer).toBe(false)
  })

  it('purges stale preferences on switching account, reset and logout, while tolerating session bootstrap', () => {
    const key = 'chevoink:ink:inspector:writer:3'
    const other = 'chevoink:ink:inspector:other:3'
    const authStatus = useShellStore.getState().authStatus
    const bootstrap = { owner: null as string | null, epoch: undefined as number | undefined }
    sessionStorage.setItem(key, '{}')
    sessionStorage.setItem(other, '{}')
    sessionStorage.setItem('unrelated', 'kept')
    useShellStore.setState({ authStatus: 'checking' })
    try {
      const session = renderHook(({ owner, epoch }) => useInspectorSession(owner, epoch), { initialProps: bootstrap })
      expect(sessionStorage.getItem(key)).toBe('{}')
      session.rerender({ owner: 'writer', epoch: undefined })
      expect(sessionStorage.getItem(key)).toBe('{}')
      expect(sessionStorage.getItem(other)).toBeNull()
      session.rerender({ owner: 'writer', epoch: 4 })
      expect(sessionStorage.getItem(key)).toBeNull()
      sessionStorage.setItem(other, '{}')
      session.rerender(bootstrap)
      act(() => useShellStore.setState({ authStatus: 'guest' }))
      expect(sessionStorage.getItem(other)).toBeNull()
      expect(sessionStorage.getItem('unrelated')).toBe('kept')
      session.unmount()
    } finally {
      act(() => useShellStore.setState({ authStatus }))
    }
  })

  it('ignores a malformed tab and still works when the browser blocks storage', () => {
    const key = 'chevoink:ink:inspector:writer:3'
    sessionStorage.setItem(key, JSON.stringify({ tab: 'other', open: true, full: true, expanded: id }))
    const load = () => renderHook(() => useInspector({
      draft: useInkDraftScope('writer', 3), full: true, mini: false, owner: 'writer', identity: view,
    }))
    const page = load()
    expect(page.result.current.drawer).toBe(false)
    expect(page.result.current.selection).toEqual({ tab: '活动', expanded: undefined })
    page.unmount()
    const denied = () => { throw new DOMException('private browsing', 'SecurityError') }
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(denied)
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(denied)
    const restricted = load()
    act(() => { restricted.result.current.show(true); restricted.result.current.select({ tab: '记忆' }) })
    expect(restricted.result.current.drawer).toBe(true)
    expect(restricted.result.current.selection.tab).toBe('记忆')
  })
})

function reset(snapshot = view, identity = snapshot) {
  const close = vi.fn(), refresh = vi.fn()
  vi.spyOn(context, 'useInk').mockReturnValue({ identity, refresh, updated: vi.fn() } as unknown as context.InkSessionState)
  const send = vi.spyOn(inkApi, 'execute').mockResolvedValue({ text: '已重置' })
  vi.spyOn(inkApi, 'view').mockResolvedValue({ ...snapshot, epoch: snapshot.epoch + 1, agreements: [] })
  render(createElement(InkResetDialog, { snapshot, close, changed: false }))
  const submit = screen.getByRole('button', { name: '重置对话' }) as HTMLButtonElement
  const enter = (value = '确认重置') => fireEvent.change(screen.getByRole('textbox'), { target: { value } })
  return { send, close, refresh, enter, submit }
}

describe('reset across all appearances', () => {
  it.each(['none', 'one', 'all'])('requires typed confirmation and keeps the exact selected set (%s)', async selection => {
    const { enter, submit, send, close } = reset()
    expect(screen.getByText(/所有形象共享/)).toBeTruthy()
    expect(screen.getByText('保留 0 项，取消 2 项')).toBeTruthy()
    expect(screen.getByText(/周一至周五提醒.*20:10/)).toBeTruthy()
    if (selection === 'one') {
      fireEvent.click(screen.getByText('核对航海日志'))
      expect(screen.getByText('保留 1 项，取消 1 项')).toBeTruthy()
    }
    if (selection === 'all') fireEvent.click(screen.getByText('全部保留'))
    enter('重置')
    expect(submit.disabled).toBe(true)
    enter()
    fireEvent.click(submit)
    await waitFor(() => expect(close).toHaveBeenCalledTimes(1))
    const request = inkCommand.parse(send.mock.calls[0][0])
    expect(request.epoch).toBe(3)
    expect(request.action).toEqual({ kind: 'reset', version: 7, confirm: '确认重置',
      agreements: selection === 'all' ? 'keep' : 'cancel', ...(selection === 'one' && { keepIds: [view.agreements![1].id] }) })
  })

  it('omits the agreements section when empty and blocks stale snapshots', () => {
    const { send, enter, submit, refresh } = reset({ ...view, agreements: undefined }, { ...view, version: 8 })
    expect(screen.queryByRole('checkbox')).toBeNull()
    expect(screen.queryByText('提醒和持续关注')).toBeNull()
    enter()
    fireEvent.click(submit)
    expect(refresh).toHaveBeenCalled()
    expect(send).not.toHaveBeenCalled()
  })

  it('preserves the original command after an uncertain delivery', async () => {
    const { send, enter, submit, close } = reset()
    send.mockRejectedValueOnce(Error('offline'))
    enter()
    fireEvent.click(submit)
    await screen.findByRole('alert')
    expect(screen.getAllByRole('checkbox').every(box => box.matches(':disabled'))).toBe(true)
    fireEvent.click(submit)
    await waitFor(() => expect(close).toHaveBeenCalled())
    expect(send.mock.calls[0][0]).toBe(send.mock.calls[1][0])
  })
})

describe('account quiet hours', () => {
  function settings() {
    vi.spyOn(inkApi, 'notices').mockResolvedValue({ mode: 'off', publicKey: null, owner: 'writer', binding: 'stub' })
    const save = vi.spyOn(inkApi, 'execute').mockResolvedValue({ text: '已保存' })
    const client = new QueryClient()
    const changed = vi.fn()
    const identity: InkView & { silence: NonNullable<InkView['silence']> } = {
      ...view, silence: { start: 1320, end: 480, zone: 'Asia/Shanghai' },
    }
    const node = (value = identity) => createElement(QueryClientProvider, { client },
      createElement(InkNoticeSettings, { identity: value, owner: 'writer', changed }))
    const ui = render(node())
    return { save, changed, identity, rerender: (value: typeof identity) => ui.rerender(node(value)) }
  }
  it('retains the schedule timezone, validates empty or equal times, and reads back the saved value', async () => {
    const { save, changed, identity } = settings()
    vi.spyOn(inkApi, 'identity').mockResolvedValue({ ...identity, version: 8, silence: { ...identity.silence, start: 1380 } })
    expect(screen.getByText('至次日')).toBeTruthy()
    const input = screen.getByLabelText('免打扰开始时间')
    for (const value of ['', '08:00']) {
      fireEvent.change(input, { target: { value } })
      expect(screen.getByText('保存').matches(':disabled')).toBe(true)
    }
    fireEvent.change(input, { target: { value: '23:00' } })
    fireEvent.click(screen.getByText('保存'))
    await waitFor(() => expect(changed).toHaveBeenCalled())
    expect(save.mock.calls[0][0].action).toEqual({ kind: 'silence', silence: { start: 1380, end: 480, zone: 'Asia/Shanghai' }, version: 7 })
    expect(screen.getByText('已保存免打扰设置。')).toBeTruthy()
  })
  it('allows returning to device settings and avoids overwriting a newer schedule', async () => {
    const { save, identity, rerender } = settings()
    vi.spyOn(inkApi, 'identity').mockResolvedValue({ ...identity, version: 9, silence: null })
    const from = screen.getByLabelText('免打扰开始时间') as HTMLInputElement
    fireEvent.change(from, { target: { value: '21:00' } })
    rerender({ ...identity, version: 8, silence: { ...identity.silence, start: 1200 } })
    expect(screen.getByText('保存').matches(':disabled')).toBe(true)
    fireEvent.click(screen.getByText('取消'))
    expect(from.value).toBe('20:00')
    fireEvent.click(screen.getByRole('button', { name: '免打扰' }))
    fireEvent.click(screen.getByText('跟随设备'))
    fireEvent.click(screen.getByText('保存'))
    await screen.findByText('已保存免打扰设置。')
    expect(save.mock.calls[0][0].action).toEqual({ kind: 'silence', silence: null, version: 8 })
    expect(screen.queryByLabelText('免打扰开始时间')).toBeNull()
  })
  it('displays a single quiet period until its real ending, independently of daily hours', async () => {
    vi.useFakeTimers()
    const { identity, rerender, save } = settings()
    const now = Date.now()
    rerender({ ...identity, quietOnce: { start: now + 1000, end: now + 2000 } })
    expect(screen.getByText('已安排一次免打扰')).toBeTruthy()
    expect(screen.getByText(/保存日常免打扰设置会同时取消这次安排/)).toBeTruthy()
    await act(async () => vi.advanceTimersByTimeAsync(1000))
    expect(screen.getByText('临时免打扰生效中')).toBeTruthy()
    await act(async () => vi.advanceTimersByTimeAsync(1000))
    expect(screen.queryByText('临时免打扰生效中')).toBeNull()
    expect(screen.getByText('至次日')).toBeTruthy()
    expect(save).not.toHaveBeenCalled()
  })
  it('requires a fresh edit before clearing a temporary schedule added elsewhere', async () => {
    const { identity, rerender, save } = settings()
    const from = screen.getByLabelText('免打扰开始时间')
    fireEvent.change(from, { target: { value: '23:00' } })
    rerender({ ...identity, version: 8, quietOnce: { start: Date.now() - 1000, end: Date.now() + 120_000 } })
    expect(screen.getByText('保存').matches(':disabled')).toBe(true)
    fireEvent.click(screen.getByText('取消'))
    fireEvent.change(from, { target: { value: '23:00' } })
    vi.spyOn(inkApi, 'identity').mockResolvedValue({ ...identity, version: 9, silence: { ...identity.silence, start: 1380 } })
    fireEvent.click(screen.getByText('保存'))
    await screen.findByText('已保存免打扰设置。')
    expect(save.mock.calls[0][0].action).toMatchObject({ kind: 'silence', version: 8 })
    expect(screen.queryByText('临时免打扰生效中')).toBeNull()
  })
})
