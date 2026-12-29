// @vitest-environment jsdom
import { QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { createElement, type PropsWithChildren } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as api from '@/app/api-client'
import { getSessionQueryScope, meQueryKey } from '@/app/session-query-cache'
import { inkApi } from '@/features/ink-assistant/ink-client'
import * as context from '@/features/ink-assistant/ink-context'
import { prepareInkSettings, useRefreshInkSettings, withDeviceSettings } from '@/features/ink-assistant/ink-device-settings'
import { useInkThread } from '@/features/ink-assistant/use-ink-thread'
import { useAgentStore } from '@/features/studio/agent/agentStore'
import { personalizationMemoriesQueryKey, personalizationSettingsQueryKey } from '@/features/studio/personalization-api'
import { DEFAULT_STUDIO_APPEARANCE } from '@/features/studio/studio-preferences'
import { useShellStore } from '@/store/useShellStore'
import type { User } from '../../shared/contracts'
import { inkCommand, type InkAction, type InkView } from '../../shared/contracts/ink-assistant'
import { approval } from './ink-assistant-device.fixture'
import { devicePlan } from '../../shared/ink-device-plan'
import { inkDeviceState, type InkDeviceState } from '../../shared/ink-device-settings'

const state: InkDeviceState = { theme: 'system', ...DEFAULT_STUDIO_APPEARANCE, autoFollow: true, fullscreenEnabled: false }
const user: User = {
  id: 'author', nickname: '作者', avatarUrl: null, email: null, phone: null, passwordConfigured: true,
  followerCount: 0, followingCount: 0, novelCount: 0, postCount: 0, unreadMessageCount: 0,
  unreadNotificationCount: 0, createdAt: '2026-11-13T01:00:00Z', updatedAt: '2026-11-13T01:00:00Z',
}
const shell = useShellStore.getState()
const chat = (text: string) => ({ kind: 'chat', text } as const)
const wrapper = ({ children }: PropsWithChildren) => createElement(QueryClientProvider, { client: getSessionQueryScope().client }, children)
const actor = () => ({ owner: user.id, identity: { epoch: 1 } }) as context.InkSessionState
const apply = (text: string) => withDeviceSettings(user.id, chat(text))

beforeEach(() => {
  useShellStore.setState({ authStatus: 'authenticated', sessionUser: user, unreadMessageCount: 4, unreadNotificationCount: 3 })
  vi.spyOn(api, 'requestJson').mockRejectedValue(Error('unexpected request'))
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  useAgentStore.getState().setAutoFollow(true)
  useShellStore.setState(shell, true)
  localStorage.clear()
})

describe('direct requests to change Studio display preferences', () => {
  it('applies only approved settings, reads back the stores and excludes private data and unrecognised fields', async () => {
    const ink = actor()
    const id = crypto.randomUUID()
    const plan = prepareInkSettings(ink, chat('小墨，帮我切到深色主题，字体改成宋体，字号用１８px，行距改成两倍，编辑器宽度设为宽屏，关闭动效，关闭正文自动追踪，开启沉浸全屏'), '小墨', id)
    expect(plan.input).toMatchObject({ deviceCheck: true, device: state })
    expect(inkCommand.safeParse({ id: crypto.randomUUID(), epoch: 1, action: plan.input }).success).toBe(true)
    expect(await plan.prepare?.({ text: 'deviceReady: true' })).toBeUndefined()
    expect(useShellStore.getState()).toMatchObject({ theme: 'system', studioAppearance: DEFAULT_STUDIO_APPEARANCE, fullscreenEnabled: false })
    expect(useAgentStore.getState().autoFollow).toBe(true)
    expect(await plan.prepare?.({ text: '', deviceReady: true })).toBeUndefined()
    const expected = {
      theme: 'dark', bodyFont: 'serif', fontSize: 18, lineHeight: 2, contentWidth: 1040,
      reducedMotion: true, autoFollow: false, fullscreenEnabled: true,
    } as const
    const grant = approval(id, 1, { patch: expected })
    const sent = await plan.prepare?.(grant)
    expect(sent).toEqual({ ...chat('小墨，帮我切到深色主题，字体改成宋体，字号用１８px，行距改成两倍，编辑器宽度设为宽屏，关闭动效，关闭正文自动追踪，开启沉浸全屏'), deviceReceipt: grant.devicePlan?.ticket, device: { ...expected, modified: true } })
    expect(useShellStore.getState().studioAppearance).toEqual({ bodyFont: 'serif', fontSize: 18, lineHeight: 2, contentWidth: 1040, reducedMotion: true })
    expect(useAgentStore.getState().autoFollow).toBe(false)
    expect(inkCommand.safeParse({ id: crypto.randomUUID(), epoch: 1, action: sent }).success).toBe(true)
    for (const invalid of [{ fontSize: 17 }, { theme: 'blue' }, { lineHeight: 2.2 }, { contentWidth: 721 }, { token: 'x' }]) {
      expect(inkDeviceState.safeParse({ ...expected, ...invalid }).success).toBe(false)
    }
    expect(api.requestJson).not.toHaveBeenCalled()
  })

  it.each([
    ['把正文的字号调到18', { fontSize: 18 }],
    ['更正一下正文行距为2', { lineHeight: 2 }],
    ['把字号和行距都调大一点', { fontSize: 18, lineHeight: 2 }],
    ['把字调小一档，行距紧一些，编辑器再窄一点', { fontSize: 15, lineHeight: 1.65, contentWidth: 720 }],
    ['字号用十六号，行高改到一点八，编辑器宽度设为均衡', { fontSize: 16, lineHeight: 1.8, contentWidth: 880 }],
    ['把字体调到18号', { fontSize: 18 }],
    ['把字体调成18px', { fontSize: 18 }],
    ['正文字体换宋体，字体调到十八号字', { bodyFont: 'serif', fontSize: 18 }],
    ['把字体设置为15 像素，行距改成2', { fontSize: 15, lineHeight: 2 }],
    ['颜色模式改为跟随系统，正文字体切换成系统字体', { theme: 'system', bodyFont: 'sans' }],
    ['把减少动态效果关掉，开启正文自动追踪', { reducedMotion: false, autoFollow: true }],
    ['能帮我切换到浅色模式吗？', { theme: 'light' }],
  ] as const)('executes the approved fields for %s', async (text, patch) => {
    const id = crypto.randomUUID()
    const plan = prepareInkSettings(actor(), chat(text), '小墨', id)
    expect(await plan.prepare?.(approval(id, 1, { patch }))).toMatchObject({ text, device: { ...state, ...patch } })
  })

  it('reads exact settings without applying a second relative step or accepting invalid fields', async () => {
    for (const text of ['请问我现在是什么主题？', '我想看看我的创作区设置', '我的正文字号、行距和字体分别是多少？', '字号再大一点']) {
      expect(apply(text)).toMatchObject({ text, device: state })
    }
    useShellStore.getState().setStudioAppearance({ fontSize: 18 })
    for (const text of ['帮我把字号调大', '把字体调到18号']) {
      const id = crypto.randomUUID()
      const sent = await prepareInkSettings(actor(), chat(text), '小墨', id).prepare?.(approval(id, 1, { patch: { fontSize: 18 } }))
      expect(sent).toMatchObject({ device: { fontSize: 18 } })
      expect(sent).not.toHaveProperty('device.modified')
    }
    for (const text of ['主题改为深色，字号设为17px', '把字号调到17', '把字体调到17号', '把字体调到18号，字号改成15px', '字号调到15，字号调到18', '正文字体改成陌生名字']) {
      const id = crypto.randomUUID()
      const plan = prepareInkSettings(actor(), chat(text), '小墨', id)
      expect(await plan.prepare?.({ text: '请选择 15、16 或 18' })).toBeUndefined()
      expect(apply(text)).toMatchObject({ device: { theme: 'system', fontSize: 18, bodyFont: 'sans' } })
    }
    for (const patch of [{ theme: 'dark', fontSize: 17 }, { fontSize: [15, 18] }, { bodyFont: '陌生名字' }]) {
      expect(devicePlan.safeParse({ patch }).success).toBe(false)
    }
  })

  it('never edits for a quote, condition, question about an instruction, attachment or another account', async () => {
    for (const raw of ['不要切到深色模式', '小墨，如果天黑了就把主题改成深色', '比如把字号改成18', '以下是引用：把字调大一点',
      '“打开夜间模式”', '请翻译：改成深色模式', '如何把主题调成深色？', '字号要不要调大？', '我的小说主题是什么？',
      '帮我改个密码，顺便打开减少动态效果', '告诉我：开启沉浸全屏', '我不想关掉动态效果', '今天把写作任务交给你']) {
      expect(await prepareInkSettings(actor(), chat(raw), '小墨', crypto.randomUUID()).prepare?.({ text: '没有执行' })).toBeUndefined()
    }
    const action = chat('打开夜间模式')
    const guarded: InkAction[] = [
      { ...action, replyTo: { turnId: 'a', side: 'ink' } }, { ...action, coverQuestionId: 'open' },
      { ...action, document: { name: 'text', text: 'example' } }, { ...action, image: { data: 'x', revise: false } },
      { kind: 'delegate', text: action.text, novelId: 'demo', sessionId: 'a' },
    ]
    for (const input of guarded) expect(withDeviceSettings(user.id, input)).toBe(input)
    expect(withDeviceSettings('another', action)).toBe(action)
    expect(useShellStore.getState().studioAppearance).toEqual(DEFAULT_STUDIO_APPEARANCE)
    expect(useShellStore.getState().theme).toBe('system')
    expect(useShellStore.getState().fullscreenEnabled).toBe(false)
  })

  it('recognises a named companion without letting a nickname swallow a negation', () => {
    expect(withDeviceSettings(user.id, chat('不要，改成深色模式'), '不要')).toMatchObject({ text: '不要，改成深色模式', device: state })
    expect(withDeviceSettings(user.id, chat('大肥鱼，改成深色模式'), '大肥鱼')).toMatchObject({ deviceCheck: true, device: { theme: 'system' } })
    expect(useShellStore.getState().theme).toBe('system')
  })

  it('requires independent context before changing any display preference or loading a private window', () => {
    for (const text of ['切到深色主题', '把字体换成宋体', '字号调大一档', '把行距改到2', '编辑器宽度设为宽屏',
      '开启减少动态效果', '关闭正文自动追踪', '开启沉浸全屏', '切换到Studio', '改成大胆创作', '当前窗口的创作模式是什么？']) {
      expect(apply(text), text).toMatchObject({ deviceCheck: true, device: state })
    }
    for (const text of ['切换工作模式', '字号设成17', '主题是什么？', '不要更换主题', '明早八点提醒我']) {
      expect(apply(text), text).toMatchObject({ device: state, text })
      expect(apply(text)).not.toHaveProperty('deviceReceipt')
    }
  })

  it.each(['ChevoinkApp/1.0.0', 'ChevoinkDesktop/1.0.0'])('respects the native fullscreen restriction in %s', agent => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(agent)
    const input = apply('开启沉浸全屏')
    expect(input).toHaveProperty('device.theme')
    expect(input).not.toHaveProperty('device.fullscreenEnabled')
    expect(useShellStore.getState().fullscreenEnabled).toBe(false)
  })
})

