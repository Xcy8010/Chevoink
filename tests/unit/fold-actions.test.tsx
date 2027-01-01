// @vitest-environment jsdom
import { useState } from 'react'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { FoldAction, FoldActions } from '@/features/studio/mobile/FoldActions'
import { FoldStatus } from '@/components/layout/FoldStatus'
import type { DeviceStatus } from '@/components/layout/use-device-status'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function Draft() {
  const [text, set] = useState('')
  return <input aria-label="草稿" value={text} onChange={event => set(event.target.value)} />
}

function Panes({ rail, writing = false }: { rail: boolean; writing?: boolean }) {
  return <>
    <section data-page="assistant">
      <FoldActions page="assistant" enabled={rail} active={!writing}>
        <header><FoldAction page="assistant">
          <button>Agent</button>
          <button>历史任务</button>
          <button>新建任务</button>
        </FoldAction></header>
        <Draft />
      </FoldActions>
    </section>
    <section data-page="editor">
      <FoldActions page="editor" enabled={rail} active={writing}>
        <header><FoldAction page="editor"><button>作品操作</button></FoldAction></header>
        <div><FoldAction page="editor"><div className="relative"><button>更多操作</button></div></FoldAction></div>
      </FoldActions>
    </section>
  </>
}

it('keeps each tool group inside its owning swipe pane and the focused draft in place', () => {
  const page = render(<Panes rail={false} />)
  const input = screen.getByLabelText('草稿')
  input.focus()
  fireEvent.change(input, { target: { value: '半封信' } })
  expect(screen.getByText('历史任务').parentElement?.tagName).toBe('HEADER')
  page.rerender(<Panes rail />)
  const work = screen.getByText('历史任务').closest('.fold-studio-actions')!
  const editor = screen.getByText('更多操作').closest('.fold-studio-actions')!
  expect(work.parentElement?.dataset.page).toBe('assistant')
  expect(editor.parentElement?.dataset.page).toBe('editor')
  expect(work.querySelectorAll('button')).toHaveLength(3)
  expect(editor.querySelectorAll('button')).toHaveLength(2)
  expect(screen.getByText('作品操作').closest('.fold-studio-actions')).toBe(editor)
  page.rerender(<Panes rail writing />)
  expect(screen.getByText('历史任务').closest('.fold-studio-actions')).toBe(work)
  expect(screen.getByText('更多操作').closest('.fold-studio-actions')).toBe(editor)
  page.rerender(<Panes rail={false} />)
  expect(screen.queryAllByLabelText('当前页面工具')).toHaveLength(0)
  expect(screen.getByText('作品操作').parentElement?.tagName).toBe('HEADER')
  expect(document.activeElement).toBe(input)
  expect(screen.getByDisplayValue('半封信')).toBe(input)
})

it('collapses only crowded controls, closes on Escape, outside press or tab change, and responds to inset changes', () => {
  let space = 104
  const observers: Array<() => void> = []
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: () => void) { observers.push(callback) }
    observe() {}
    disconnect() {}
  })
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
    if (this.classList.contains('fold-action-space')) return space
    return this.querySelectorAll('button').length * 44 + (this.parentElement?.hasAttribute('data-short') ? 10 : 0)
  })
  const page = render(<Panes rail />)
  // The portal fills the list after the host ref is attached.
  act(() => observers.forEach(notify => notify()))
  const work = screen.getByText('Agent').closest<HTMLElement>('.fold-studio-actions')!
  const trigger = within(work).getByLabelText('页面工具')
  const list = work.querySelector('.fold-action-list')!
  expect(list.hasAttribute('inert')).toBe(true)
  expect(screen.getAllByLabelText('页面工具')).toHaveLength(1)
  fireEvent.click(trigger)
  expect(list.hasAttribute('inert')).toBe(false)
  fireEvent.keyDown(document, { key: 'Escape' })
  expect(document.activeElement).toBe(trigger)
  expect(list.hasAttribute('inert')).toBe(true)
  fireEvent.click(trigger)
  fireEvent.pointerDown(document.body)
  expect(trigger.getAttribute('aria-expanded')).toBe('false')
  fireEvent.click(trigger)
  page.rerender(<Panes rail writing />)
  expect(list.hasAttribute('inert')).toBe(true)
  space = 250
  act(() => observers.forEach(notify => notify()))
  expect(screen.queryByLabelText('页面工具')).toBeNull()
  expect(list.hasAttribute('inert')).toBe(false)
})

const sample: DeviceStatus = {
  active: true, fold: true, statusBarHidden: true, batteryLevel: 42,
  transport: 'wifi', charging: false, wifiLevel: 2, cellularLevel: 3,
}

function install(plugin: object) {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Android ChevoinkApp/1.0.0')
  vi.stubGlobal('Capacitor', { Plugins: { ImmersiveMode: plugin } })
}

