// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import { createElement, useLayoutEffect, useSyncExternalStore } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { InkComposer } from '@/features/ink-assistant/InkComposer'
import { useShellStore } from '@/store/useShellStore'
import { inkApi } from '@/features/ink-assistant/ink-client'
import { inkVisits } from '@/features/ink-assistant/ink-situation'
import { listenInkStudio, observeInkPlanWrites } from '@/features/ink-assistant/ink-studio-sync'
import { InkContext, type InkSessionState } from '@/features/ink-assistant/ink-context'
import { useInkThread, type InkThread } from '@/features/ink-assistant/use-ink-thread'
import { useInkDraftScope } from '@/features/ink-assistant/thread/use-ink-draft'
import { messageActions } from '@/features/ink-assistant/thread/chat-actions.js'
import { createInkOutbox } from '@/features/ink-assistant/thread/ink-outbox'
import { useMessageSequence } from '@/features/ink-assistant/thread/use-message-sequence'
import { prepareArrival } from '@/features/ink-assistant/thread/message-motion'
import { transcript } from '@/features/ink-assistant/thread/transcript'
import { chatFlow } from '@/features/ink-assistant/thread/chat-flow.js'
import { activityConversation, activityItems } from '@/features/ink-assistant/thread/activity-item'
import type { InkCommand, InkReply, InkSource, InkTurn, InkView } from '../../shared/contracts/ink-assistant'
import { inkCommand } from '../../shared/contracts/ink-assistant'

const at = '2026-12-27T12:00:00.000Z'
const first = { id: 'first', at, reply: { text: '在呢。' } }
const question = { turnId: first.id, side: 'ink' } as const
const prompts = ['你帮我生成一张宇宙的图片', '算了给我生成月亮的图片吧', '算了改成太阳吧', '算了改成星星吧']
function head(epoch = 1): InkView {
  return { epoch, version: 1, profile: { name: '小墨', look: 'ink' }, turns: [first], silence: null,
    inbox: { epoch, received: 1, seen: 1 } }
}
function deferred<T>() {
  let done!: (result: T) => void, fail!: (error?: Error) => void
  const wait = new Promise<T>((resolve, reject) => { done = resolve; fail = error => reject(error ?? Error('timeout')) })
  return { wait, done, fail }
}

function session() {
  const visits = inkVisits()
  let route: ReturnType<typeof visits.route> | undefined
  let current!: InkThread
  let page = head()
  let replyTo: InkSource | undefined
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } })
  const key = (owner: string, epoch: number) => ['ink', owner, 'thread', epoch]
  client.setQueryData(key('writer', 1), page)
  const requests: Array<ReturnType<typeof deferred<InkReply>> & { command: InkCommand }> = []
  vi.spyOn(inkApi, 'execute').mockImplementation(command => {
    const pending = deferred<InkReply>()
    requests.push({ ...pending, command })
    return pending.wait
  })
  const read = vi.spyOn(inkApi, 'view').mockImplementation(async () => page)
  const refresh = vi.fn(), updated = vi.fn(), latest = vi.fn()
  function Window() {
    const thread = useInkThread()
    useLayoutEffect(() => { current = thread })
    return createElement(InkComposer, { thread, latest, processed: vi.fn(), target: () => replyTo })
  }
  function Host({ owner, epoch, full }: { owner: string; epoch: number; full: boolean }) {
    const draft = useInkDraftScope(owner, epoch)
    const value = { owner, draft, identity: head(epoch), refresh, updated, full, mini: !full,
      novelId: route?.novelId, binding: route?.binding ?? { current: null },
      situation: route && (() => route!.situation(!full)) } as unknown as InkSessionState
    return createElement(QueryClientProvider, { client }, createElement(InkContext.Provider, { value },
      createElement(Window, { key: owner + epoch + full })))
  }
  const ui = render(createElement(Host, { owner: 'writer', epoch: 1, full: false }), { reactStrictMode: true })
  const input = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: '发送消息' })
  const type = (text: string) => fireEvent.change(input(), { target: { value: text } })
  function send(text: string) {
    type(text)
    const button = screen.getByRole<HTMLButtonElement>('button', { name: '发送' })
    expect(button.disabled).toBe(false)
    fireEvent.click(button)
    expect(input().value).toBe('')
  }
  function echo(index: number, text?: string): InkTurn {
    const { id, action } = requests[index].command
    if (action.kind !== 'chat') throw Error()
    return { id, at, message: action.text, drawing: action.drawing ?? (index === 0 && action.text === prompts[0] ? { root: id, rank: 0 } : undefined), replyTo: action.replyTo, pending: text === undefined,
      acknowledgement: '我来画。', reply: { text: text ?? '' } }
  }
  async function publish(...turns: InkTurn[]) {
    page = { ...page, inbox: { ...page.inbox, received: page.inbox.received + 1 }, turns: [first, ...turns] }
    client.setQueryData(key('writer', 1), page)
    await waitFor(() => expect(current.view?.inbox.received).toBe(page.inbox.received))
  }
  async function work(working: InkView['working'], ...turns: InkTurn[]) {
    page = { ...page, version: page.version + 1, working, turns: [first, ...turns] }
    client.setQueryData(key('writer', 1), page)
    await waitFor(() => expect(current.view?.version).toBe(page.version))
  }
  function change(owner = 'writer', epoch = 1) {
    if (owner !== 'writer' || epoch !== 1) {
      page = head(epoch)
      client.setQueryData(key(owner, epoch), page)
    }
    ui.rerender(createElement(Host, { owner, epoch, full: true }))
  }
  function visit(path: string, full: boolean, sessionId?: string, setting?: string) {
    if (full) visits.fromPet()
    route = visits.route(path, full)
    route.visit()
    if (sessionId) route.binding.current = { open: vi.fn(), settings: vi.fn(), sessionId, setting,
      chapter: { id: 'ch-' + sessionId, savedAt: 123, start: 4, end: 9 } }
    ui.rerender(createElement(Host, { owner: 'writer', epoch: 1, full }))
  }
  return { requests, type, send, input, echo, publish, work, change, visit, refresh, client, read,
    target: (source?: InkSource) => { replyTo = source },
    current: () => current, messages: () => current.turns.map(t => t.message).filter(Boolean) }
}

