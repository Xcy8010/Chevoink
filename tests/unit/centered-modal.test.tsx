// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useRef, useState } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import Modal from '@/components/ui/Modal'
import { mockAnimationSupport, mockNativeDialog } from '../helpers/test-native-dialog'

function Fixture() {
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  return <>
    <button ref={trigger} type="button" onClick={() => setOpen(true)}>打开</button>
    <Modal open={open} aria-label="编辑" returnFocus={trigger} initialFocus="#test-dialog-title">
      <h2 id="test-dialog-title" tabIndex={-1}>编辑</h2>
      <button type="button" onClick={() => setOpen(false)}>关闭</button>
    </Modal>
  </>
}

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

it.each([false, true])('honors reduced motion %s and restores focus', reduced => {
  vi.useFakeTimers()
  const restoreDialog = mockNativeDialog()
  const restoreAnimation = mockAnimationSupport()
  if (reduced) document.documentElement.dataset.studioReducedMotion = 'true'
  try {
    const view = render(<Fixture />)
    const trigger = screen.getByRole('button', { name: '打开' })
    fireEvent.click(trigger)
    const dialog = screen.getByRole('dialog', { name: '编辑' })
    expect(dialog.classList.contains('centered-modal')).toBe(true)
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: '编辑' }))

    fireEvent.click(screen.getByRole('button', { name: '关闭' }))
    expect(screen.queryByRole('dialog', { name: '编辑' })).toBeNull()
    if (!reduced) {
      expect(dialog.getAttribute('data-phase')).toBe('closing')
      expect(dialog.hasAttribute('inert')).toBe(true)
      expect(dialog.hasAttribute('open')).toBe(true)
      act(() => vi.advanceTimersByTime(150))
    }
    expect(view.container.contains(dialog)).toBe(false)
    expect(document.activeElement).toBe(trigger)
    fireEvent.click(trigger)
    expect(screen.getByRole('dialog', { name: '编辑' }).getAttribute('data-phase')).toBe('open')
    view.unmount()
  } finally {
    delete document.documentElement.dataset.studioReducedMotion
    restoreAnimation()
    restoreDialog()
  }
})
