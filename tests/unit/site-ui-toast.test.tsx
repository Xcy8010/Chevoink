// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useLayoutEffect } from 'react'
import { ToastProvider } from '../../src/components/ui/Toast'
import { useToast } from '../../src/components/ui/toast-context'

function Example() {
  const toast = useToast()
  return <button onClick={() => {
    toast.success('已保存')
    toast.error('保存失败')
    toast.info('正在同步')
  }}>显示提示</button>
}

afterEach(cleanup)

it('uses one neutral background and reserves status colors for the icons', () => {
  render(<ToastProvider><Example /></ToastProvider>)
  fireEvent.click(screen.getByRole('button'))
  const messages = screen.getAllByRole('status')
  expect(messages.map(item => item.textContent)).toEqual(['已保存', '保存失败', '正在同步'])
  expect(new Set(messages.map(item => item.className)).size).toBe(1)
  expect(messages[0].className).toContain('bg-[var(--studio-card-bg)]')
  expect(messages[0].querySelector('svg')?.getAttribute('class')).toContain('--color-success')
  expect(messages[1].querySelector('svg')?.getAttribute('class')).toContain('--color-error')
})

it('does not create an empty modal popover, and keeps shadow toasts pass-through except actionable controls', () => {
  vi.useFakeTimers()
  const host = document.createElement('div')
  document.body.append(host)
  const shadow = host.attachShadow({ mode: 'open' })
  const dialog = document.createElement('dialog')
  shadow.append(dialog)
  const show = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'showPopover')
  const hide = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'hidePopover')
  const shown = vi.fn()
  const hidden = vi.fn()
  Object.defineProperty(HTMLElement.prototype, 'showPopover', { configurable: true, value: shown })
  Object.defineProperty(HTMLElement.prototype, 'hidePopover', { configurable: true, value: hidden })
  const action = vi.fn()
  function Example() {
    const toast = useToast()
    useLayoutEffect(() => toast.registerDialog?.(dialog), [toast.registerDialog])
    return <>
      <button onClick={() => toast.error('模拟失败')}>普通提示</button>
      <button onClick={() => toast.pinSuccess('模拟操作', <button onClick={action}>执行</button>)}>操作提示</button>
    </>
  }
  try {
    const ui = render(<ToastProvider><Example/></ToastProvider>)
    expect(shadow.querySelector('[popover]')).toBeNull()
    expect(shown).not.toHaveBeenCalled()
    fireEvent.click(screen.getByText('普通提示'))
    const viewport = shadow.querySelector<HTMLElement>('[popover]')!
    expect(viewport.style.pointerEvents).toBe('none')
    expect(viewport.style.position).toBe('fixed')
    expect(viewport.querySelector<HTMLElement>('[role=status]')?.style.pointerEvents).toBe('none')
    expect(shown).toHaveBeenCalledTimes(1)
    act(() => vi.advanceTimersByTime(3100))
    expect(shadow.querySelector('[popover]')).toBeNull()
    fireEvent.click(screen.getByText('操作提示'))
    const row = shadow.querySelector<HTMLElement>('[role=status]')!
    expect(row.style.pointerEvents).toBe('auto')
    fireEvent.click(Array.from(row.querySelectorAll('button')).find(button=>button.textContent==='执行')!)
    expect(action).toHaveBeenCalledOnce()
    fireEvent.click(row.querySelector('[aria-label="关闭提示"]')!)
    expect(shadow.querySelector('[popover]')).toBeNull()
    ui.unmount()
  } finally {
    host.remove()
    if (show) Object.defineProperty(HTMLElement.prototype, 'showPopover', show)
    else Reflect.deleteProperty(HTMLElement.prototype, 'showPopover')
    if (hide) Object.defineProperty(HTMLElement.prototype, 'hidePopover', hide)
    else Reflect.deleteProperty(HTMLElement.prototype, 'hidePopover')
    vi.useRealTimers()
  }
})
