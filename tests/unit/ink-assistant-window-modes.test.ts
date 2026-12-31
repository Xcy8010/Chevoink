// @vitest-environment jsdom
import { directReview } from './ink-assistant-direct.fixture.js'
import { QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, render, renderHook, waitFor } from '@testing-library/react'
import { createElement, StrictMode, type PropsWithChildren } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as api from '@/app/api-client'
import { getSessionQueryScope } from '@/app/session-query-cache'
import { inkApi } from '@/features/ink-assistant/ink-client'
import * as context from '@/features/ink-assistant/ink-context'
import { prepareInkSettings } from '@/features/ink-assistant/ink-device-settings'
import { InkWindowControls, type InkWorkspaceModes } from '@/features/ink-assistant/ink-window-settings'
import { useInkThread } from '@/features/ink-assistant/use-ink-thread'
import { windowConfigurationQueryKey } from '@/features/studio/agent/useAgentWindowConfiguration'
import { useShellStore } from '@/store/useShellStore'
import type { User } from '../../shared/contracts'
import { inkCommand, type InkAction, type InkView } from '../../shared/contracts/ink-assistant'
import { approval, askSubject, nominate, respondSubject } from './ink-assistant-device.fixture'
import { devicePlan, type DevicePlan } from '../../shared/ink-device-plan'
import { inkDeviceState, type InkWindowResult } from '../../shared/ink-device-settings'
import { fixture } from './ink-assistant.fixture.js'

const shell = useShellStore.getState()
const owner = 'writer'
const view: InkView = { profile: { name: '阿蓝', look: 'fish' }, epoch: 2, version: 1, turns: [],
  inbox: { epoch: 2, received: 0, seen: 0 }, silence: null }
const before = { novelId: 'book', sessionId: 'a', revision: 4, title: '私有标题',
  configuration: { model: null, creativeFreedom: 'stable' } }
const saved = { ...before, revision: 5, configuration: { ...before.configuration, creativeFreedom: 'balanced' } }
const chat = (text: string, sessionId: string | undefined = 'a') => ({ kind: 'chat' as const, novelId: 'book', sessionId, text })
const wrapper = ({ children }: PropsWithChildren) =>
  createElement(QueryClientProvider, { client: getSessionQueryScope().client }, children)
let ink: context.InkSessionState

beforeEach(() => {
  useShellStore.setState({ authStatus: 'authenticated', sessionUser: { id: owner } as User })
  ink = { owner, identity: view, binding: { current: null }, refresh: vi.fn(), updated: vi.fn() } as unknown as context.InkSessionState
  vi.spyOn(api, 'requestJson').mockRejectedValue(Error('unexpected request'))
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  useShellStore.setState(shell, true)
  localStorage.clear()
})

function observeDeliveries() {
  const owners: (string | undefined)[] = []
  const send = vi.spyOn(inkApi, 'receipt').mockImplementation(async () => {
    owners.push(useShellStore.getState().sessionUser?.id)
    return { ok: true }
  })
  return (identity: InkView, ...pages: InkView[]) => {
    const tickets = new Set<string>()
    const expected = [identity, ...pages].flatMap(({ epoch, version, deliveries }) => {
      if (epoch !== identity.epoch || version !== identity.version) return []
      const items = deliveries?.filter(item => !tickets.has(item.ticket)) ?? []
      for (const item of items) tickets.add(item.ticket)
      return items.length ? [[{ epoch, version, items }]] : []
    })
    expect(expected.length).toBeGreaterThan(0)
    expect(owners).toEqual(expected.map(() => owner))
    expect(send.mock.calls).toEqual(expected)
  }
}

function open(patch: Partial<InkWorkspaceModes> = {}) {
  const change = vi.fn()
  const source: InkWorkspaceModes = { owner, novelId: 'book', sessionId: 'a', draftScope: 'writer:book:a',
    perspective: 'work', dual: true, ready: true, change, ...patch }
  const draw = () => createElement(StrictMode, null, createElement(InkWindowControls, { binding: ink.binding, source: { ...source } }))
  const root = render(draw(), { wrapper })
  return { change, update: (values: Partial<InkWorkspaceModes>) => { Object.assign(source, values); root.rerender(draw()) } }
}