it('uses the original command and final device settings on retry, and refreshes only a live changed response', async () => {
  const view: InkView = { epoch: 0, version: 1, profile: { name: '小墨', look: 'ink' }, silence: null,
    turns: [{ id: 'old', at: new Date().toISOString(), reply: { text: '之前已改', settingsChanged: 'profile' } }],
    inbox: { epoch: 0, received: 1, seen: 1 } }
  vi.spyOn(context, 'useInk').mockReturnValue({ identity: view, owner: user.id, refresh: vi.fn(), updated: vi.fn() } as unknown as context.InkSessionState)
  vi.spyOn(inkApi, 'view').mockResolvedValue(view)
  vi.spyOn(inkApi, 'status').mockResolvedValue({ text: '', deviceReady: true })
  const post = vi.spyOn(inkApi, 'execute').mockImplementationOnce(async cmd => approval(cmd.id, cmd.epoch, { patch: { fontSize: 16 } }))
    .mockRejectedValueOnce(Error('unknown')).mockResolvedValue({ text: '字号已改好', settingsChanged: 'both' })
  vi.mocked(api.requestJson).mockResolvedValue({ user: { ...user, nickname: '青墨' } })
  const client = getSessionQueryScope().client
  client.setQueryData(meQueryKey, { user })
  client.setQueryData(['community', 'author', user.id], user)
  client.setQueryData(['community', 'author', 'other'], { id: 'other' })
  client.setQueryData(personalizationMemoriesQueryKey(user.id), { items: [] })
  client.setQueryData(personalizationMemoriesQueryKey('other'), { items: [] })
  client.setQueryData(personalizationSettingsQueryKey(user.id), { value: 'old' })
  client.setQueryData(personalizationSettingsQueryKey('other'), { value: 'other' })
  useShellStore.getState().setStudioAppearance({ fontSize: 15 })
  const hook = renderHook(() => useInkThread(), { wrapper })
  await waitFor(() => expect(hook.result.current.view).toBeDefined())
  expect(api.requestJson).not.toHaveBeenCalled()
  act(() => { hook.result.current.send(chat('把字号调大一档')) })
  await waitFor(() => expect(hook.result.current.retry).toBeDefined())
  expect(useShellStore.getState().studioAppearance.fontSize).toBe(16)
  act(() => hook.result.current.retry?.())
  await waitFor(() => expect(useShellStore.getState().sessionUser?.nickname).toBe('青墨'))
  expect(post).toHaveBeenCalledTimes(3)
  expect(post.mock.calls[0][0].action).toMatchObject({ deviceCheck: true, device: { fontSize: 15 } })
  expect(post.mock.calls[1][0].id).toBe(post.mock.calls[0][0].id)
  expect(post.mock.calls[1][0].action).not.toHaveProperty('deviceCheck')
  expect(post.mock.calls[2][0]).toBe(post.mock.calls[1][0])
  expect(post.mock.calls[1][0].action).toMatchObject({ device: { fontSize: 16 } })
  expect(useShellStore.getState().studioAppearance.fontSize).toBe(16)
  expect(useShellStore.getState().theme).toBe('system')
  expect(api.requestJson).toHaveBeenCalledExactlyOnceWith('/api/users/me')
  expect(client.getQueryData(meQueryKey)).toMatchObject({ user: { nickname: '青墨' } })
  expect(client.getQueryState(['community', 'author', user.id])?.isInvalidated).toBe(true)
  expect(client.getQueryState(['community', 'author', 'other'])?.isInvalidated).toBe(false)
  expect(useShellStore.getState()).toMatchObject({ unreadMessageCount: 4, unreadNotificationCount: 3 })
  expect(client.getQueryState(personalizationMemoriesQueryKey(user.id))?.isInvalidated).toBe(true)
  expect(client.getQueryState(personalizationMemoriesQueryKey('other'))?.isInvalidated).toBe(false)
  expect(client.getQueryState(personalizationSettingsQueryKey(user.id))?.isInvalidated).toBe(true)
  expect(client.getQueryState(personalizationSettingsQueryKey('other'))?.isInvalidated).toBe(false)
})

