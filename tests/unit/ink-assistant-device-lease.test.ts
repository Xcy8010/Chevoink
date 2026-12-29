// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { InkSessionState } from '@/features/ink-assistant/ink-context'
import { prepareInkSettings } from '@/features/ink-assistant/ink-device-settings'
import { inkWindowHosts } from '@/features/ink-assistant/ink-device-settings-history'
import { useShellStore } from '@/store/useShellStore'
import type { User } from '../../shared/contracts'
import type { DevicePlan } from '../../shared/ink-device-plan'
import { approval } from './ink-assistant-device.fixture'

const saved = useShellStore.getState()
let ink: InkSessionState
let wall: number
let elapsed: number

beforeEach(() => {
  ink = { owner: 'test', identity: { epoch: 1 }, binding: { current: null } } as InkSessionState
  useShellStore.setState({ authStatus: 'authenticated', sessionUser: { id: 'test' } as User,
    deviceSessionId: 'first-device', theme: 'system' })
  wall = 1000000
  elapsed = 0
  vi.spyOn(Date, 'now').mockImplementation(() => wall)
  vi.spyOn(performance, 'now').mockImplementation(() => elapsed)
})
afterEach(() => {
  vi.restoreAllMocks()
  useShellStore.setState(saved, true)
  localStorage.clear()
})

function prepare(task: DevicePlan = { patch: { theme: 'dark' } }) {
  const id = crypto.randomUUID()
  const request = prepareInkSettings(ink, { kind: 'chat', text: '本机设置' }, '小墨', id)
  const reply = approval(id, 1, task)
  return { prepare: request.prepare!, reply, grant: reply.devicePlan! }
}

it.each(['old ticket', 'negative lease', 'extended lease', 'sleep', 'expiry', 'clock reset', 'monotonic only', 'new session'])(
  'rejects an unverified or late device grant, %s', async mode => {
    const { prepare: run, reply, grant } = prepare()
    if (mode === 'old ticket') Reflect.deleteProperty(grant, 'deadline')
    if (mode === 'negative lease') grant.deadline = grant.issuedAt - 1
    if (mode === 'extended lease') grant.deadline++
    if (mode === 'sleep') wall += 120001
    if (mode === 'expiry') wall += 120000
    if (mode === 'clock reset') wall--
    if (mode === 'monotonic only') elapsed += 120000
    if (mode === 'new session') useShellStore.setState({ deviceSessionId: 'second-device' })
    expect(await run(reply)).toBeUndefined()
    expect(useShellStore.getState().theme).toBe('system')
  })

it('uses the server interval despite a clock offset, never replays a lost receipt, and fences undo expiry', async () => {
  const first = prepare()
  first.grant.issuedAt += 500000
  first.grant.deadline += 500000
  const result = first.prepare(first.reply)
  expect(await result).toMatchObject({ device: { theme: 'dark', modified: true } })
  const undo = prepare({ undo: {} })
  undo.grant.deadline = undo.grant.issuedAt + 500
  wall += 500
  expect(await undo.prepare(undo.reply)).toBeUndefined()
  expect(useShellStore.getState().theme).toBe('dark')
  useShellStore.getState().setTheme('light')
  wall += 120000
  expect(first.prepare(first.reply)).toBe(result)
  expect(useShellStore.getState().theme).toBe('light')
})

it('fences a mode update waiting for the host and never retries the timed out host', async () => {
  const save = vi.fn()
  const host = vi.fn<NonNullable<ReturnType<typeof inkWindowHosts.get>>>(async (_owner, _action, _mode, guard) => {
    await Promise.resolve()
    if (guard?.active()) save()
    return { issue: 'changed' }
  })
  inkWindowHosts.set(ink.binding, host)
  const request = prepare({ modes: [{ field: 'creativeFreedom', value: 'bold' }] })
  const pending = request.prepare(request.reply)
  elapsed = 120000
  expect(await pending).toBeUndefined()
  expect(request.prepare(request.reply)).toBe(pending)
  expect(host).toHaveBeenCalledOnce()
  expect(save).not.toHaveBeenCalled()
})
