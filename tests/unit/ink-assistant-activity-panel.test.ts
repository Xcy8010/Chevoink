// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useShellStore } from '@/store/useShellStore'
import { ToastProvider } from '@/components/ui/Toast'
import { activityConversation } from '@/features/ink-assistant/thread/activity-item'
import { InkActivityPanel } from '@/features/ink-assistant/InkActivityPanel'
import { dismissInkInspector, useInspector, useInspectorSession } from '@/features/ink-assistant/thread/use-activity-panel'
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
    return createElement(InkActivityPanel, { thread, inspector: { ...inspector, drawer: true }, jump, resume, edit: vi.fn(), settings: vi.fn() })
  }
  const ui = render(createElement(Panel))
  return { ...ui, jump, resume, send, update(next: Partial<InkThread>) { Object.assign(thread, next); ui.rerender(createElement(Panel)) } }
}

function openOptions(index = 0) {
  fireEvent.click(document.querySelectorAll('.event-row')[index])
  fireEvent.click(screen.getByLabelText('更多活动操作'))
}

describe('activity navigation', () => {
  it('follows authorized result and quote links only, with no sibling activities or stale descendants', () => {
    const original = { ...first, replyTo: { turnId: queued.id, side: 'user' as const } }
    const follow = { ...reply, id: 'explicit', resultOf: undefined, replyTo: { turnId: answer, side: 'ink' as const } }
    const sibling = { ...follow, id: 'unrelated', replyTo: original.replyTo }
    const independent = { ...original, id: 'separate', replyTo: follow.replyTo }
    const rows = [queued, original, sibling, reply, follow, independent]
    const quote = { id: queued.id, at: queued.at, message: queued.message, reply: { text: '' } }
    expect(activityConversation(rows, id)?.turns).toEqual([quote, original, reply, follow])
    expect(activityConversation(rows.filter(row => row !== reply), id)?.turns).toEqual([quote, original])
    const quotedReply = { ...original, replyTo: { turnId: queued.id, side: 'ink' as const } }
    expect(activityConversation([queued, quotedReply], id)?.turns[0]).toEqual({ id: queued.id, at: queued.at, reply: queued.reply })
    expect(activityConversation([{ ...queued, pending: true }, quotedReply], id)?.turns).toEqual([quotedReply])
    expect(activityConversation([original, { ...reply, id: 'orphan' }], id)?.turns).toEqual([original])
    expect(activityConversation(rows.filter(row => row !== original), id)).toBeUndefined()
    expect(activityConversation([reply], answer)?.turns).toEqual([reply])
    expect(activityConversation([first, reply], answer)).toBeUndefined()
    expect(activityConversation(rows, sibling.id)).toBeUndefined()
  })

  it('links a confirmed drawing to its real request, keeps progress read-only and never echoes a button label', () => {
    const request = { id: 'original', at: first.at, message: '请给这本书画一张冬日的封面。', reply: { text: '' } }
    const current: InkTurn = { id: 'draw', at: queued.at, message: '确认执行', pending: true, reply: { text: '' },
      activity: { kind: 'cover', state: 'running', title: '绘制作品封面', requestId: request.id, summary: '正在绘制冬日封面', steps: [
        { side: 'user', title: '已确认绘图请求', state: 'done' },
        { side: 'ack', title: '已核对目标作品', state: 'done', nonNavigable: true },
        { side: 'ink', title: '正在绘制冬日封面', state: 'running' },
      ] } }
    const { container, jump, send } = activity([request, current])
    fireEvent.click(container.querySelector('.event-row')!)
    expect(screen.queryByText('确认执行')).toBeNull()
    const steps = container.querySelectorAll<HTMLButtonElement>('.event-step')
    expect(steps[0].textContent).toContain(request.message)
    expect(steps[1].disabled).toBe(true)
    expect(steps[2].getAttribute('aria-current')).toBe('step')
    expect(steps[2].disabled).toBe(true)
    fireEvent.click(steps[0])
    fireEvent.click(screen.getByLabelText('更多活动操作'))
    fireEvent.click(screen.getByText('回到委托'))
    expect(jump.mock.calls).toEqual([[request.id, 'user'], [request.id, 'user']])
    expect(send).not.toHaveBeenCalled()
  })

  it('uses the linked model bubble and its read time in the focused task view, never an adjacent reply', () => {
    const request = { id: 'question', at: first.at, modelReadAt: first.at, message: '只核对人名，不改原文。', reply: { text: '' } }
    const link = { kind: 'session' as const, novelId: target.novelId, sessionId: target.sessionId, title: target.title, label: '查看「第一稿」', below: true as const }
    const speech = { id: 'heading', at: first.at, modelMessageOf: request.id, reply: { text: '我只对人名。', links: [link] } }
    const other = { ...speech, id: 'sibling', reply: { ...speech.reply, text: '这是另一次回答。' } }
    const task: InkTurn = { ...queued, message: undefined, acknowledgement: undefined, reply: { ...queued.reply, status: true },
      activity: { ...queued.activity!, requestId: request.id, responseId: speech.id, steps: [
        { side: 'user', state: 'done', title: '已确认委托' }, { side: 'ink', state: 'running', title: '正在核对人名' },
      ] } }
    const rows = [request, speech, other, task]
    const focused = activityConversation(rows, task.id)!.turns
    expect(focused).toHaveLength(2)
    expect(focused[0]).toMatchObject({ id: request.id, modelReadAt: first.at, message: request.message })
    expect(focused[1]).toMatchObject({ id: speech.id, reply: speech.reply })
    expect(activityConversation([request, other, task], task.id)?.turns.some(t => t.id === other.id)).toBe(false)
    const { jump, container } = activity(rows)
    fireEvent.click(container.querySelector('.event-row')!)
    fireEvent.click(screen.getByText('正在核对人名'))
    expect(jump).toHaveBeenCalledWith(speech.id, 'ink')
  })

  it.each(['approval', 'question'] as const)('keeps %s on the progress step, its link in the introduction and its own navigation target', input => {
    const request: InkTurn = { id: 'author', at: first.at, message: '对一下名字。', reply: { text: '' } }
    const speech: InkTurn = { id: 'intro', at: first.at, modelMessageOf: request.id, reply: { text: '我对一下船员名单。', links: [
      { kind: 'session', novelId: target.novelId, sessionId: target.sessionId, title: target.title, label: '查看「第一稿」', below: true },
    ] } }
    const title = input === 'approval' ? '等待你确认' : '等待你回答'
    const task: InkTurn = { ...first, message: undefined, acknowledgement: undefined,
      activity: { ...first.activity!, state: 'attention', summary: title, needsInput: input, responseId: speech.id, requestId: request.id, steps: [
        { side: 'user', title: '已确认委托', state: 'done' }, { side: 'ink', title, state: 'attention' },
      ] } }
    const notice: InkTurn = { ...reply, reply: { status: true, text: '创作会话有待处理的请求。',
      component: { kind: 'task', status: 'attention', target, by: '小墨' } } }
    const turns = [request, speech, task, notice]
    const focused = activityConversation(turns, task.id)?.turns
    expect(focused?.map(t => t.id)).toEqual([request.id, speech.id])
    expect(focused?.at(-1)?.reply).toEqual(speech.reply)
    const { container, jump, send } = activity(turns)
    openOptions()
    fireEvent.click(screen.getByText('查看结果'))
    fireEvent.click(container.querySelectorAll('.event-step')[1])
    expect(jump.mock.calls).toEqual([[answer, 'ink'], [answer, 'ink']])
    expect(send).not.toHaveBeenCalled()
    // A real result must never be replaced by the introduction.
    const material = { ...notice, reply: { ...notice.reply, statusText: '需要选择原名或笔名。' } }
    expect(activityConversation([request, speech, task, material], task.id)?.turns.at(-1)?.id).toBe(answer)
  })

  it.each(['question', 'failed', 'withdrawn'] as const)('keeps the current %s receipt and its actual target after a linked introduction', issue => {
    const request = { id: 'request', at: first.at, message: '检查这封信。', reply: { text: '' } }
    const speech: InkTurn = { id: 'speech', at: first.at, modelMessageOf: request.id, reply: { text: '我先对收信人。', links: [
      { kind: 'session', novelId: target.novelId, sessionId: target.sessionId, title: target.title, label: '查看「第一稿」', below: true },
    ] } }
    const state = issue === 'withdrawn' ? 'cancelled' : 'attention'
    const late = issue === 'question'
    const text = late ? '有问题待回答。' : issue === 'failed' ? '请查看任务状态。' : '已撤回。'
    const notice: InkTurn['reply'] = { status: true, text,
      component: { kind: 'task', status: issue === 'withdrawn' ? 'withdrawn' : 'attention', target, by: '小墨' } }
    const task: InkTurn = { ...first, message: undefined, acknowledgement: undefined, answeredBy: late ? answer : undefined,
      reply: late ? { text: '' } : notice,
      activity: { ...first.activity!, state, responseId: speech.id, requestId: request.id, steps: [
        { side: 'user', title: '已确认委托', state: 'done' }, { side: 'ink', title: '查看最新回执', state },
      ] } }
    const turns = [request, speech, task, ...(late ? [{ ...reply, reply: notice }] : [])]
    const latest = late ? answer : task.id
    expect(activityConversation(turns, task.id)?.turns.at(-1)).toMatchObject({ id: latest, reply: notice })
    const { container, jump, send } = activity(turns)
    openOptions()
    fireEvent.click(screen.getByText(state === 'attention' ? '查看结果' : '查看回复'))
    fireEvent.click(container.querySelectorAll('.event-step')[1])
    expect(jump.mock.calls).toEqual([[latest, 'ink'], [latest, 'ink']])
    expect(send).not.toHaveBeenCalled()
  })

  it('only offers navigation on a real attention message and never completes the task', () => {
    const { container, send, jump } = activity([{ ...first, activity: { ...first.activity!, state: 'attention', steps: [
      { side: 'user', title: '收到委托', state: 'done' },
      { side: 'ack', title: '等待', state: 'attention', ...{ nonNavigable: true } },
      { side: 'ink', title: '需关注', state: 'attention' },
    ] } }, reply])
    fireEvent.click(container.querySelector('.event-row')!)
    const buttons = container.querySelectorAll<HTMLButtonElement>('.event-step')
    expect(buttons[1].disabled).toBe(true)
    expect(buttons[1].dataset.hint).toBeUndefined()
    expect(buttons[2].dataset.hint).toBe('查看需关注的回复')
    fireEvent.click(buttons[2])
    expect(jump).toHaveBeenCalledWith(answer, 'ink')
    expect(send).not.toHaveBeenCalled()
  })

  it('gives foreground dialogs and IME priority before native back reaches an open phone drawer', () => {
    const host = document.createElement('div')
    host.id = 'ink-dialog-layer'
    const root = host.attachShadow({ mode: 'open' })
    root.innerHTML = '<div data-ink-phone><div class="drawer"><textarea></textarea></div></div><dialog open></dialog>'
    const drawer = root.querySelector<HTMLElement>('.drawer')!
    const dialog = root.querySelector('dialog')!
    const input = root.querySelector('textarea')!
    const escape = vi.fn(), cancel = vi.fn()
    input.addEventListener('keydown', escape)
    dialog.addEventListener('cancel', cancel)
    document.body.append(host)
    try {
      input.focus()
      expect(dismissInkInspector()).toBe(true)
      expect(cancel).toHaveBeenCalledOnce()
      dialog.remove()
      drawer.dataset.composing = ''
      expect(dismissInkInspector()).toBe(true)
      expect(escape).not.toHaveBeenCalled()
      delete drawer.dataset.composing
      expect(dismissInkInspector()).toBe(true)
      expect(escape.mock.calls[0][0].key).toBe('Escape')
      drawer.hidden = true
      expect(dismissInkInspector()).toBe(false)
    } finally { host.remove() }
  })

  it('removes memory from the tabs and migrates legacy navigation without exposing saved content', () => {
    const key = 'chevoink:ink:inspector:writer:3'
    sessionStorage.setItem(key, JSON.stringify({ tab: '记忆', expanded: id, open: true, full: true }))
    const { container } = activity([first])
    expect(screen.getAllByRole('tab').map(el => el.textContent)).toEqual(['活动', '文件', '自定义'])
    expect(screen.getByText('管理记忆')).toBeTruthy()
    expect(container.querySelector('.ink-memories')).toBeNull()
    expect(JSON.parse(sessionStorage.getItem(key)!)).toEqual({ tab: '自定义', open: true, full: true })
  })

  it('clears the detail and menu when a row is no longer available', () => {
    const { update, container } = activity([first])
    openOptions()
    expect(screen.getByText('查看结果')).toBeTruthy()
    update({ turns: [] })
    expect(container.querySelector('.event-menu,.event-scroll')).toBeNull()
    expect(screen.queryByText(first.message!)).toBeNull()
    update({ turns: [first] })
    expect(container.querySelector('.event-scroll')).toBeNull()
    openOptions()
    update({ view: undefined, reconnect: true })
    expect(container.querySelector('.event-menu,.event-row,.event-scroll')).toBeNull()
    expect(screen.getByText('重试')).toBeTruthy()
  })

  it('drops stale detail on a failed refresh and never reopens it on reconnect', () => {
    const { update, container } = activity([first])
    openOptions()
    update({ reconnect: true })
    expect(container.querySelector('.event-menu,.event-scroll')).toBeNull()
    update({ reconnect: false })
    expect(container.querySelector('.event-scroll')).toBeNull()
  })

  it('counts consecutive identical receipts without merging a different action or a pending step', () => {
    const read = { title: '已查询章节原文', side: 'ack', state: 'done', nonNavigable: true } as const
    const steps = [first.activity!.steps[0], read, read, read, { ...read, title: '已查询章节标题' }, read,
      { side: 'ink', title: '正在对照章节', state: 'running' } as const]
    const { container } = activity([{ ...first, activity: { ...first.activity!, steps, state: 'running' } }])
    fireEvent.click(container.querySelector('.event-row')!)
    expect(Array.from(container.querySelectorAll('.event-step b'), el => el.textContent)).toEqual([
      '已收到你的消息', '已查询章节原文（3次）', '已查询章节标题', '已查询章节原文', '正在对照章节',
    ])
    expect(steps[1].title).toBe('已查询章节原文')
    expect(steps).toHaveLength(7)
  })

  it('shows only the first step and last five updates until expanded, with no jump for public updates', () => {
    const events = Array.from({ length: 7 }, (_, i) => ({
      title: '核对进度' + i, state: 'done' as const, side: 'ack' as const, nonNavigable: true as const, summary: '公开摘要' + i,
    }))
    const { jump, container } = activity([{ ...first, activity: { ...first.activity!, steps: [first.activity!.steps[0], ...events] } }])
    fireEvent.click(container.querySelector('.event-row')!)
    expect(container.querySelectorAll('.event-step')).toHaveLength(6)
    expect(screen.queryByText('核对进度0')).toBeNull()
    fireEvent.click(screen.getByText('显示更早的更新'))
    expect(container.querySelectorAll('.event-step')).toHaveLength(8)
    fireEvent.click(screen.getByText('公开摘要0'))
    expect(jump).not.toHaveBeenCalled()
    fireEvent.click(screen.getByText('进度'))
    expect(container.querySelector('.event-step')).toBeNull()
  })

  it('distinguishes same-name requests by date and source, and locates each step and the later result', () => {
    const { jump, container } = activity([first, reply, queued])
    expect(screen.getAllByText('交给「第一稿」')).toHaveLength(2)
    const rows = container.querySelectorAll('.event-row')
    expect(rows[0].getAttribute('aria-label')).toContain('3月6日')
    expect(rows[1].getAttribute('aria-label')).toContain('3月2日')
    openOptions()
    expect(jump).not.toHaveBeenCalled()
    fireEvent.click(screen.getByText('回到委托'))
    fireEvent.click(screen.getByLabelText('返回活动'))
    expect(document.activeElement).toBe(rows[0])
    fireEvent.click(rows[1])
    fireEvent.click(screen.getByText(first.message!))
    fireEvent.click(screen.getByLabelText('更多活动操作'))
    fireEvent.click(screen.getByText('查看结果'))
    fireEvent.click(screen.getByText('查找记录'))
    fireEvent.click(screen.getByText('已找到记录'))
    expect(jump.mock.calls).toEqual([[queued.id, 'user'], [id, 'user'], [answer, 'ink'], [id, 'ack'], [answer, 'ink']])
  })

  it('keeps a late result navigable while its request is on an older page', () => {
    const { jump } = activity([reply])
    openOptions()
    fireEvent.click(screen.getByText('回到委托'))
    fireEvent.click(screen.getByLabelText('更多活动操作'))
    fireEvent.click(screen.getByText('查看结果'))
    expect(jump.mock.calls).toEqual([[id, 'user'], [answer, 'ink']])
  })

  it('locates the assistant side even when the result shares the original turn', () => {
    const { jump } = activity([{ ...first, answeredBy: undefined, reply: reply.reply }])
    openOptions()
    fireEvent.click(screen.getByText('查看结果'))
    expect(jump).toHaveBeenCalledWith(id, 'ink')
  })

  it('withdraws only the queued delivery and resumes this conversation', () => {
    const { send, resume } = activity([first, reply, queued])
    openOptions()
    fireEvent.click(screen.getByText('撤回委托'))
    expect(send.mock.calls).toEqual([[{ kind: 'withdraw', deliveryId: queued.id }]])
    expect(resume).toHaveBeenCalledTimes(1)
  })

  it.each(['done', 'running', 'attention', 'pending', 'withdrawn'] as const)('hides withdrawal for %s', status => {
    activity([{ ...queued, reply: { text: '', component: { kind: 'task', target, by: '小墨', status } } }])
    openOptions()
    expect(screen.queryByText('撤回委托')).toBeNull()
  })

  it.each([{ sending: true }, { reconnect: true }, { pending: queued }, { retry: vi.fn() }])('blocks another request while busy or offline', state => {
    const { send } = activity([queued], state)
    openOptions()
    fireEvent.click(screen.getByText('撤回委托'))
    expect(send).not.toHaveBeenCalled()
  })

  it('does not repeat a withdrawal already accepted on another device', () => {
    const { send } = activity([{ ...queued, withdrawing: true }])
    openOptions()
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
    act(() => { restricted.result.current.show(true); restricted.result.current.select({ tab: '自定义', memory: true }) })
    expect(restricted.result.current.drawer).toBe(true)
    expect(restricted.result.current.selection).toEqual({ tab: '自定义', memory: true })
  })
})

