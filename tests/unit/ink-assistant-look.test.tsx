// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { InkContext, type InkSessionState } from '@/features/ink-assistant/ink-context'
import { inkApi, type InkIdentity } from '@/features/ink-assistant/ink-client'
import { lookForSkin, skinIds } from '@/features/ink-assistant/motion/skins'
import { InkLookPicker } from '@/features/ink-assistant/InkLookPicker'
import { InkEditor } from '@/features/ink-assistant/InkEditor'
import InkSettings from '@/features/ink-assistant/InkSettings'
import { useInkNotifications } from '@/features/ink-assistant/use-ink-notifications'
import { ForegroundNotice } from '@/features/notifications/ForegroundNotice'
import { notify } from '@/features/notifications/delivery'
import { inkCommand, type InkView } from '../../shared/contracts/ink-assistant'
import { inkLookIds, inkLookLabel, type InkLook } from '../../shared/ink-profile-look'

vi.mock('@/components/ui/toast-context', () => ({ useToast: () => ({ error: vi.fn() }) }))
vi.mock('@/features/ink-assistant/InkNoticeSettings', () => ({ InkNoticeSettings: () => null }))
vi.mock('@/features/notifications/delivery', () => ({ bindNotifications: vi.fn(), setInkView: vi.fn(), notify: vi.fn() }))

function view(look: InkLook, version = 1): InkView {
  return { profile: { name: '阿蓝', look }, epoch: 3, version, turns: [], silence: null,
    inbox: { epoch: 3, received: 0, seen: 0 } }
}

beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {}, removeEventListener() {} }))
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {})
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.clearAllMocks(); vi.unstubAllGlobals() })

it('round-trips stored tour IDs without accepting unknown or display labels as saved looks', () => {
  expect(inkLookIds).toEqual(['ink', 'qivi', 'fish', 'whale', 'dragonGirl', 'dragonBoy', 'catGirl', 'catBoy'])
  expect(inkLookIds.map(id => skinIds[id])).toEqual([0, 9, 3, 4, 5, 6, 7, 8])
  expect(inkLookIds.map(id => lookForSkin(skinIds[id]))).toEqual(inkLookIds)
  expect(lookForSkin(1)).toBeUndefined()
  const command = (look: string) => inkCommand.safeParse({ id: crypto.randomUUID(), epoch: 1, action: { kind: 'adopt', name: '阿蓝', look } })
  for (const id of inkLookIds) expect(command(id).success).toBe(true)
  expect(command('小启 · Qivi').success).toBe(false)
  expect(command('大肥鱼·鱼仔').success).toBe(false)
  expect(command('other').success).toBe(false)
})

it.each(['qivi', 'whale'] as const)('saves the %s choice once, retains the nickname and restores it on reopen', async look => {
  const execute = vi.spyOn(inkApi, 'execute').mockResolvedValue({ text: '' })
  const updated = vi.fn()
  const next = view(look, 2)
  vi.spyOn(inkApi, 'view').mockResolvedValue(next)
  const open = (identity: InkIdentity) => {
    const value = { owner: 'a', identity, pet: { quiet: true, show: true, scope: 'all' }, updated, refresh: vi.fn() } as unknown as InkSessionState
    return render(<InkContext.Provider value={value}><InkSettings/></InkContext.Provider>)
  }
  const initial = open(view('fish'))
  expect(screen.getByRole('button', { name: /大肥鱼·鱼酱/ }).getAttribute('aria-pressed')).toBe('true')
  if (look === 'qivi') {
    fireEvent.click(screen.getByRole('button', { name: '上一页形象' }))
    expect(screen.getByText('它是一位穿梭于地球与星海之间的小小信使。')).toBeTruthy()
  }
  expect(execute).not.toHaveBeenCalled()
  const selected = () => screen.getByRole('button', { name: new RegExp(inkLookLabel(look)) })
  const button = selected()
  fireEvent.click(button)
  fireEvent.click(button)
  await waitFor(() => expect(updated).toHaveBeenCalledWith(next))
  expect(execute).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    epoch: 3, action: { kind: 'profile', name: '阿蓝', look, version: 1 },
  }))
  initial.unmount()
  open(next)
  expect(selected().getAttribute('aria-pressed')).toBe('true')
  expect(screen.getByText('阿蓝')).toBeTruthy()
})

