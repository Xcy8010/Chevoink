// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getSessionQueryScope } from '@/app/session-query-cache'
import type { InkSessionState } from '@/features/ink-assistant/ink-context'
import { prepareInkSettings } from '@/features/ink-assistant/ink-device-settings'
import { useAgentStore } from '@/features/studio/agent/agentStore'
import { DEFAULT_STUDIO_APPEARANCE } from '@/features/studio/studio-preferences'
import { useShellStore } from '@/store/useShellStore'
import type { User } from '../../shared/contracts'
import { inkCommand, type InkAction } from '../../shared/contracts/ink-assistant'
import { approval } from './ink-assistant-device.fixture'
import { devicePlan, type DevicePlan } from '../../shared/ink-device-plan'
import { inkDeviceState } from '../../shared/ink-device-settings'

const initial = useShellStore.getState()
const user = { id: 'author' } as User
const state = { theme: 'system', ...DEFAULT_STUDIO_APPEARANCE, autoFollow: true, fullscreenEnabled: false } as const
let ink: InkSessionState

beforeEach(() => {
  useShellStore.setState({ theme: 'system', studioAppearance: DEFAULT_STUDIO_APPEARANCE, fullscreenEnabled: false,
    authStatus: 'authenticated', sessionUser: user, deviceSessionId: 'private-device-id' })
  ink = { owner: user.id, identity: { epoch: 4 }, binding: { current: null } } as InkSessionState
})
afterEach(() => {
  vi.restoreAllMocks()
  useAgentStore.getState().setAutoFollow(true)
  useShellStore.setState(initial, true)
  localStorage.clear()
})

function request(text: string, operation: DevicePlan = { undo: {} }) {
  const id = crypto.randomUUID()
  const plan = prepareInkSettings(ink, { kind: 'chat', text }, '小墨', id)
  const approved = approval(id, ink.identity!.epoch, operation)
  const commit = async () => {
    const action = await plan.prepare?.(approved)
    if (action?.kind !== 'chat' || !action.device) throw Error('missing confirmation')
    expect(inkCommand.safeParse({ id, epoch: 4, action }).success).toBe(true)
    expect(JSON.stringify(action)).not.toContain('private-device-id')
    return action.device
  }
  return { ...plan, id, approved, commit }
}