it('renders real radio and battery readings only once native top-bar ownership is acknowledged', async () => {
  let notify!: (info: DeviceStatus) => void
  const remove = vi.fn(async () => {})
  const toggle = vi.fn(async () => ({ ...sample, statusBarHidden: false }))
  install({
    setFoldStatus: toggle,
    addListener: (_: string, callback: typeof notify) => { notify = callback; return { remove } },
  })
  const view = render(<FoldStatus />)
  await act(async () => {})
  expect(screen.queryByLabelText('设备状态')).toBeNull()
  act(() => notify(sample))
  const group = screen.getByLabelText('设备状态')
  expect(group.firstElementChild?.tagName).toBe('TIME')
  expect(group.querySelector('time')?.dateTime).toMatch(/^\d{2}:\d{2}$/)
  expect(screen.getByRole('img').getAttribute('aria-label')).toBe('Wi-Fi，蜂窝信号 3 格，电量 42%')
  expect(group.querySelectorAll('circle')).toHaveLength(4)
  expect(group.querySelectorAll('circle[opacity="1"]')).toHaveLength(3)
  expect(group.querySelector('[pathLength]')?.getAttribute('stroke-dasharray')).toBe('42 100')
  act(() => notify({ ...sample, cellularLevel: null, batteryLevel: 200, transport: 'offline' }))
  expect(screen.getByRole('img').getAttribute('aria-label')).toBe('无网络，电量未知')
  expect(group.querySelectorAll('circle,[pathLength]')).toHaveLength(0)
  act(() => notify({ ...sample, fold: false }))
  expect(screen.queryByLabelText('设备状态')).toBeNull()
  view.unmount()
  expect(remove).toHaveBeenCalledOnce()
  expect(toggle).toHaveBeenLastCalledWith({ enabled: false })
})

it('does not request immersive status on a failed or obsolete listener subscription', async () => {
  const toggle = vi.fn()
  const remove = vi.fn(async () => {})
  install({ setFoldStatus: toggle, addListener: () => { throw Error('unavailable') } })
  const first = render(<FoldStatus />)
  await act(async () => {})
  first.unmount()
  let resolve!: (value: { remove: typeof remove }) => void
  install({ setFoldStatus: toggle, addListener: () => new Promise(done => { resolve = done }) })
  const second = render(<FoldStatus />)
  second.unmount()
  await act(async () => resolve({ remove }))
  expect(remove).toHaveBeenCalledOnce()
  expect(toggle).not.toHaveBeenCalled()
})

it('recovers the ring once on foreground entry, ignores stale replies and cancels queued work on exit', async () => {
  let frame!: FrameRequestCallback
  const schedule = vi.fn((fn: FrameRequestCallback) => { frame = fn; return 19 })
  const cancel = vi.fn()
  vi.stubGlobal('requestAnimationFrame', schedule)
  vi.stubGlobal('cancelAnimationFrame', cancel)
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
  let notify!: (value: DeviceStatus) => void
  const subscribe = vi.fn((_: string, callback: typeof notify) => {
    notify = callback
    return { remove: async () => {} }
  })
  const toggle = vi.fn(async (_: { enabled: boolean }) => sample)
  install({ setFoldStatus: toggle, addListener: subscribe })
  const view = render(<FoldStatus />)
  await act(async () => {})
  expect(screen.getByLabelText('设备状态')).toBeTruthy()
  hidden.mockReturnValue(true)
  act(() => notify({ ...sample, active: false, statusBarHidden: false }))
  document.dispatchEvent(new Event('visibilitychange'))
  expect(schedule).not.toHaveBeenCalled()
  expect(screen.queryByLabelText('设备状态')).toBeNull()
  hidden.mockReturnValue(false)
  document.dispatchEvent(new Event('visibilitychange'))
  window.dispatchEvent(new Event('pageshow'))
  window.dispatchEvent(new Event('focus'))
  expect(schedule).toHaveBeenCalledOnce()
  await act(async () => frame(20))
  expect(toggle).toHaveBeenCalledTimes(2)
  expect(subscribe).toHaveBeenCalledOnce()
  expect(screen.getByLabelText('设备状态')).toBeTruthy()
  window.dispatchEvent(new Event('focus'))
  await act(async () => {
    frame(40)
    notify({ ...sample, statusBarHidden: false })
  })
  expect(screen.queryByLabelText('设备状态')).toBeNull()
  window.dispatchEvent(new Event('focus'))
  view.unmount()
  expect(cancel).toHaveBeenCalledWith(19)
  frame(60)
  window.dispatchEvent(new Event('focus'))
  expect(toggle).toHaveBeenCalledTimes(4)
  expect(toggle).toHaveBeenLastCalledWith({ enabled: false })
})

it('treats native events as newer than a delayed enable acknowledgement', async () => {
  let notify!: (info: DeviceStatus) => void
  let resolve!: (info: DeviceStatus) => void
  install({
    addListener: (_: string, callback: typeof notify) => {
      notify = callback
      return { remove: async () => {} }
    },
    setFoldStatus: ({ enabled }: { enabled: boolean }) => enabled
      ? new Promise(done => { resolve = done }) : Promise.resolve(sample),
  })
  render(<FoldStatus />)
  await act(async () => {})
  act(() => notify({ ...sample, statusBarHidden: false }))
  await act(async () => resolve(sample))
  expect(screen.queryByLabelText('设备状态')).toBeNull()
})