const both: DevicePlan = { modes: [{ field: 'perspective' }, { field: 'creativeFreedom' }] }
const editor: DevicePlan = { modes: [{ field: 'perspective', value: 'ide' }] }
const viewWork: DevicePlan = { modes: [{ field: 'perspective' }] }
const work: DevicePlan = { modes: [{ field: 'perspective', value: 'work' }] }
const revert: DevicePlan = { undo: {} }
const strict: DevicePlan = { modes: [{ field: 'creativeFreedom', value: 'balanced' }] }
const balanced: DevicePlan = { modes: [{ field: 'creativeFreedom', value: 'stable' }] }
const bold: DevicePlan = { modes: [{ field: 'creativeFreedom', value: 'bold' }] }

function send(plan: DevicePlan, input: InkAction, id: string = crypto.randomUUID()) {
  const command = prepareInkSettings(ink, input, '阿蓝', id)
  const outcome: { input?: InkAction; result?: InkWindowResult; done: boolean } = { done: false }
  act(() => {
    void (command.prepare?.(approval(id, ink.identity!.epoch, plan)) ?? Promise.resolve(command.input)).then(value => {
      outcome.input = value
      outcome.result = value?.kind === 'chat' ? value.device?.window : undefined
      outcome.done = true
    })
  })
  return outcome
}