function paper() {
  const thread = document.createElement('div')
  thread.innerHTML = '<header></header><div class="history"><div class="paper"></div></div><footer><textarea></textarea></footer>'
  document.body.append(thread)
  const log = thread.querySelector<HTMLElement>('.history')!, page = thread.querySelector<HTMLElement>('.paper')!
  const actions = messageActions({ thread, log, paper: page, input: thread.querySelector('textarea')!, name: () => '小墨',
    openPhoto: vi.fn(), onReaction: vi.fn(), onViewport: vi.fn() })
  const list = transcript(page, actions, { end: vi.fn(), navigate: vi.fn(), act: vi.fn(), photo: vi.fn() })
  const draw = (ui: InkThread) => list.render(ui.turns, ui.ephemeral, ui.profileChoice, ui.composing, false, ui.considering)
  return { thread, page, draw, list, close() { list.dispose(); actions.dispose(); thread.remove() } }
}

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('matchMedia', () => ({ matches: false }))
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  document.body.replaceChildren()
})

describe('independent assistant messages', () => {
  it.each([true, false])('keeps concurrent work in the existing header while chatting, phone=%s', async phone => {
    const ui = session(), view = paper()
    const sheet = document.createElement('section')
    if (phone) sheet.dataset.inkPhone = 'true'
    view.thread.className = 'thread'
    view.thread.querySelector('header')!.innerHTML = '<span class="work-status"></span>'
    sheet.append(view.thread)
    const flow = chatFlow({ sheet, log: view.page.parentElement!, paper: view.page })
    const label = sheet.querySelector('.work-status')!
    const root: InkTurn = { id: 'work-origin', at, modelReadAt: at, message: '帮我核对前文。', reply: { text: '' },
      activity: { kind: 'checking', state: 'running', title: '核对章节', summary: '正在核对内容', steps: [] } }
    const draw = () => {
      const thread = ui.current()
      view.draw(thread)
      flow.work(thread.work, thread.workTitle)
      return label.textContent
    }
    try {
      for (const [stage, text] of [['planning', '正在梳理思路'], ['checking', '正在核对内容'], ['checking', '正在核对内容']] as const) {
        await ui.work(stage, root)
        expect(draw()).toBe(text)
        expect(label.classList.contains('agent-processing-shimmer')).toBe(true)
        expect(ui.current().pending).toBeUndefined()
        expect(ui.current().considering).toBe(false)
        expect(ui.current().view?.inbox.received).toBe(1)
        expect(view.page.querySelector('.waiting')).toBeNull()
        expect(view.page.querySelectorAll('.bubble.user')).toHaveLength(1)
        expect(view.page.textContent).not.toContain(text)
      }
      ui.send('顺便问一下。')
      expect(draw()).toBe('')
      const admitted = { ...ui.echo(0), acknowledgement: undefined }
      await ui.work('checking', root, admitted)
      expect(draw()).toBe('')
      expect(view.page.querySelector('.ink-receipt')?.textContent).toContain('已送达')
      expect(view.page.querySelector('.waiting')).toBeNull()
      const read = { ...admitted, modelReadAt: at }
      await ui.work('assembling', root, read)
      expect(draw()).toBe('正在思考')
      expect(view.page.querySelector('.ink-receipt')?.textContent).toContain('已读')
      expect(view.page.querySelectorAll('.waiting i')).toHaveLength(3)
      const answered = { ...read, pending: false, reply: { text: '我在。' } }
      await ui.work('assembling', root, answered)
      await act(async () => ui.requests[0].done(answered.reply))
      expect(draw()).toBe('正在整理回复')
      expect(view.page.querySelector('.waiting')).toBeNull()
      const result = { id: 'delivery', at, modelMessageOf: root.id, reply: { text: '两处日期一致。' } }
      await ui.work(undefined, { ...root, answeredBy: result.id, activity: { ...root.activity!, state: 'done' } }, answered, result)
      expect(draw()).toBe('')
      expect(label.classList.contains('agent-processing-shimmer')).toBe(false)
      expect(view.page.querySelector('.waiting')).toBeNull()
      expect(view.page.textContent?.split(result.reply.text)).toHaveLength(2)
      const { turns } = ui.current()
      expect(activityItems(turns, new Map(turns.map(t => [t.id, t])))).toHaveLength(1)
      expect(activityConversation(turns, root.id)?.turns.map(t => t.id)).toEqual([root.id, result.id])
      await ui.work('internal-task-42' as InkView['working'], root)
      expect(draw()).toBe('')
      await ui.work('checking', root)
      expect(draw()).toBe('正在核对内容')
      ui.change('other', 2)
      expect(draw()).toBe('')
    } finally { flow.dispose(); view.close() }
  })

  it('clears background status on the fallback refresh when the completion event was missed, then stops polling', async () => {
    vi.useFakeTimers()
    const ui = session()
    ui.read.mockResolvedValue({ ...head(), version: 3 })
    await act(async () => {
      ui.client.setQueryData<InkView>(['ink', 'writer', 'thread', 1], { ...head(), version: 2, working: 'checking' })
      await vi.advanceTimersByTimeAsync(10)
    })
    expect(ui.current().workTitle).toBe('正在核对内容')
    await act(async () => { await vi.advanceTimersByTimeAsync(6010) })
    expect(ui.current().work).toBe('')
    expect(ui.read).toHaveBeenCalledTimes(1)
    await act(async () => { await vi.advanceTimersByTimeAsync(18000) })
    expect(ui.read).toHaveBeenCalledTimes(1)
  })

  it('refreshes the plan folder for a current outbox receipt without rendering a status or replaying old plans', async () => {
    const ui = session(), view = paper()
    const live = listenInkStudio(ui.client, 'writer')
    const refresh = vi.fn()
    const stop = observeInkPlanWrites(ui.client, 'writer', 'book', refresh)
    const historical = vi.fn()
    const stopOld = observeInkPlanWrites(ui.client, 'writer', 'older', historical)
    const reply = { text: '', planSaved: { novelId: 'book' } }
    const old = { id: 'old-plan', at, reply: { text: '', planSaved: { novelId: 'older' } } }
    try {
      await ui.publish(old)
      ui.send('把大纲保存到计划文件夹')
      await waitFor(() => expect(ui.requests).toHaveLength(1))
      const item = { ...ui.echo(0, ''), acknowledgement: undefined, reply }
      await ui.publish(old, item)
      await waitFor(() => expect(refresh).toHaveBeenCalledOnce())
      await act(async () => ui.requests[0].done(reply))
      await waitFor(() => expect(ui.current().sending).toBe(false))
      await ui.publish(old, item)
      view.draw(ui.current())
      expect(view.page.querySelector('.ink-notice,.waiting')).toBeNull()
      expect(view.page.querySelectorAll('.bubble.ink')).toHaveLength(1)
      expect(view.page.querySelector('.bubble.ink')?.textContent).toBe(first.reply.text)
      expect(refresh).toHaveBeenCalledOnce()
      expect(historical).not.toHaveBeenCalled()
    } finally { stopOld(); stop(); live.stop(); view.close() }
  })

  it.each(['answer', 'unavailable'])('uses one indicator for a committed cover and only renders model speech: %s', async mode => {
    const ui = session(), view = paper()
    act(() => { ui.current().send({ kind: 'choose-book', imageId: crypto.randomUUID(), applyBound: true }) })
    await waitFor(() => expect(ui.requests).toHaveLength(1))
    const request = ui.requests[0]
    const draw = () => view.draw(ui.current())
    draw()
    expect(view.page.querySelector('.waiting')).toBeNull()
    const applied: InkTurn = { id: request.command.id, at, reply: { text: '', status: true,
      component: { kind: 'applied', novelId: 'book', title: '潮汐邮局', url: '' } } }
    await ui.publish(applied)
    draw()
    expect(view.page.querySelectorAll('.waiting i')).toHaveLength(3)
    expect(view.page.querySelector('.ink-notice,.bubble.user,.ink-receipt')).toBeNull()
    const words = '我把《潮汐邮局》的封面换好了。'
    if (mode === 'answer') {
      await ui.publish(applied, { id: 'speech', at, reply: { text: words } })
      draw()
      expect(view.page.querySelector('.waiting')).toBeNull()
    }
    await act(async () => request.done(applied.reply))
    await waitFor(() => expect(ui.current().sending).toBe(false))
    draw()
    expect(view.page.querySelector('.waiting,.ink-notice,.bubble.user,.ink-receipt')).toBeNull()
    expect(view.page.textContent?.split(words)).toHaveLength(mode === 'answer' ? 2 : 1)
    expect(ui.requests).toHaveLength(1)
    view.close()
  })

  it.each(['cover', 'drawing'] as const)('shows admitted %s work after a button press without inventing speech or read evidence', async kind => {
    const ui = session(), view = paper()
    const action: InkTurn = { id: 'approval', at, pending: true,
      activity: { kind, state: 'running', title: '', summary: '', steps: [] },
      reply: { text: '', delivery: 'unanswered', component: { kind: 'recheck' } } }
    const progress: InkTurn = { id: 'update', at, modelMessageOf: action.id, reply: { text: '灯塔放在远处。' } }
    for (const extra of [[], [progress]]) {
      await ui.publish(action, ...extra)
      view.draw(ui.current())
      expect(view.page.querySelectorAll('.waiting i')).toHaveLength(3)
      expect(view.page.querySelector('.bubble.user,.ink-receipt')).toBeNull()
      expect(ui.current().work).toBe(kind)
    }
    await ui.publish({ ...action, pending: false, reply: { text: '', failure: 'unknown' } })
    view.draw(ui.current())
    expect(view.page.querySelector('.waiting,.ink-receipt')).toBeNull()
    expect(ui.current().work).toBe('')
    view.close()
  })

  it('replaces a same-kind action in place and restores the correct label after reconnect or a new chat', async () => {
    const ui = session(), view = paper()
    const sheet = document.createElement('section')
    view.thread.className = 'thread'
    view.thread.querySelector('header')!.innerHTML = '<span class="work-status"></span>'
    sheet.append(view.thread)
    const label = sheet.querySelector('.work-status')!
    const flow = chatFlow({ sheet, log: view.page.parentElement!, paper: view.page })
    const row: InkTurn = { id: 'current', at, message: '对一下第二章和第一章。', pending: true, modelReadAt: at, reply: { text: '' } }
    async function show(workTitle?: string) {
      await ui.publish({ ...row, activity: { kind: 'reading', state: 'running', steps: [], summary: '', title: '', workTitle } })
      const thread = ui.current()
      flow.work(thread.work, thread.workTitle)
      return label.textContent
    }
    try {
      expect(await show('正在查阅章节')).toBe('正在查阅章节')
      expect(await show('正在核对出场顺序')).toBe('正在核对出场顺序')
      flow.reconnect(true)
      expect(label.textContent).toBe('正在重连…')
      expect(await show('正在对照人物称呼')).toBe('正在重连…')
      flow.reconnect(false)
      expect(label.textContent).toBe('正在对照人物称呼')
      expect(await show()).toBe('正在读章节')
      expect(await show('<b>正在读章节</b>')).toBe('正在读章节')
      expect(label.childElementCount).toBe(0)
      flow.work('thinking', '正在核对出场顺序')
      expect(label.textContent).toBe('正在思考')
      flow.work('taskQueued', '正在核对出场顺序')
      expect(label.textContent).toBe('创作任务排队中')
      flow.reset()
      expect(label.textContent).toBe('')
    } finally { flow.dispose(); view.close() }
  })

  it('shows delegated live work without holding the composer or masking newer foreground work', async () => {
    const ui = session(), view = paper()
    const sheet = document.createElement('section')
    view.thread.className = 'thread'
    view.thread.querySelector('header')!.innerHTML = '<span class="work-status"></span>'
    sheet.append(view.thread)
    const label = sheet.querySelector('.work-status')!
    const flow = chatFlow({ sheet, log: view.page.parentElement!, paper: view.page })
    const target = { novelId: 'book', novelTitle: '灯塔', sessionId: 'session', title: '开场' }
    const task = (status: 'running' | 'queued' | 'done' | 'withdrawn' | 'attention' | 'pending'): InkTurn => ({
      id: 'delegate', at, reply: { text: '交办状态', status: true, component: { kind: 'task', target, by: '小墨', status } },
    })
    const draw = () => {
      const thread = ui.current()
      view.draw(thread)
      flow.work(thread.work)
      return label.textContent
    }
    await ui.publish(task('queued'))
    expect(draw()).toBe('创作任务排队中')
    await ui.publish(task('running'))
    expect(draw()).toBe('创作任务执行中')
    expect(view.page.textContent).not.toContain('交办状态')
    expect(view.page.querySelector('.ink-notice,.jump')).toBeNull()
    expect(ui.current().pending).toBeUndefined()
    expect(view.page.querySelector('.waiting,.ink-receipt')).toBeNull()
    ui.send('新消息')
    expect(draw()).toBe('')
    const chat = { ...ui.echo(0), modelReadAt: at }
    await ui.publish(task('running'), chat)
    expect(draw()).toBe('正在思考')
    expect(view.page.querySelectorAll('.waiting i')).toHaveLength(3)
    await ui.publish(task('running'), ui.echo(0, '收到。'))
    await act(async () => ui.requests[0].done({ text: '收到。' }))
    expect(draw()).toBe('创作任务执行中')
    for (const status of ['done', 'withdrawn', 'attention', 'pending'] as const) {
      await ui.publish(task(status))
      expect(draw()).toBe('')
      expect(view.page.querySelector('.waiting')).toBeNull()
    }
    await ui.publish(task('running'))
    expect(draw()).toBe('创作任务执行中')
    ui.change('other')
    expect(draw()).toBe('')
    flow.dispose()
    view.close()
  })

  it('never promotes a background watch, reminder or a silent non-user thinking row to foreground work', async () => {
    const ui = session(), view = paper()
    for (const kind of ['watch', 'reminder', 'thinking'] as const) {
      await ui.publish({ id: kind, at, pending: true, reply: { text: '' },
        activity: { kind, state: 'running', title: '', summary: '', steps: [] } })
      view.draw(ui.current())
      expect(ui.current().work).toBe('')
      expect(view.page.querySelector('.waiting,.ink-receipt')).toBeNull()
    }
    view.close()
  })

  it('snapshots the real popup, sheds workspace bindings on expansion, and uses the new page on return', () => {
    vi.stubGlobal('innerWidth', 390)
    const ui = session()
    const payload = (i: number) => JSON.parse(JSON.stringify(ui.requests[i].command.action))
    ui.visit('/studio/novel/old', false, 'task1')
    ui.send('当前选中的句子')
    expect(payload(0)).toMatchObject({ novelId: 'old', sessionId: 'task1',
      situation: { mode: 'window', page: 'editor', chapter: { id: 'ch-task1', savedAt: 123, start: 4, end: 9 } } })
    ui.type('放大后的草稿')
    ui.visit('/studio/novel/old', true, 'task1', 'appearance')
    expect(ui.input().value).toBe('放大后的草稿')
    fireEvent.click(screen.getByRole('button', { name: '发送' }))
    expect(payload(1).surface).toBe('narrow')
    expect(payload(1).situation).toEqual({ mode: 'full', page: 'assistant', entry: 'pet' })
    expect(payload(1)).not.toHaveProperty('novelId')
    expect(payload(1)).not.toHaveProperty('sessionId')
    ui.target(question)
    ui.send('读一下这条引用')
    expect(payload(2)).toMatchObject({ replyTo: question, situation: { mode: 'full', page: 'assistant' } })
    ui.target()
    ui.visit('/studio/novel/new', false, 'task2')
    ui.send('当前文稿')
    expect(payload(3)).toMatchObject({ novelId: 'new', sessionId: 'task2',
      situation: { mode: 'window', page: 'editor', chapter: { id: 'ch-task2' } } })
    ui.visit('/community', false)
    ui.send('现在在哪')
    expect(payload(4).situation).toMatchObject({ mode: 'window', page: 'community' })
    expect(payload(4).situation).not.toHaveProperty('recent')
    expect(payload(4)).not.toHaveProperty('novelId')
    expect(payload(4)).not.toHaveProperty('sessionId')
  })

  it('retains an explicitly selected chapter and document without the background work', () => {
    const ui = session()
    ui.visit('/studio/novel/old', true, 'task1')
    const document = { name: '提示.md', text: '保留原设定' }
    const contextRefs = [{ kind: 'chapter' as const, id: 'selected', novelId: 'new', offset: 0, version: 'v2' }]
    act(() => { expect(ui.current().send({ kind: 'chat', text: '照此核对', document, contextRefs })).toBe(true) })
    const packet = inkCommand.parse(JSON.parse(JSON.stringify(ui.requests[0].command)))
    expect(packet.action).toMatchObject({ document, contextRefs, situation: { mode: 'full', page: 'assistant' } })
    expect(packet.action).not.toHaveProperty('novelId')
    expect(packet.action).not.toHaveProperty('sessionId')
  })

  it('keeps the original popup request on retry and scopes a full-page quick reply to its explicit source', async () => {
    const ui = session()
    vi.spyOn(inkApi, 'status').mockResolvedValue({ text: '', absent: true })
    ui.visit('/studio/novel/old', false, 'task1')
    ui.send('刚才画线的部分')
    const before = structuredClone(ui.requests[0].command)
    await act(async () => ui.requests[0].fail())
    ui.visit('/studio/novel/new', true, 'task2')
    await act(async () => { ui.current().retry!() })
    expect(ui.requests[1].command).toEqual(before)
    act(() => { expect(ui.current().send({ kind: 'chat', text: '继续', replyTo: question })).toBe(true) })
    expect(ui.requests[2].command.action).toMatchObject({ replyTo: question, situation: { mode: 'full', page: 'assistant' } })
  })

  it('renders every delivery in the same real snapshot immediately without inventing waiting dots or timers', () => {
    vi.useFakeTimers()
    const panel = paper()
    const page = head()
    const items = ['介绍和能力', '对了，之前我说错了。', '还有一件事。']
    const replies = items.map((text, i) => ({ id: 'part' + i, at, reply: { text } }))
    page.turns.push(...replies)
    page.unread = replies.map(({ id }, i) => ({ sequence: i + 2, key: id + ':ink' }))
    page.inbox.received = 4
    const outbox = createInkOutbox('writer', 1)
    const hook = renderHook((snapshot: InkView) =>
      useMessageSequence(outbox, useSyncExternalStore(outbox.subscribe, outbox.read), snapshot.turns, snapshot),
      { initialProps: page, reactStrictMode: true })
    function check() {
      const ui = hook.result.current
      panel.list.render(ui.turns, undefined, undefined, ui.composing, false, ui.typing)
      expect(Array.from(panel.page.querySelectorAll('.bubble.ink:not(.waiting)'), node => node.textContent))
        .toEqual([first.reply.text, ...items])
      expect(panel.page.querySelector('.waiting')).toBeNull()
      expect(ui.displayed?.received).toBe(4)
    }
    check()
    expect(vi.getTimerCount()).toBe(0)
    const original = panel.page.querySelector('.bubble.ink[data-turn="part0"]')
    hook.rerender({ ...page, version: 2, unread: page.unread.slice(1), inbox: { ...page.inbox, seen: 2 } })
    check()
    expect(panel.page.querySelector('.bubble.ink[data-turn="part0"]')).toBe(original)
    panel.close()
  })

  it('displays real early and final child deliveries around a later user message immediately and exactly once', () => {
    vi.useFakeTimers()
    const panel = paper()
    const outbox = createInkOutbox('writer', 1)
    const original: InkTurn = { id: 'original', at, message: '帮我先做这件事', pending: true,
      modelReadAt: at, reply: { text: '' } }
    const early: InkTurn = { id: 'early-child', at, resultOf: original.id, reply: { text: '这是先发的独立消息。' } }
    const user: InkTurn = { id: 'next-user', at, message: '我再补充一点', pending: true, reply: { text: '' } }
    const final: InkTurn = { id: 'final-child', at, resultOf: original.id, reply: { text: '原任务已经完成。' } }
    const base = { ...head(), turns: [first, original] }
    const hook = renderHook((page: InkView) =>
      useMessageSequence(outbox, useSyncExternalStore(outbox.subscribe, outbox.read), page.turns, page), { initialProps: base })
    const draw = () => {
      const ui = hook.result.current
      panel.list.render(ui.turns, undefined, undefined, ui.composing, false, ui.typing)
      return Array.from(panel.page.querySelectorAll('.bubble:not(.waiting)'), el => el.textContent)
    }
    expect(draw()).toEqual([first.reply.text, original.message])
    const two = { ...base, turns: [...base.turns, early], inbox: { ...base.inbox, received: 2 },
      unread: [{ key: early.id + ':ink', sequence: 2 }] }
    hook.rerender(two)
    expect(draw()).toEqual([first.reply.text, original.message, early.reply.text])
    const earlyBubble = panel.page.querySelector('[data-turn="early-child"]')
    hook.rerender({ ...two, turns: [...two.turns, user] })
    expect(draw()).toEqual([first.reply.text, original.message, early.reply.text, user.message])
    const finished = { ...two, turns: [first, { ...original, pending: false }, early, user, final ],
      inbox: { ...two.inbox, received: 3 }, unread: [...two.unread, { key: final.id + ':ink', sequence: 3 }] }
    hook.rerender(finished)
    expect(draw()).toEqual([first.reply.text, original.message, early.reply.text, user.message, final.reply.text])
    hook.rerender({ ...finished, version: 2 })
    expect(draw()).toEqual([first.reply.text, original.message, early.reply.text, user.message, final.reply.text])
    expect(panel.page.querySelector('[data-turn="early-child"]')).toBe(earlyBubble)
    expect(vi.getTimerCount()).toBe(0)
    panel.close()
  })

  it('renders committed history immediately even across hidden tabs, remounts and account changes without replaying a timer', () => {
    vi.useFakeTimers()
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
    const page = head()
    page.turns.push({ id: 'next', at, reply: { text: '补充' } })
    page.inbox = { epoch: 1, received: 2, seen: 0 }
    page.unread = [{ sequence: 1, key: 'first:ink' }, { sequence: 2, key: 'next:ink' }]
    const box = createInkOutbox('writer', 1)
    const mount = () => renderHook((outbox: typeof box) =>
      useMessageSequence(outbox, useSyncExternalStore(outbox.subscribe, outbox.read), page.turns, page), { initialProps: box })
    const popup = mount()
    expect(popup.result.current.turns).toHaveLength(2)
    expect(popup.result.current.displayed).toEqual(page.inbox)
    popup.unmount()
    const hook = mount()
    expect(hook.result.current.turns).toHaveLength(2)
    hidden.mockReturnValue(false)
    act(() => { document.dispatchEvent(new Event('visibilitychange')) })
    expect(hook.result.current.turns).toHaveLength(2)
    hook.rerender(createInkOutbox('other', 1))
    expect(hook.result.current.turns).toHaveLength(2)
    page.inbox.seen = 2
    page.unread = []
    hook.rerender(box)
    expect(hook.result.current.turns).toHaveLength(2)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('posts four drawing requests immediately, keeps their positions across partial echoes and shows the late result once', async () => {
    const ui = session(), view = paper()
    ui.send(prompts[0])
    await ui.publish(ui.echo(0))
    prompts.slice(1).forEach(ui.send)
    expect(ui.messages()).toEqual(prompts)
    expect(ui.requests).toHaveLength(4)
    expect(new Set(ui.requests.map(row => row.command.id)).size).toBe(4)
    const changes = ui.requests.slice(1).map(({ command }) => command.action.kind === 'chat' ? command.action.drawing : undefined)
    expect(changes.map(c => c?.root)).toEqual(Array(3).fill(ui.requests[0].command.id))
    expect(changes[2]!.rank).toBeGreaterThan(changes[1]!.rank)
    expect(changes[1]!.rank).toBeGreaterThan(changes[0]!.rank)
    view.draw(ui.current())
    const dots = view.page.querySelector('.waiting')
    expect(dots?.querySelectorAll('i')).toHaveLength(3)
    expect(view.page.querySelectorAll('.waiting')).toHaveLength(1)
    const originals = Array.from(view.page.querySelectorAll('.bubble.user'))
    ui.type('还没写完的要求')
    await ui.publish(ui.echo(0), ui.echo(2))
    await act(async () => ui.requests[2].done({ text: '稍等。' }))
    expect(ui.messages()).toEqual(prompts)
    expect(ui.current().sending).toBe(true)
    view.draw(ui.current())
    expect(view.page.lastElementChild).toBe(dots)
    originals.forEach((node, index) => expect(node).toBe(view.list.find(ui.requests[index].command.id)))
    await ui.publish(ui.echo(0), ui.echo(1), ui.echo(2), ui.echo(3, '好的。'))
    await act(async () => ui.requests[3].done({ text: '好的。' }))
    const late = { id: 'late', at, reply: { text: '这是星空。' } }
    await ui.publish(ui.echo(0, ''), ui.echo(1, '换成月亮。'), ui.echo(2, '知道了。'), ui.echo(3, '好的。'), late)
    await act(async () => { ui.requests[1].done({ text: '换成月亮。' }); ui.requests[0].done(late.reply) })
    await waitFor(() => expect(ui.current().sending).toBe(false))
    view.draw(ui.current())
    expect(ui.messages()).toEqual(prompts)
    expect(view.page.querySelector('.waiting')).toBeNull()
    expect(view.page.textContent?.split(late.reply.text)).toHaveLength(2)
    expect(ui.input().value).toBe('还没写完的要求')
    expect(view.page.querySelectorAll('.bubble.user')).toHaveLength(4)
    originals.forEach((node, index) => expect(node).toBe(view.list.find(ui.requests[index].command.id)))
    ui.read.mockResolvedValueOnce(head())
    await act(async () => { await ui.client.refetchQueries({ queryKey: ['ink', 'writer', 'thread', 1] }) })
    expect(ui.messages()).toEqual(prompts)
    expect(ui.current().turns.at(-1)?.id).toBe('late')
    view.close()
  })

  it('keeps two uncertain outcomes across a window change and confirms only their original ids, once each', async () => {
    const ui = session()
    const status = vi.spyOn(inkApi, 'status').mockResolvedValue({ text: '', absent: true })
    ui.target(question)
    ui.send('接着说说')
    ui.target()
    ui.send('再来一个')
    await act(async () => { ui.requests[1].fail(); ui.requests[0].fail() })
    expect(ui.current().uncertainCount).toBe(2)
    expect(ui.current().turns[1].replyTo).toEqual(question)
    expect(ui.current().turns[2].replyTo).toBeUndefined()
    ui.send('继续')
    ui.type('没有发出的内容')
    ui.change()
    expect(ui.messages()).toEqual(['接着说说', '再来一个', '继续'])
    expect(ui.input().value).toBe('没有发出的内容')
    const retry = ui.current().retry!
    await act(async () => { retry(); retry() })
    expect(ui.requests).toHaveLength(4)
    expect(ui.requests[3].command).toBe(ui.requests[0].command)
    await ui.publish(ui.echo(0, '收到'), ui.echo(2))
    await act(async () => ui.requests[3].fail())
    await act(async () => { retry(); ui.current().retry!() })
    expect(status.mock.calls).toEqual(ui.requests.slice(0, 2).map(r => [r.command.id, 1]))
    expect(ui.requests).toHaveLength(5)
    expect(ui.requests[4].command).toBe(ui.requests[1].command)
    await act(async () => { ui.requests[4].done({ text: '第二条' }); ui.requests[2].done({ text: '继续' }) })
    expect(ui.current().retry).toBeUndefined()
    expect(ui.input().value).toBe('没有发出的内容')
  })

  it.each([['other', 1], ['writer', 2]] as const)('drops late results and stale retry controls after moving to %s/%s', async (owner, epoch) => {
    const ui = session()
    ui.send('我的第一条')
    ui.send('我的第二条')
    await act(async () => ui.requests[0].fail())
    const retry = ui.current().retry!
    ui.change(owner, epoch)
    ui.refresh.mockClear()
    await act(async () => { retry(); ui.requests[1].done({ text: '旧消息' }) })
    expect(ui.current().retry).toBeUndefined()
    expect(ui.messages()).toEqual([])
    expect(ui.requests).toHaveLength(2)
    expect(ui.refresh).not.toHaveBeenCalled()
    expect(ui.current().sending).toBe(false)
  })

  it('guards image revisions and explicit controls while still accepting plain chat', async () => {
    const ui = session()
    const edit = { kind: 'chat', text: '调整图片', image: { data: 'data:image/webp;base64,AAAA', revise: true } } as const
    act(() => {
      expect(ui.current().send(edit)).toBe(true)
      expect(ui.current().send(edit)).toBe(false)
      expect(ui.current().send({ kind: 'withdraw', deliveryId: 'job' })).toBe(false)
    })
    ui.send('先聊聊天')
    await act(async () => { ui.requests[0].fail(); ui.requests[1].done({ text: '好。' }) })
    act(() => expect(ui.current().send(edit)).toBe(false))
    expect(ui.requests).toHaveLength(2)
  })

  it('keeps the keyboard target when tapping send but respects an already dismissed keyboard', () => {
    const ui = session()
    ui.type('我先说第一句')
    const button = screen.getByRole<HTMLButtonElement>('button', { name: '发送' })
    ui.input().focus()
    expect(fireEvent.mouseDown(button, { button: 0 })).toBe(false)
    fireEvent.click(button)
    expect(document.activeElement).toBe(ui.input())
    ui.type('这是第二句')
    ui.input().blur()
    expect(fireEvent.mouseDown(button, { button: 0 })).toBe(true)
    fireEvent.click(button)
    expect(document.activeElement).not.toBe(ui.input())
    expect(ui.messages()).toEqual(['我先说第一句', '这是第二句'])
  })

  it('checks the whole burst for early acknowledgements once when no event or final receipt arrived', async () => {
    vi.useFakeTimers()
    const ui = session()
    prompts.forEach(ui.send)
    ui.read.mockResolvedValue({ ...head(), turns: [first, ...prompts.map((_, index) => ui.echo(index))] })
    await act(async () => { await vi.advanceTimersByTimeAsync(499) })
    expect(ui.read).not.toHaveBeenCalled()
    await act(async () => { await vi.advanceTimersByTimeAsync(1200) })
    expect(ui.read).toHaveBeenCalledOnce()
    expect(ui.current().turns.filter(turn => turn.acknowledgement)).toHaveLength(4)
    expect(ui.current().ephemeral.size).toBe(0)
    expect(ui.current().sending).toBe(true)
  })

  it('shows a single tail bubble only during a requested reaction review and removes it after a silent decision', async () => {
    vi.useFakeTimers()
    const ui = session(), view = paper(), decision = deferred<{ ok: boolean }>()
    vi.spyOn(inkApi, 'react').mockImplementation(async ({ emoji, revision }) =>
      ({ ok: true, tag: { revision: revision + 1, emoji }, review: emoji === '👍' }))
    const review = vi.spyOn(inkApi, 'review').mockReturnValue(decision.wait)
    await act(async () => { await ui.current().react(question, '😀'); await vi.advanceTimersByTimeAsync(1000) })
    view.draw(ui.current())
    expect(view.page.querySelector('.waiting')).toBeNull()
    expect(review).not.toHaveBeenCalled()
    await act(async () => { await ui.current().react(question, '👍'); await vi.advanceTimersByTimeAsync(379) })
    view.draw(ui.current())
    expect(view.page.querySelector('.waiting')).toBeNull()
    await act(async () => { await vi.advanceTimersByTimeAsync(1) })
    view.draw(ui.current())
    expect(view.page.lastElementChild?.classList.contains('waiting')).toBe(true)
    expect(view.page.querySelectorAll('.waiting i')).toHaveLength(3)
    expect(ui.current().turns).toHaveLength(1)
    await act(async () => decision.done({ ok: false }))
    view.draw(ui.current())
    expect(view.page.querySelector('.waiting')).toBeNull()
    expect(ui.current().turns).toHaveLength(1)
    view.close()
  })

  it('keeps one indicator at the visible end when an independent drawing task is outside mounted history', () => {
    const view = paper()
    const entries: InkTurn[] = Array.from({ length: 250 }, (_, i) => ({ id: String(i), at,
      message: '发出 ' + i, pending: i === 140, drawing: i === 140 ? { root: '140', rank: 0 } : undefined, reply: { text: i === 140 ? '' : '回复 ' + i } }))
    view.list.render(entries)
    expect(view.page.querySelector('[data-turn="140"]')).toBeNull()
    const dots = view.page.lastElementChild
    expect(dots?.classList.contains('waiting')).toBe(true)
    const extra = { id: 'active', at, message: '新消息', pending: true, reply: { text: '' } }
    view.list.render([...entries, extra], extra.id, undefined, extra.id, true, true)
    expect(view.page.querySelectorAll('.waiting')).toHaveLength(1)
    expect(view.page.lastElementChild).toBe(dots)
    view.close()
  })

  it('eases the existing bubble back to its resting position when a review ends without an answer', () => {
    const view = paper()
    view.list.render([first], undefined, undefined, undefined, false, true)
    const row = view.list.find(first.id, 'ink')!
    const animate = vi.fn()
    row.animate = animate
    const finish = prepareArrival(view.page, view.page.parentElement!)
    view.list.render([first])
    Object.defineProperty(row, 'offsetTop', { value: 54 })
    finish()
    expect(animate.mock.calls[0][0]).toEqual([{ transform: 'translateY(-54px)' }, { transform: 'translateY(0)' }])
    prepareArrival(view.page, view.page.parentElement!)()
    expect(animate).toHaveBeenCalledOnce()
    view.close()
  })
})

describe('silent recovery of ordinary chat transport', () => {
  const originalShell = useShellStore.getState()
  afterEach(() => useShellStore.setState(originalShell, true))

  it.each(['absent', 'received', 'unknown', 'deviceReady'] as const)('checks authenticated chats with an unclaimed device probe (%s)', async outcome => {
    useShellStore.setState({ authStatus: 'authenticated', sessionUser: { id: 'writer' } as NonNullable<typeof originalShell.sessionUser> })
    const setOnline = connectivity()
    const ui = session()
    const status = vi.spyOn(inkApi, 'status').mockResolvedValue(outcome === 'absent' ? { text: '', absent: true }
      : outcome === 'received' ? { text: '已经收到' } : outcome === 'deviceReady' ? { text: '', deviceReady: true }
        : { text: '', delivery: 'unanswered', failure: 'unknown' })
    const device = vi.spyOn(inkApi, 'device')
    ui.send('聊聊最近的创作计划')
    const first = ui.requests[0].command
    expect(first.action).toMatchObject({ deviceCheck: true })
    await act(async () => { setOnline(false); ui.requests[0].fail(new TypeError('Failed to fetch')) })
    await act(async () => setOnline(true))
    expect(status).toHaveBeenCalledExactlyOnceWith(first.id, first.epoch)
    if (outcome === 'absent') {
      expect(ui.requests[1].command).toEqual(first)
      await act(async () => ui.requests[1].done({ text: '收到' }))
    } else expect(ui.requests).toHaveLength(1)
    expect(device).not.toHaveBeenCalled()
  })

  function connectivity(initial = true) {
    let online = initial
    vi.spyOn(navigator, 'onLine', 'get').mockImplementation(() => online)
    return (value: boolean) => {
      online = value
      window.dispatchEvent(new Event(value ? 'online' : 'offline'))
    }
  }

  it('checks the same command after reconnect and consumes an existing reply without sending again', async () => {
    const setOnline = connectivity()
    const ui = session()
    const status = vi.spyOn(inkApi, 'status').mockResolvedValue({ text: '已经收到' })
    ui.send('聊一聊')
    await act(async () => { setOnline(false); ui.requests[0].fail(new TypeError('Failed to fetch')) })
    expect(status).not.toHaveBeenCalled()
    expect(ui.current().sending).toBe(true)
    await act(async () => setOnline(true))
    await waitFor(() => expect(ui.current().sending).toBe(false))
    expect(status).toHaveBeenCalledExactlyOnceWith(ui.requests[0].command.id, 1)
    expect(ui.requests).toHaveLength(1)
  })

  it('resends a proven absent ordinary chat exactly once, under its original UUID', async () => {
    const setOnline = connectivity()
    const ui = session()
    const status = vi.spyOn(inkApi, 'status').mockResolvedValue({ text: '', absent: true })
    ui.send('聊一聊')
    await act(async () => { setOnline(false); ui.requests[0].fail(new TypeError('Failed to fetch')) })
    await act(async () => setOnline(true))
    await waitFor(() => expect(ui.requests).toHaveLength(2))
    expect(ui.requests[1].command).toEqual(ui.requests[0].command)
    expect(status).toHaveBeenCalledOnce()
    await act(async () => { ui.requests[1].fail(new TypeError('Failed to fetch again')) })
    await waitFor(() => expect(ui.current().sending).toBe(false))
    expect(ui.requests).toHaveLength(2)
    expect(ui.current().uncertainCount).toBe(1)
  })

  it('never replays an uncertain provider receipt or a real business failure', async () => {
    const setOnline = connectivity()
    const ui = session()
    const status = vi.spyOn(inkApi, 'status').mockResolvedValue({ text: '', delivery: 'unanswered', failure: 'unknown' })
    ui.send('聊一聊')
    await act(async () => { setOnline(false); ui.requests[0].fail(new TypeError('Failed to fetch')) })
    await act(async () => setOnline(true))
    await waitFor(() => expect(ui.current().sending).toBe(false))
    expect(ui.requests).toHaveLength(1)
    expect(status).toHaveBeenCalledOnce()
    ui.send('再聊一聊')
    const denied = Object.assign(new Error('真实额度不足'), { status: 402, code: 'INK_UNAVAILABLE' })
    await act(async () => { ui.requests[1].fail(denied) })
    await waitFor(() => expect(ui.current().sending).toBe(false))
    expect(status).toHaveBeenCalledOnce()
    expect(ui.requests).toHaveLength(2)
  })

  it('stops a queued recovery after changing accounts', async () => {
    const setOnline = connectivity()
    const ui = session()
    const status = vi.spyOn(inkApi, 'status').mockResolvedValue({ text: '', absent: true })
    ui.send('旧消息')
    await act(async () => { setOnline(false); ui.requests[0].fail(new TypeError('Failed to fetch')) })
    ui.change('other', 2)
    await act(async () => setOnline(true))
    expect(status).not.toHaveBeenCalled()
    expect(ui.requests).toHaveLength(1)
    expect(ui.current().turns.some(t => t.message === '旧消息')).toBe(false)
  })

  it('checks but does not replay an absent older message after the user sends a new one', async () => {
    const setOnline = connectivity()
    const ui = session()
    const check = deferred<InkReply>()
    const status = vi.spyOn(inkApi, 'status').mockReturnValue(check.wait)
    ui.send('旧消息')
    await act(async () => { setOnline(false); ui.requests[0].fail(new TypeError('Failed to fetch')) })
    await act(async () => setOnline(true))
    await waitFor(() => expect(status).toHaveBeenCalledOnce())
    ui.send('新消息')
    await act(async () => { check.done({ text: '', absent: true }); ui.requests[1].done({ text: '收到新消息' }) })
    await waitFor(() => expect(ui.current().sending).toBe(false))
    expect(ui.requests).toHaveLength(2)
    expect(ui.messages()).toEqual(['旧消息', '新消息'])
    expect(ui.current().uncertainCount).toBe(1)
  })
})

it('keeps recovered chat unread before the real receipt and shows only one bubble and reply', async () => {
  const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
  const ui = session(), view = paper()
  vi.spyOn(inkApi, 'status').mockResolvedValue({ text: '', absent: true })
  ui.send('新的对话')
  online.mockReturnValue(false)
  await act(async () => { window.dispatchEvent(new Event('offline')); ui.requests[0].fail(new TypeError('Failed to fetch')) })
  view.draw(ui.current())
  expect(view.page.querySelector('.waiting')).toBeNull()
  online.mockReturnValue(true)
  await act(async () => window.dispatchEvent(new Event('online')))
  await waitFor(() => expect(ui.requests).toHaveLength(2))
  const sending: InkTurn = { ...ui.echo(0), acknowledgement: undefined,
    activity: { kind: 'thinking', state: 'running', title: '正在思考', summary: '正在思考', steps: [] } }
  await ui.publish(sending)
  view.draw(ui.current())
  expect(view.page.querySelector('.ink-receipt')?.textContent).toContain('已送达')
  expect(view.page.querySelector('.waiting')).toBeNull()
  const read = { ...sending, modelReadAt: at }
  await ui.publish(read)
  view.draw(ui.current())
  expect(view.page.querySelector('.ink-receipt')?.textContent).toContain('已读')
  expect(view.page.querySelector('.waiting')).toBeTruthy()
  await ui.publish({ ...read, pending: false, reply: { text: '收到。' } })
  await act(async () => ui.requests[1].done({ text: '收到。' }))
  await waitFor(() => expect(ui.current().sending).toBe(false))
  view.draw(ui.current())
  expect(view.page.querySelector('.waiting')).toBeNull()
  expect(view.page.querySelectorAll('.bubble.user')).toHaveLength(1)
  expect(view.page.textContent?.split('收到。')).toHaveLength(2)
  view.close()
})

it('returns a long-offline chat to the recoverable original row instead of holding sending indefinitely', async () => {
  vi.useFakeTimers()
  const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
  const ui = session()
  const status = vi.spyOn(inkApi, 'status')
  ui.send('断网消息')
  online.mockReturnValue(false)
  await act(async () => { window.dispatchEvent(new Event('offline')); ui.requests[0].fail(new TypeError('Failed to fetch')) })
  expect(ui.current().sending).toBe(true)
  await act(async () => { await vi.advanceTimersByTimeAsync(12_100) })
  expect(ui.current().sending).toBe(false)
  expect(ui.current().uncertainCount).toBe(1)
  expect(ui.messages()).toEqual(['断网消息'])
  expect(status).not.toHaveBeenCalled()
  expect(ui.requests).toHaveLength(1)
})