it('previews editor choices without writing on browse or cancel, saving only on confirmation', async () => {
  const execute = vi.spyOn(inkApi, 'execute').mockResolvedValue({ text: '' })
  const next = view('whale', 2)
  vi.spyOn(inkApi, 'view').mockResolvedValue(next)
  const value = { owner: 'a', identity: view('ink'), updated: vi.fn(), refresh: vi.fn() } as unknown as InkSessionState
  const close = vi.fn()
  const prototype = HTMLDialogElement.prototype
  const original = [prototype.showModal, prototype.close]
  prototype.showModal = vi.fn()
  prototype.close = vi.fn()
  try {
    const mounted = render(<InkContext.Provider value={value}><InkEditor close={close}/></InkContext.Provider>)
    const root = mounted.container.querySelector('#ink-character-editor')!.shadowRoot!
    const labels = () => Array.from(root.querySelectorAll('.ink-look-card'), button => button.textContent)
    expect(labels()).toEqual(['小墨 · Moki', '小启 · Qivi'])
    const preview = root.querySelector<HTMLElement>('.portrait .paint > span')!
    fireEvent.click(root.querySelector('[aria-label="下一页形象"]')!)
    expect(labels()).toEqual(['大肥鱼·鱼酱', '大肥鱼·鱼仔'])
    expect(root.querySelector('.portrait .paint > span')).toBe(preview)
    fireEvent.click(root.querySelectorAll('.ink-look-card')[1])
    expect(root.querySelector<HTMLElement>('.portrait .paint > span')?.style.background).toContain('whale/front.webp')
    expect(root.querySelector<HTMLInputElement>('#nickname')?.value).toBe('阿蓝')
    expect(execute).not.toHaveBeenCalled()
    fireEvent.click(root.querySelector('#save')!)
    await waitFor(() => expect(close).toHaveBeenCalledOnce())
    expect(execute.mock.calls[0][0].action).toEqual({ kind: 'profile', name: '阿蓝', look: 'whale', version: 1 })
    mounted.unmount()
    const reopened = render(<InkContext.Provider value={{ ...value, identity: next }}><InkEditor close={close}/></InkContext.Provider>)
    const second = reopened.container.querySelector('#ink-character-editor')!.shadowRoot!
    expect(second.querySelector('[aria-pressed="true"]')?.textContent).toBe('大肥鱼·鱼仔')
    fireEvent.click(second.querySelector('[aria-label="下一页形象"]')!)
    fireEvent.click(second.querySelectorAll('.ink-look-card')[1])
    expect(second.querySelector('[aria-pressed="true"]')?.textContent).toBe('防御龙·龙仔')
    fireEvent.click(second.querySelector('#cancel')!)
    expect(close).toHaveBeenCalledTimes(2)
    expect(execute).toHaveBeenCalledOnce()
  } finally {
    cleanup()
    ;[prototype.showModal, prototype.close] = original
  }
})

it('pages through all eight choices without selecting on arrow clicks or keyboard navigation', () => {
  const choose = vi.fn()
  const { container } = render(<InkLookPicker editor selected="qivi" busy={false} choose={choose}/>)
  const labels = () => Array.from(container.querySelectorAll('.ink-look-card'), button => button.textContent)
  const prev = screen.getByRole('button', { name: '上一页形象' }) as HTMLButtonElement
  const next = screen.getByRole('button', { name: '下一页形象' }) as HTMLButtonElement
  expect(prev.disabled).toBe(true)
  expect(labels()).toEqual(['小墨 · Moki', '小启 · Qivi'])
  fireEvent.click(next)
  expect(labels()).toEqual(['大肥鱼·鱼酱', '大肥鱼·鱼仔'])
  fireEvent.keyDown(next, { key: 'ArrowRight' })
  expect(labels()).toEqual(['防御龙·龙酱', '防御龙·龙仔'])
  expect(document.activeElement?.textContent).toBe('防御龙·龙酱')
  fireEvent.keyDown(document.activeElement!, { key: 'End' })
  expect(labels()).toEqual(['哈吉米·米酱', '哈吉米·米仔'])
  expect(next.disabled).toBe(true)
  fireEvent.keyDown(document.activeElement!, { key: 'ArrowLeft' })
  fireEvent.click(prev)
  expect(labels()).toEqual(['大肥鱼·鱼酱', '大肥鱼·鱼仔'])
  fireEvent.keyDown(prev, { key: 'Home' })
  expect(container.querySelector('[aria-pressed="true"]')?.textContent).toBe('小启 · Qivi')
  expect(choose).not.toHaveBeenCalled()
})

