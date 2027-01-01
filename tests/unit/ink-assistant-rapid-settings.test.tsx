// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { InkContext, type InkSessionState } from '@/features/ink-assistant/ink-context'
import { inkApi } from '@/features/ink-assistant/ink-client'
import InkSettings from '@/features/ink-assistant/InkSettings'
import type { InkView } from '../../shared/contracts/ink-assistant'
import type { InkLook } from '../../shared/ink-profile-look'

const error = vi.hoisted(() => vi.fn())
vi.mock('@/components/ui/toast-context', () => ({ useToast: () => ({ error }) }))
vi.mock('@/features/ink-assistant/InkNoticeSettings', () => ({ InkNoticeSettings: () => null }))
vi.mock('@/features/ink-assistant/InkPortrait', () => ({
  InkPortrait: ({ preview, look }: { preview?: boolean; look: InkLook }) => preview ? <output>{look}</output> : null,
}))

function view(look: InkLook, version = 1, name = '阿蓝', epoch = 3): InkView {
  return { profile: { name, look }, epoch, version, turns: [], silence: null, inbox: { epoch, received: 0, seen: 0 } }
}
function setup() {
  vi.stubGlobal('matchMedia', () => ({ matches: true }))
  let release!: () => void
  const barrier = new Promise<void>(resolve => { release = resolve })
  const execute = vi.spyOn(inkApi, 'execute').mockResolvedValue({ text: '' })
    .mockImplementationOnce(async () => { await barrier; return { text: '' } })
  const read = vi.spyOn(inkApi, 'view')
  let generation = 0
  const updated = vi.fn()
  const value = { owner: 'a', identity: view('ink'), draft: { outbox: { generation: () => generation } },
    pet: { show: true, quiet: true, scope: 'all' }, updated, refresh: vi.fn() } as unknown as InkSessionState
  const open = () => render(<InkContext.Provider value={value}><InkSettings/></InkContext.Provider>)
  const mounted = open()
  const click = (name: RegExp) => fireEvent.click(screen.getByRole('button', { name }))
  click(/Qivi/)
  expect(screen.getByRole('status').textContent).toBe('qivi')
  click(/下一页形象/)
  click(/鱼酱/)
  click(/鱼仔/)
  expect(screen.getByRole('status').textContent).toBe('whale')
  expect(execute).toHaveBeenCalledTimes(1)
  return { mounted, open, click, execute, read, updated, retire: () => generation++, finish: () => act(async () => release()) }
}

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); error.mockClear() })

it('keeps only the last choice through close and reopen and serializes verified versions', async () => {
  const f = setup()
  f.mounted.unmount()
  const reopened = f.open()
  expect(screen.getByRole('button', { name: /鱼仔/ }).getAttribute('aria-pressed')).toBe('true')
  f.click(/下一页形象/)
  f.click(/龙仔/)
  reopened.unmount()
  f.read.mockResolvedValueOnce(view('qivi', 2)).mockResolvedValueOnce(view('dragonBoy', 3))
  await f.finish()
  expect(f.execute.mock.calls.map(([input]) => input.action)).toEqual([
    { kind: 'profile', name: '阿蓝', version: 1, look: 'qivi' },
    { kind: 'profile', name: '阿蓝', version: 2, look: 'dragonBoy' },
  ])
  expect(f.updated).toHaveBeenLastCalledWith(view('dragonBoy', 3))
  f.open()
  expect(screen.getByRole('status').textContent).toBe('dragonBoy')
  expect(error).not.toHaveBeenCalled()
})

it('coalesces a return to the choice already in flight', async () => {
  const f = setup()
  f.click(/上一页形象/)
  f.click(/Qivi/)
  f.read.mockResolvedValueOnce(view('qivi', 2))
  await f.finish()
  expect(f.execute).toHaveBeenCalledTimes(1)
  expect(screen.getByRole('status').textContent).toBe('qivi')
})

it.each([view('qivi', 3), view('qivi', 2, '另一个昵称'), view('qivi', 2, '阿蓝', 4), view('fish', 2), undefined])(
  'does not overwrite a conflicting or unverified save (%j)', async result => {
    const f = setup()
    if (result) f.read.mockResolvedValueOnce(result)
    else f.read.mockRejectedValueOnce(new Error('offline'))
    await f.finish()
    expect(f.execute).toHaveBeenCalledTimes(1)
    expect(error).toHaveBeenCalledOnce()
    expect(screen.getByRole('status').textContent).not.toBe('whale')
  })

it('never follows a retired session into another account', async () => {
  const f = setup()
  f.mounted.unmount()
  f.retire()
  await f.finish()
  expect(f.execute).toHaveBeenCalledTimes(1)
  expect(f.read).not.toHaveBeenCalled()
  expect(f.updated).not.toHaveBeenCalled()
  expect(error).not.toHaveBeenCalled()
})