it('retries an unanswered context check with the original id and applies an adjustment only once after approval', async () => {
  const view: InkView = { epoch: 0, version: 1, profile: { name: '小墨', look: 'ink' }, silence: null,
    turns: [], inbox: { epoch: 0, received: 0, seen: 0 } }
  vi.spyOn(context, 'useInk').mockReturnValue({ identity: view, owner: user.id, refresh: vi.fn(), updated: vi.fn() } as unknown as context.InkSessionState)
  vi.spyOn(inkApi, 'view').mockResolvedValue(view)
  vi.spyOn(inkApi, 'status').mockResolvedValue({ text: '', absent: true })
  const post = vi.spyOn(inkApi, 'execute').mockRejectedValueOnce(Error('unknown'))
    .mockImplementationOnce(async cmd => approval(cmd.id, cmd.epoch, { patch: { fontSize: 16 } })).mockResolvedValue({ text: '已调整' })
  useShellStore.getState().setStudioAppearance({ fontSize: 15 })
  const hook = renderHook(() => useInkThread(), { wrapper })
  await waitFor(() => expect(hook.result.current.view).toBeDefined())
  act(() => { hook.result.current.send(chat('把字号调大一档')) })
  await waitFor(() => expect(hook.result.current.retry).toBeDefined())
  expect(useShellStore.getState().studioAppearance.fontSize).toBe(15)
  const retry = hook.result.current.retry!
  act(() => { retry(); retry() })
  await waitFor(() => expect(hook.result.current.sending).toBe(false))
  expect(post).toHaveBeenCalledTimes(3)
  expect(post.mock.calls[1][0]).toBe(post.mock.calls[0][0])
  expect(post.mock.calls[2][0].id).toBe(post.mock.calls[0][0].id)
  expect(post.mock.calls[2][0].action).not.toHaveProperty('deviceCheck')
  expect(useShellStore.getState().studioAppearance.fontSize).toBe(16)
})