it('anchors narrow pages on the selected choice, suppresses swiped clicks and does not page on vertical touch', () => {
  let measure!: () => void
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: () => void) { measure = callback }
    observe() {}
    disconnect() {}
  })
  const choose = vi.fn()
  const { container } = render(<InkLookPicker selected="catGirl" busy={false} choose={choose}/>)
  const picker = screen.getByRole('group', { name: '选择形象' })
  let width = 360
  Object.defineProperty(picker, 'clientWidth', { get: () => width })
  act(() => measure())
  const labels = () => Array.from(container.querySelectorAll('.ink-look-copy strong'), button => button.textContent)
  const touch = (type: string, x: number, y: number) => fireEvent(container.querySelector('.ink-look-card')!,
    Object.assign(new Event(type, { bubbles: true }), { pointerId: 5, pointerType: 'touch', isPrimary: true, clientX: x, clientY: y }))
  const drag = (x: number, y: number, fingers = 1) => fireEvent.touchMove(container.querySelector('.ink-look-card')!,
    { cancelable: true, touches: Array.from({ length: fingers }, () => ({ clientX: x, clientY: y })) })
  expect(labels()).toEqual(['哈吉米·米酱'])
  expect(drag(40, 82)).toBe(true)
  touch('pointerdown', 100, 80)
  expect(drag(50, 5)).toBe(true)
  expect(drag(40, 82, 2)).toBe(true)
  touch('pointerup', 50, 5)
  expect(labels()).toEqual(['哈吉米·米酱'])
  touch('pointerdown', 100, 80)
  expect(drag(40, 82)).toBe(false)
  touch('pointerup', 40, 82)
  expect(labels()).toEqual(['哈吉米·米仔'])
  fireEvent.click(container.querySelector('.ink-look-card')!, { detail: 1 })
  expect(choose).not.toHaveBeenCalled()
  touch('pointerdown', 40, 80)
  touch('pointerup', 100, 80)
  expect(labels()).toEqual(['哈吉米·米酱'])
  width = 700
  act(() => measure())
  expect(labels()).toEqual(['哈吉米·米酱', '哈吉米·米仔'])
  touch('pointerdown', 40, 80)
  touch('pointerup', 42, 81)
  fireEvent.click(container.querySelectorAll('.ink-look-card')[1], { detail: 1 })
  expect(choose).toHaveBeenCalledExactlyOnceWith('catBoy')
})

it.each(inkLookIds)('shows a new incoming notice using the current %s skin and the same nickname', look => {
  const client = new QueryClient()
  function Listener({ identity }: { identity: InkIdentity }) {
    useInkNotifications('a', identity, false)
    return null
  }
  const draw = (identity: InkIdentity) => <QueryClientProvider client={client}><Listener identity={identity}/></QueryClientProvider>
  const state = render(draw(view('ink')))
  const at = new Date().toISOString()
  state.rerender(draw({ ...view(look, 2), inbox: { epoch: 3, received: 1, seen: 0 },
    lastDelivery: { at, kind: 'message', sequence: 1, body: '你好' } }))
  const foreground = vi.mocked(notify).mock.calls[0][1].foreground!
  expect(foreground).toMatchObject({ source: '阿蓝', avatar: look, body: '你好' })
  const { container } = render(<ForegroundNotice item={foreground} onOpen={vi.fn()} onDismiss={vi.fn()}/>)
  expect(container.querySelector('img')?.src).toContain('notice-' + look + '.webp')
})