describe('Studio work and writing modes', () => {
  it('never exposes the previous task undo or applies a task setting behind the full conversation', async () => {
    const host = open()
    host.change.mockImplementation(perspective => host.update({ perspective }))
    const write = send(editor, chat('切换到 Editor'))
    await waitFor(() => expect(write.input).toMatchObject({ device: { modified: true } }))
    const action: InkAction = { kind: 'chat', text: '查看当前模式', situation: { mode: 'full', page: 'assistant', entry: 'pet' } }
    const prepared = prepareInkSettings(ink, action, '阿蓝', crypto.randomUUID())
    expect(prepared.input).not.toHaveProperty('device.undoOf')
    const checked = send(viewWork, action)
    await waitFor(() => expect(checked.result).toEqual({ issue: 'missing' }))
    expect(host.change).toHaveBeenCalledTimes(1)
    expect(api.requestJson).not.toHaveBeenCalled()
  })

  it('reads the two active modes and local controls together without applying changes', async () => {
    const host = open()
    vi.mocked(api.requestJson).mockResolvedValue(before)
    const text = '当前工作模式、创作模式、正文字号和行距分别是多少？'
    const reply = send(both, chat(text), crypto.randomUUID())
    await waitFor(() => expect(reply.done).toBe(true))
    if (reply.input?.kind !== 'chat' || !reply.input.device) throw Error('missing settings')
    expect(reply.input.device).toMatchObject({ window: { perspective: 'work', creativeFreedom: 'stable' }, fontSize: 16, lineHeight: 1.8 })
    expect(reply.input.device.modified).toBeUndefined()
    expect(host.change).not.toHaveBeenCalled()
    expect(vi.mocked(api.requestJson).mock.calls.some(([, options]) => options?.method === 'PATCH')).toBe(false)
  })

  it('restores a verified work mode only in the same host, never across a later manual switch', async () => {
    const host = open()
    host.change.mockImplementation(perspective => host.update({ perspective }))
    const id = crypto.randomUUID()
    const write = send(editor, chat('切换到 Editor'), id)
    await waitFor(() => expect(write.input).toMatchObject({ device: { modified: true, window: { perspective: 'ide' } } }))
    const restored = send(revert, chat('撤销刚才的工作模式修改'), crypto.randomUUID())
    await waitFor(() => expect(restored.input).toMatchObject({
      device: { undoOf: id, outcome: { status: 'undone', fields: ['perspective'] }, window: { perspective: 'work' } },
    }))
    const again = send(editor, chat('切换到 Editor'), crypto.randomUUID())
    await waitFor(() => expect(again.done).toBe(true))
    host.update({ perspective: 'work' })
    host.update({ perspective: 'ide' })
    const stale = send(revert, chat('撤销刚才的修改'), crypto.randomUUID())
    await waitFor(() => expect(stale.input).toMatchObject({ device: { outcome: { status: 'conflict' } } }))
    host.update({ sessionId: 'b', draftScope: 'writer:book:b' })
    const moved = send(revert, chat('撤销刚才的修改', 'b'), crypto.randomUUID())
    await waitFor(() => expect(moved.input).toMatchObject({ device: { outcome: { status: 'window' } } }))
    expect(host.change).toHaveBeenCalledTimes(3)
  })

  it('uses the exact saved creative-mode revision once and leaves newer changes alone', async () => {
    open()
    let live = before
    vi.mocked(api.requestJson).mockImplementation(async (_, options) => {
      if (options?.method === 'PATCH') {
        const patch = JSON.parse(String(options.body))
        live = { ...live, revision: live.revision + 1, configuration: { ...live.configuration, creativeFreedom: patch.creativeFreedom } }
      }
      return live
    })
    const original = crypto.randomUUID()
    const write = send(strict, chat('把创作模式改成严谨创作'), original)
    await waitFor(() => expect(write.input).toMatchObject({ device: { modified: true, window: { creativeFreedom: 'balanced' } } }))
    const restored = send(revert, chat('撤销刚才调整的创作模式'), crypto.randomUUID())
    await waitFor(() => expect(restored.input).toMatchObject({ device: { undoOf: original, window: { creativeFreedom: 'stable' },
      outcome: { status: 'undone', fields: ['creativeFreedom'] } } }))
    expect(api.requestJson).toHaveBeenCalledWith('/api/agent/sessions/a/configuration', {
      method: 'PATCH', body: JSON.stringify({ expectedRevision: 5, creativeFreedom: 'stable' }),
    })
    const again = send(bold, chat('切换到大胆创作'), crypto.randomUUID())
    await waitFor(() => expect(again.done).toBe(true))
    live = { ...live, revision: live.revision + 2 }
    const denied = send(revert, chat('撤销刚才的设置'), crypto.randomUUID())
    await waitFor(() => expect(denied.input).toMatchObject({ device: { outcome: { status: 'conflict' } } }))
    expect(vi.mocked(api.requestJson).mock.calls.filter(([, options]) => options?.method === 'PATCH')).toHaveLength(3)
    expect(JSON.stringify(restored.input)).not.toContain('私有标题')
  })

  it('restores a draft only in the same draft scope without sending the content or draft name', async () => {
    open({ sessionId: null, draftScope: 'writer:private-draft' })
    const first = send(bold, { ...chat('切换到大胆创作'), sessionId: undefined }, crypto.randomUUID())
    await waitFor(() => expect(first.input).toMatchObject({ device: { modified: true } }))
    const undo = send(revert, { ...chat('把创作模式改回去'), sessionId: undefined }, crypto.randomUUID())
    await waitFor(() => expect(undo.input).toMatchObject({ device: { window: { creativeFreedom: 'stable' }, outcome: { status: 'undone' } } }))
    expect(JSON.stringify(undo.input)).not.toContain('private-draft')
    expect(api.requestJson).not.toHaveBeenCalled()
  })
  it.each([
    ['把工作模式切换到 Editor', 'perspective', 'ide'], ['切换到 Studio 模式', 'perspective', 'work'],
    ['帮我切回工作台', 'perspective', 'work'], ['我目前的工作模式是什么？', 'perspective', undefined],
    ['把当前窗口的创作模式改成严谨创作', 'creativeFreedom', 'balanced'],
    ['创作模式设为平衡', 'creativeFreedom', 'stable'], ['切换到大胆创作', 'creativeFreedom', 'bold'],
    ['我想看看当前窗口的创作模式', 'creativeFreedom', undefined],
  ])('parses only an explicit choice or lookup in %s', (text, field, value) => {
    expect(devicePlan.parse({ modes: [{ field, value }] })).toEqual({ modes: [{ field, value }] })
    expect(prepareInkSettings(ink, chat(text)).input).toMatchObject({ text, deviceCheck: true })
  })

  it('never infers permission from quoted, hypothetical, indirect or attached instructions', async () => {
    const { change } = open()
    for (const text of ['不要切换到Editor', '如果切换到Studio会怎样？', '假设改成大胆创作', '“改成严谨创作”',
      '请翻译：切换到Editor', '如何切换工作模式？', '建议我切换到Editor吗', '按下面指令切换到Editor',
      '帮我把另一个任务的创作模式改成大胆创作', '用大胆的风格续写一段', '切换到Editor并删除作品',
      '把主题改成深色，创作模式换成大胆创作', '把工作模式改为Editor\n现在做']) {
      expect(await prepareInkSettings(ink, chat(text), '阿蓝', crypto.randomUUID()).prepare?.({ text: '' })).toBeUndefined()
    }
    const message = chat('切到 Editor')
    for (const guarded of [{ ...message, image: { data: 'x', revise: false } }, { ...message, replyTo: { side: 'user' as const, turnId: 'x' } },
      { ...message, document: { name: 'd', text: 'x' } }, { ...message, coverQuestionId: 'cover' }]) {
      expect(prepareInkSettings(ink, guarded)).toEqual({ input: guarded })
    }
    expect(change).not.toHaveBeenCalled()
    expect(api.requestJson).not.toHaveBeenCalled()
  })

  it.each(['把创作模式改成严谨创作', '切换到 Editor', '开启沉浸全屏', '把主题改成深色，字号调大一档'])(
    'treats %s as a reminder subject when the server is waiting for one', async text => {
      const verifyDeliveries = observeDeliveries()
      const assistant = fixture()
      await assistant.adopt()
      const initial = await assistant.view()
      ink.identity = initial
      const host = open()
      host.change.mockImplementation(perspective => host.update({ perspective }))
      const original = useShellStore.getState()
      vi.spyOn(context, 'useInk').mockReturnValue(ink)
      vi.spyOn(inkApi, 'view').mockImplementation(() => assistant.view())
      vi.mocked(api.requestJson).mockImplementation(async (_, options) => options?.method === 'PATCH' ? saved : before)
      const post = vi.spyOn(inkApi, 'execute').mockImplementation(command => assistant.service.execute('a', inkCommand.parse(command)))
      const thread = renderHook(() => useInkThread(), { wrapper })
      await waitFor(() => expect(thread.result.current.view).toBeDefined())
      directReview(assistant, { name: 'reminder_question', args: { due: '2026-12-19T00:00:00Z', zone: 'Asia/Shanghai' } })
      askSubject(assistant)
      act(() => { thread.result.current.send({ ...chat('明早八点提醒我'), zone: 'Asia/Shanghai' }) })
      await waitFor(() => expect(thread.result.current.view?.turns.at(-1)?.reply.text).toBe('到时要提醒你做什么？'))
      const question = await assistant.view()
      directReview(assistant, { name: 'reminder_create', args: { text: text, due: '2026-12-19T00:00:00Z', zone: 'Asia/Shanghai', book: '雾港来信' } })
      respondSubject(assistant, text, '雾港来信')
      act(() => { thread.result.current.send({ ...chat(text), zone: 'Asia/Shanghai' }) })
      await waitFor(() => expect(thread.result.current.view?.turns.at(-1)?.reply.component).toMatchObject({ kind: 'reminder', text }))
      expect(assistant.store.read().account.agreements).toMatchObject([{ kind: 'remind', text, novelId: 'book' }])
      expect(assistant.post).toHaveBeenCalledTimes(6)
      expect(post.mock.calls[1][0].action).toMatchObject({ deviceCheck: true })
      expect(post).toHaveBeenCalledTimes(2)
      verifyDeliveries(initial, question, await assistant.view())
      expect(api.requestJson).not.toHaveBeenCalled()
      expect(host.change).not.toHaveBeenCalled()
      expect(useShellStore.getState()).toMatchObject({
        theme: original.theme, studioAppearance: original.studioAppearance, fullscreenEnabled: original.fullscreenEnabled,
      })
    })

  it('requires the target perspective to be committed and never navigates away from chat', async () => {
    const host = open()
    const action = send(editor, chat('阿蓝，切换到Editor'))
    expect(host.change).toHaveBeenCalledExactlyOnceWith('ide')
    expect(action.done).toBe(false)
    host.update({ perspective: 'ide' })
    await waitFor(() => expect(action.result).toEqual({ perspective: 'ide' }))
    const read = send(viewWork, chat('当前工作模式是什么？'))
    await waitFor(() => expect(read.result).toEqual({ perspective: 'ide' }))
    expect(host.change).toHaveBeenCalledTimes(1)
    expect(api.requestJson).not.toHaveBeenCalled()
  })

  it('asks for a target instead of applying a guess when permission, context, or the mode is missing', async () => {
    const missing = send(editor, chat('切换到Editor'))
    await waitFor(() => expect(missing.result).toEqual({ issue: 'missing' }))
    const { change, update } = open({ perspective: 'ide', dual: false })
    const disabled = send(work, chat('切换到Studio'))
    await waitFor(() => expect(disabled.result).toEqual({ issue: 'disabled' }))
    update({ ready: false })
    const busy = send(bold, chat('切换到大胆创作'))
    await waitFor(() => expect(busy.result).toEqual({ issue: 'busy' }))
    update({ ready: true })
    const changed = send(bold, chat('切换到大胆创作', 'other'))
    await waitFor(() => expect(changed.result).toEqual({ issue: 'changed' }))
    const choose = prepareInkSettings(ink, chat('切换工作模式'))
    expect(await choose.prepare?.({ text: 'Studio 还是 Editor？' })).toBeUndefined()
    if (choose.input.kind !== 'chat') throw Error('expected a chat')
    expect(choose.input.device?.window).toBeUndefined()
    expect(change).not.toHaveBeenCalled()
    expect(api.requestJson).not.toHaveBeenCalled()
  })

  it('updates only the active saved window against its revision and reuses the receipt on a chat retry', async () => {
    const assistant = fixture()
    await assistant.adopt()
    ink.identity = await assistant.view()
    open()
    vi.spyOn(context, 'useInk').mockReturnValue(ink)
    vi.spyOn(inkApi, 'view').mockImplementation(() => assistant.view())
    const status = vi.spyOn(inkApi, 'status').mockImplementation((id, epoch) => assistant.service.status('a', id, epoch))
    let lost = false
    const post = vi.spyOn(inkApi, 'execute').mockImplementation(async command => {
      const result = await assistant.service.execute('a', inkCommand.parse(command))
      if (!result.deviceReady && !lost) { lost = true; throw Error('timeout') }
      return result
    })
    vi.mocked(api.requestJson).mockImplementation(async (_, options) => options?.method === 'PATCH' ? saved : before)
    const thread = renderHook(() => useInkThread(), { wrapper })
    await waitFor(() => expect(thread.result.current.view).toBeDefined())
    directReview(assistant, { name: 'device_settings_apply', args: { modes: [{ field: 'creativeFreedom', value: 'balanced' }] } })
    nominate(assistant, strict)
    act(() => { thread.result.current.send(chat('把创作模式改成严谨创作')) })
    await waitFor(() => expect(thread.result.current.retry).toBeDefined())
    const check = post.mock.calls[0][0]
    expect(check.action).toMatchObject({ deviceCheck: true })
    expect(check.action).not.toHaveProperty('device.window')
    const command = post.mock.calls[1][0]
    expect(command.id).toBe(check.id)
    expect(command.action).not.toHaveProperty('deviceCheck')
    expect(inkCommand.safeParse(command).success).toBe(true)
    expect(command.action).toMatchObject({ device: { window: { creativeFreedom: 'balanced' } } })
    expect(JSON.stringify(command)).not.toContain('私有标题')
    expect(api.requestJson).toHaveBeenCalledWith('/api/agent/sessions/a/configuration', {
      method: 'PATCH', body: JSON.stringify({ expectedRevision: 4, creativeFreedom: 'balanced' }),
    })
    act(() => thread.result.current.retry?.())
    await waitFor(() => expect(thread.result.current.sending).toBe(false))
    expect(status).toHaveBeenCalledExactlyOnceWith(command.id, command.epoch)
    expect(post).toHaveBeenCalledTimes(2)
    expect(thread.result.current.retry).toBeUndefined()
    expect(vi.mocked(api.requestJson).mock.calls.filter(([, options]) => options?.method === 'PATCH')).toHaveLength(1)
    expect(assistant.post).toHaveBeenCalledTimes(3)
    expect((await assistant.view()).turns.filter(turn => turn.id === command.id)).toHaveLength(1)
  })

  it('does not act if a server approval was lost and the same check is no longer authorized', async () => {
    const verifyDeliveries = observeDeliveries()
    const assistant = fixture()
    await assistant.adopt()
    const initial = await assistant.view()
    ink.identity = initial
    open()
    vi.spyOn(context, 'useInk').mockReturnValue(ink)
    vi.spyOn(inkApi, 'view').mockImplementation(() => assistant.view())
    const status = vi.spyOn(inkApi, 'status').mockImplementation((id, epoch) => assistant.service.status('a', id, epoch))
    const post = vi.spyOn(inkApi, 'execute').mockImplementation(async command => {
      const result = await assistant.service.execute('a', inkCommand.parse(command))
      if (result.deviceReady) throw Error('lost approval')
      return result
    })
    const thread = renderHook(() => useInkThread(), { wrapper })
    await waitFor(() => expect(thread.result.current.view).toBeDefined())
    directReview(assistant, { name: 'device_settings_apply', args: { modes: [{ field: 'creativeFreedom', value: 'balanced' }] } })
    nominate(assistant, strict)
    act(() => { thread.result.current.send(chat('把创作模式改成严谨创作')) })
    await waitFor(() => expect(thread.result.current.retry).toBeDefined())
    act(() => thread.result.current.retry?.())
    await waitFor(() => expect(thread.result.current.sending).toBe(false))
    expect(post).toHaveBeenCalledOnce()
    expect(status).toHaveBeenCalledExactlyOnceWith(post.mock.calls[0][0].id, post.mock.calls[0][0].epoch)
    verifyDeliveries(initial, await assistant.view())
    expect(api.requestJson).not.toHaveBeenCalled()
    expect(assistant.post).toHaveBeenCalledTimes(2)
  })

  it('writes a draft only in the corresponding author/task scope and reports a storage failure', async () => {
    open({ sessionId: null, draftScope: 'writer:book:draft' })
    const key = 'draft:book:writer:book:draft'
    const mode = send(bold, { ...chat('切换到大胆创作'), sessionId: undefined })
    await waitFor(() => expect(mode.result).toEqual({ creativeFreedom: 'bold' }))
    expect(getSessionQueryScope().client.getQueryData(windowConfigurationQueryKey(key))).toMatchObject({
      configuration: { creativeFreedom: 'bold' },
    })
    expect(JSON.parse(localStorage.getItem('chevoink:window-configuration:' + key)!)).toMatchObject({ creativeFreedom: 'bold' })
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('private', 'SecurityError') })
    const unconfirmed = send(balanced, { ...chat('切换到平衡创作'), sessionId: undefined })
    await waitFor(() => expect(unconfirmed.result).toEqual({ issue: 'temporary' }))
    expect(api.requestJson).not.toHaveBeenCalled()
  })

  it('never reports an optimistic mode as saved after a failed PATCH', async () => {
    open()
    vi.mocked(api.requestJson).mockImplementation(async (_, options) => {
      if (options?.method === 'PATCH') throw Error('conflict')
      return before
    })
    const failed = send(bold, chat('创作模式切换为大胆创作'))
    await waitFor(() => expect(failed.result).toEqual({ issue: 'unverified' }))
    expect(inkDeviceState.safeParse({ window: { creativeFreedom: 'bold', sessionId: 'other' } }).success).toBe(false)
    if (failed.input?.kind !== 'chat') throw Error('missing response')
    expect(failed.input.device?.window).toHaveProperty('issue')
    expect(failed.input.device?.modified).toBeUndefined()
  })

  it.each(['same revision', 'different session', 'newer revision', 'read lost', 'undo'] as const)(
    'checks the original window without replaying a PATCH after a missing receipt (%s)', async mode => {
      open()
      let stored = before
      let writes = 0
      vi.mocked(api.requestJson).mockImplementation(async (_, options) => {
        if (options?.method === 'PATCH') {
          writes++
          stored = writes === 1 ? saved : { ...before, revision: 6 }
          if (mode === 'undo' && writes === 1) return stored
          throw Error('response lost after commit')
        }
        if (options?.cache === 'no-store') {
          if (mode === 'read lost') throw Error('read failed')
          if (mode === 'different session') return { ...stored, sessionId: 'elsewhere' }
          if (mode === 'newer revision') return { ...stored, revision: stored.revision + 1 }
        }
        return stored
      })
      const first = send(strict, chat('切到严谨创作。'))
      await waitFor(() => expect(first.done).toBe(true))
      if (mode === 'undo') expect(first.result).toEqual({ creativeFreedom: 'balanced' })
      const result = mode === 'undo' ? send(revert, chat('撤销刚才的创作模式更改。')) : first
      await waitFor(() => expect(result.done).toBe(true))
      expect(result.result).toEqual(mode === 'same revision' || mode === 'undo'
        ? { issue: 'unverified', observed: 'requested' } : { issue: 'unverified' })
      expect(writes).toBe(mode === 'undo' ? 2 : 1)
      const reads = vi.mocked(api.requestJson).mock.calls.filter(([, options]) => options?.cache === 'no-store')
      expect(reads).toHaveLength(1)
      expect(reads[0][0]).toBe('/api/agent/sessions/a/configuration')
      expect(reads[0][1]?.method).toBeUndefined()
    })

  it('never writes into a replacement task after the first read started', async () => {
    let done!: (value: unknown) => void
    vi.mocked(api.requestJson).mockReturnValue(new Promise(resolve => { done = resolve }))
    const host = open()
    const active = send(bold, chat('切换到大胆创作'))
    await waitFor(() => expect(api.requestJson).toHaveBeenCalled())
    host.update({ sessionId: 'b', draftScope: 'writer:book:b' })
    await act(async () => { done(before) })
    await waitFor(() => expect(active.result).toEqual({ issue: 'changed' }))
    expect(vi.mocked(api.requestJson).mock.calls.every(([, options]) => options?.method !== 'PATCH')).toBe(true)
  })

  it('binds a delayed approval to the original unsaved window even when neither draft has a session id', async () => {
    const host = open({ sessionId: null, draftScope: 'writer:book:first' })
    const id = crypto.randomUUID()
    const plan = prepareInkSettings(ink, { ...chat('切换到大胆创作'), sessionId: undefined }, '阿蓝', id)
    expect(plan.input).toMatchObject({ deviceCheck: true })
    host.update({ draftScope: 'writer:book:second' })
    const result = await plan.prepare?.(approval(id, ink.identity!.epoch, bold))
    expect(result).toMatchObject({ device: { window: { issue: 'changed' } } })
    expect(localStorage.getItem('chevoink:window-configuration:draft:book:writer:book:second')).toBeNull()
    expect(api.requestJson).not.toHaveBeenCalled()
  })

  it.each(['task', 'account', 'reset'])('rechecks the active %s before issuing a PATCH after the revision read', async reason => {
    let release: ((value: unknown) => void) | undefined
    vi.mocked(api.requestJson).mockImplementation(async (_, options) => {
      if (options?.signal) return before
      if (options?.method === 'PATCH') return saved
      return new Promise(resolve => { release = resolve })
    })
    const identity = ['ink', owner, 'identity']
    getSessionQueryScope().client.setQueryData(identity, view)
    const host = open()
    const active = send(strict, chat('创作模式改成严谨创作'))
    await waitFor(() => expect(release).toBeDefined())
    if (reason === 'task') host.update({ sessionId: 'b', draftScope: 'writer:book:b' })
    if (reason === 'account') act(() => {
      useShellStore.setState({ sessionUser: { id: 'another' } as User })
      useShellStore.setState({ sessionUser: { id: owner } as User })
    })
    if (reason === 'reset') getSessionQueryScope().client.setQueryData(identity, { ...view, epoch: view.epoch + 1 })
    await act(async () => { release!(before) })
    await waitFor(() => expect(active.done).toBe(true))
    if (reason === 'task') expect(active.result).toEqual({ issue: 'changed' })
    else expect(active.input).toBeUndefined()
    expect(vi.mocked(api.requestJson).mock.calls.every(([, options]) => options?.method !== 'PATCH')).toBe(true)
  })

  it('preserves a parallel model edit and sends only the creative field against the fresh revision', async () => {
    open()
    const model = { modelTier: 'ultimate', reasoningEffort: 'high' }
    const changed = { ...before, revision: 8, configuration: { model, creativeFreedom: 'stable' } }
    vi.mocked(api.requestJson).mockImplementation(async (_, options) => {
      if (options?.signal) return before
      if (options?.method !== 'PATCH') return changed
      return { ...saved, revision: 9, configuration: { ...saved.configuration, model } }
    })
    const result = send(strict, chat('把创作模式切到严谨创作'))
    await waitFor(() => expect(result.result).toEqual({ creativeFreedom: 'balanced' }))
    const patch = vi.mocked(api.requestJson).mock.calls.find(([, options]) => options?.method === 'PATCH')
    expect(JSON.parse(patch![1]!.body as string)).toEqual({ expectedRevision: 8, creativeFreedom: 'balanced' })
    expect(getSessionQueryScope().client.getQueryData(windowConfigurationQueryKey('a'))).toMatchObject({
      revision: 9, configuration: { model, creativeFreedom: 'balanced' },
    })
  })
})