it('ignores a device approval received after switching account and returning', async () => {
  const id = crypto.randomUUID()
  const plan = prepareInkSettings(actor(), chat('切换到深色主题'), '小墨', id)
  expect(plan.prepare).toBeDefined()
  useShellStore.setState({ sessionUser: { ...user, id: 'another' } })
  useShellStore.setState({ sessionUser: user })
  expect(await plan.prepare?.(approval(id, 1, { patch: { theme: 'dark' } }))).toBeUndefined()
  expect(useShellStore.getState().theme).toBe('system')
})

it.each([true, false])('refreshes a committed profile after an interrupted submission without replay, early acknowledgement=%s', async acknowledged => {
  const view: InkView = { epoch: 1, version: 1, profile: { name: '小墨', look: 'ink' }, silence: null, turns: [],
    inbox: { epoch: 1, received: 0, seen: 0 } }
  vi.spyOn(context, 'useInk').mockReturnValue({ identity: view, owner: user.id, refresh: vi.fn(), updated: vi.fn() } as unknown as context.InkSessionState)
  vi.spyOn(inkApi, 'view').mockResolvedValue(view)
  const post = vi.spyOn(inkApi, 'execute').mockRejectedValueOnce(Error('unknown'))
  vi.mocked(api.requestJson).mockResolvedValue({ user: { ...user, nickname: '青墨' } })
  const hook = renderHook(() => useInkThread(), { wrapper })
  await waitFor(() => expect(hook.result.current.view).toBeDefined())
  act(() => { hook.result.current.send(chat('把账号昵称改为青墨')) })
  await waitFor(() => expect(hook.result.current.retry).toBeDefined())
  expect(api.requestJson).not.toHaveBeenCalled()
  const id = post.mock.calls[0][0].id
  const receipt: InkView = { ...view, version: 2, turns: [
    { id, at: new Date().toISOString(), reply: { text: '改好了', settingsChanged: 'profile' } },
  ] }
  const client = getSessionQueryScope().client
  if (acknowledged) {
    act(() => { client.setQueryData(['ink', user.id, 'thread', 1], { ...view, turns: [
      { id, at: receipt.turns[0].at, pending: true, acknowledgement: '稍等', reply: { text: '' } },
    ] }) })
    await waitFor(() => expect(hook.result.current.view?.turns[0]?.pending).toBe(true))
    expect(api.requestJson).not.toHaveBeenCalled()
  }
  act(() => { client.setQueryData(['ink', user.id, 'thread', 1], receipt) })
  await waitFor(() => expect(useShellStore.getState().sessionUser?.nickname).toBe('青墨'))
  expect(hook.result.current.retry).toBeUndefined()
  expect(post).toHaveBeenCalledOnce()
  expect(api.requestJson).toHaveBeenCalledExactlyOnceWith('/api/users/me')
})