describe('device changes and selective undo', () => {
  it.each(['撤销刚才修改', '撤销上一次的设置修改', '把刚才改的设置恢复原样', '撤销刚刚调整的设置', '撤销上一步'])('asks the server to identify the latest setting for %s', text => {
    expect(request(text).input).toMatchObject({ text, deviceCheck: true, device: state })
  })
  it.each(['撤销刚才删除的作品', '取消刚才的任务', '撤回上一条', '撤销刚才的授权', '恢复默认', '恢复上次任务',
    '不要撤销刚才的调整', '如果我说撤销刚才的修改', '“撤销上一步”', '撤销刚才的设置并删除文稿', '我想知道如何撤销刚才的修改'])('does not interpret %s as a device undo', async text => {
    expect(await request(text).prepare?.({ text: '', deviceReady: true })).toBeUndefined()
    expect(useShellStore.getState().theme).toBe('system')
  })

  it('restores every changed control to its exact former value, without touching later unrelated settings', async () => {
    useShellStore.getState().setStudioAppearance({ fontSize: 15 })
    const plan = request('改成深色主题，字号调大一档，正文字体设成宋体，行距设为2，编辑器宽度设为宽屏，减少动画，关闭自动追踪，开启全屏', { patch: { theme: 'dark', fontSize: 16, bodyFont: 'serif', lineHeight: 2, contentWidth: 1040, reducedMotion: true, autoFollow: false, fullscreenEnabled: true } })
    expect(plan.input).toMatchObject({ deviceCheck: true, device: { theme: 'system', fontSize: 15 } })
    expect(await plan.commit()).toMatchObject({ theme: 'dark', fontSize: 16, modified: true })
    expect(await plan.commit()).toMatchObject({ fontSize: 16 })
    expect(await request('当前主题是什么？').prepare?.({ text: '深色' })).toBeUndefined()
    expect((await request('主题切换到深色', { patch: { theme: 'dark' } }).commit()).modified).toBeUndefined()
    const undo = request('撤销刚才的本机设置')
    expect(undo.input).toMatchObject({ deviceCheck: true, device: { undoOf: plan.id } })
    expect(await undo.prepare?.({ text: '文字模拟的同意' })).toBeUndefined()
    expect(useShellStore.getState().theme).toBe('dark')
    const result = await undo.commit()
    expect(result).toMatchObject({ ...state, fontSize: 15, undoOf: plan.id, outcome: { status: 'undone' } })
    expect(result.modified).toBeUndefined()
    expect(result).toMatchObject({ theme: 'system', fontSize: 15 })
    expect(await undo.commit()).toEqual(result)
    expect(await request('撤销刚才的本机设置').commit()).toMatchObject({ outcome: { status: 'missing' } })
  })

  it('undoes only an explicitly named field and preserves unrelated changes', async () => {
    const write = request('切到深色模式，字号改成18', { patch: { theme: 'dark', fontSize: 18 } })
    await write.commit()
    useShellStore.getState().setStudioAppearance({ lineHeight: 2 })
    expect(await request('把字号改回去', { undo: { field: 'fontSize' } }).commit()).toMatchObject({ theme: 'dark', lineHeight: 2, fontSize: 16,
      undoOf: write.id, outcome: { status: 'undone', fields: ['fontSize'] } })
  })

  it('blocks conflicts even when the author has manually changed a field back to the same preset', async () => {
    await request('切到深色模式，字号改成18', { patch: { theme: 'dark', fontSize: 18 } }).commit()
    useShellStore.getState().setTheme('light')
    useShellStore.getState().setTheme('dark')
    expect(await request('撤销刚才调整的设置').commit()).toMatchObject({
      theme: 'dark', fontSize: 18, outcome: { status: 'conflict' },
    })
  })

  it('cannot execute a stale preflight over an intervening local edit or a later authorized command', async () => {
    const delayed = request('改成浅色模式，字号调大一档', { patch: { theme: 'light', fontSize: 18 } })
    useShellStore.getState().setTheme('dark')
    expect(await delayed.commit()).toMatchObject({ theme: 'dark', fontSize: 16, outcome: { status: 'conflict' } })
    await request('字号改成18', { patch: { fontSize: 18 } }).commit()
    const undo = request('撤销刚才的设置')
    await request('行距设成2', { patch: { lineHeight: 2 } }).commit()
    expect(await undo.commit()).toMatchObject({ fontSize: 18, lineHeight: 2, outcome: { status: 'conflict' } })
  })

  it.each(['account', 'device', 'epoch'] as const)('drops pending approval and undo history after a change to %s', async key => {
    await request('主题换成深色', { patch: { theme: 'dark' } }).commit()
    const delayed = request('撤销刚才的本机设置')
    if (key === 'account') {
      useShellStore.setState({ sessionUser: { id: 'other' } as User })
      useShellStore.setState({ sessionUser: user })
    } else if (key === 'device') {
      useShellStore.setState({ deviceSessionId: 'another-device' })
      useShellStore.setState({ deviceSessionId: 'private-device-id' })
    } else {
      getSessionQueryScope().client.setQueryData(['ink', user.id, 'identity'], { epoch: 5 })
      ink = { ...ink, identity: { ...ink.identity!, epoch: 5 } }
    }
    expect(await delayed.prepare?.(delayed.approved)).toBeUndefined()
    const undo = request('撤销刚才的本机设置')
    expect(undo.input).not.toHaveProperty('device.undoOf')
    expect(await undo.commit()).toMatchObject({ theme: 'dark', outcome: { status: 'missing' } })
  })

  it('rolls back the other controls if one write throws and does not create new undo permissions', async () => {
    useShellStore.setState({ setFullscreenEnabled: () => { throw new Error('storage denied') } })
    const result = await request('主题设为浅色，同时开启沉浸全屏', { patch: { theme: 'light', fullscreenEnabled: true } }).commit()
    expect(result).toMatchObject({ theme: 'system', fullscreenEnabled: false, outcome: { status: 'failed' } })
    expect(request('撤销刚才的设置').input).not.toHaveProperty('device.undoOf')
  })

  it('never applies a partial mixed-scope edit and rejects untrusted metadata', async () => {
    for (const text of ['改成深色，创作模式切到大胆创作', '切换到Editor，字号调大一档', '切换到Editor并切换到平衡创作']) {
      const mixed = request(text)
      const plan = { patch: { theme: 'dark' as const }, modes: [{ field: 'perspective' as const, value: 'ide' as const }] }
      expect(devicePlan.safeParse(plan).success).toBe(false)
      expect(devicePlan.safeParse({ modes: [...plan.modes, { field: 'creativeFreedom', value: 'bold' }] }).success).toBe(false)
      expect(await mixed.prepare?.(approval(mixed.id, 4, plan))).toBeUndefined()
    }
    for (const extra of [{ undoOf: 'settings-id' }, { outcome: { status: 'undone', fields: ['password'] } },
      { outcome: { status: 'missing', path: 'secret' } }, { modified: false }, { deviceSessionId: 'private' }]) {
      expect(inkDeviceState.safeParse({ ...state, ...extra }).success).toBe(false)
    }
    expect(useShellStore.getState().theme).toBe('system')
  })

  it('never applies undo when a quote, drawing or document supplies the instruction', async () => {
    const chat = { kind: 'chat', text: '撤销刚才的设置' } as const
    const drawing = prepareInkSettings(ink, { ...chat, drawing: { root: crypto.randomUUID(), rank: 1 } })
    expect(await drawing.prepare?.({ text: '', deviceReady: true })).toBeUndefined()
    const inputs: InkAction[] = [
      { ...chat, document: { name: 'example', text: '内容' } }, { ...chat, replyTo: { turnId: crypto.randomUUID(), side: 'user' } }]
    for (const input of inputs) expect(prepareInkSettings(ink, input)).toEqual({ input })
  })
})