function reset(snapshot = view, identity = snapshot) {
  const close = vi.fn(), refresh = vi.fn(), resetComplete = vi.fn()
  vi.spyOn(context, 'useInk').mockReturnValue({ identity, refresh, resetComplete, updated: vi.fn() } as unknown as context.InkSessionState)
  const send = vi.spyOn(inkApi, 'execute').mockResolvedValue({ text: '已重置' })
  vi.spyOn(inkApi, 'view').mockResolvedValue({ ...snapshot, epoch: snapshot.epoch + 1, agreements: [] })
  render(createElement(InkResetDialog, { snapshot, close, changed: false }))
  const submit = screen.getByRole('button', { name: '重置对话' }) as HTMLButtonElement
  const enter = (value = '确认重置') => fireEvent.change(screen.getByRole('textbox'), { target: { value } })
  return { send, close, refresh, enter, submit, resetComplete }
}

describe('reset across all appearances', () => {
  it('signals success only for a committed reset by this device, even if sync remounted the dialog', async () => {
    const { send, enter, submit, resetComplete } = reset()
    const pending = Promise.withResolvers<{ text: string; resetEpoch: number }>()
    send.mockReturnValueOnce(pending.promise)
    enter()
    fireEvent.click(submit)
    fireEvent.click(submit)
    expect(send).toHaveBeenCalledOnce()
    expect(resetComplete).not.toHaveBeenCalled()
    cleanup()
    pending.resolve({ text: '', resetEpoch: view.epoch + 1 })
    await waitFor(() => expect(resetComplete).toHaveBeenCalledOnce())
  })

  it('never celebrates a stale command just because another device advanced the epoch', async () => {
    const { send, enter, submit, close, resetComplete } = reset()
    send.mockResolvedValueOnce({ text: '设置已有变化' })
    enter()
    fireEvent.click(submit)
    await waitFor(() => expect(close).toHaveBeenCalledOnce())
    expect(resetComplete).not.toHaveBeenCalled()
  })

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
      createElement(ToastProvider, { children: createElement(InkNoticeSettings, { identity: value, owner: 'writer', changed }) }))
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
  it('shows a transient save failure in a toast without discarding the draft', async () => {
    const { save } = settings()
    save.mockRejectedValueOnce(new Error('offline'))
    const input = screen.getByLabelText('免打扰开始时间') as HTMLInputElement
    fireEvent.change(input, { target: { value: '23:00' } })
    fireEvent.click(screen.getByText('保存'))
    const error = await screen.findByText('没能保存这段时间，请稍后再试。')
    expect(error.closest('.animate-toast-slide-down')).toBeTruthy()
    expect(error.closest('.studio-settings-group')).toBeNull()
    expect(input.value).toBe('23:00')
    expect(screen.getByText('保存').matches(':disabled')).toBe(false)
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