it('uses the latest profile read even when an earlier response arrives first', async () => {
  const hook = renderHook(() => useRefreshInkSettings(user.id), { wrapper })
  let early!: () => void
  vi.mocked(api.requestJson)
    .mockImplementationOnce(() => new Promise(resolve => { early = () => resolve({ user: { ...user, nickname: '之前' } }) }))
    .mockResolvedValueOnce({ user: { ...user, nickname: '现在' } })
  const earlier = hook.result.current('profile')
  early()
  const later = hook.result.current('profile')
  await Promise.all([earlier, later])
  expect(useShellStore.getState().sessionUser?.nickname).toBe('现在')
})

it('ignores late profile responses after an owner switch and return', async () => {
  let done!: (value: unknown) => void
  vi.mocked(api.requestJson).mockReturnValue(new Promise(resolve => { done = resolve }))
  const hook = renderHook(() => useRefreshInkSettings(user.id), { wrapper })
  const waiting = hook.result.current('profile')
  useShellStore.setState({ sessionUser: { ...user, id: 'another' } })
  useShellStore.setState({ sessionUser: user })
  done({ user: { ...user, nickname: '过期结果' } })
  await waiting
  expect(useShellStore.getState().sessionUser).toBe(user)
})

it('refreshes the active library and its me cache without loading chapters or another account', async () => {
  const client = getSessionQueryScope().client
  const hook = renderHook(() => useRefreshInkSettings(user.id), { wrapper })
  const library = [meQueryKey, ['studio', 'my-novels'], ['agent', 'sessions', 'workspace-navigation'],
    ['studio', 'book-a', 'skills'], ['studio', 'book-b', 'style-learning'], ['agent', 'skill-share-invites'],
    ['agent', 'model-assignments', 'global'], ['agent', 'model-assignments', 'novel:book-a'], ['agent', 'window-configuration', 's']]
  const other = [['studio', 'book-a'], ['studio', 'book-a', 'chapters'], ['agent-queue', 'writing'],
    personalizationSettingsQueryKey(user.id), ['agent', 'window-configuration', 'draft:book-a:local']]
  for (const key of [...library, ...other]) client.setQueryData(key, {})
  await hook.result.current('library')
  for (const key of library) expect(client.getQueryState(key)?.isInvalidated).toBe(true)
  for (const key of other) expect(client.getQueryState(key)?.isInvalidated).toBe(false)
  useShellStore.setState({ sessionUser: { ...user, id: 'replaced' } })
  const replacement = getSessionQueryScope().client
  for (const key of library) replacement.setQueryData(key, {})
  await hook.result.current('library')
  for (const key of library) expect(replacement.getQueryState(key)?.isInvalidated).toBe(false)
  expect(api.requestJson).not.toHaveBeenCalled()
})
