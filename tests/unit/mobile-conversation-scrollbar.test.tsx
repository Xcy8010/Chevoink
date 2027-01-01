// @vitest-environment jsdom
import { useRef } from 'react'
import { cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import MobileConversationScrollbar from '@/features/studio/agent/components/MobileConversationScrollbar'

function Conversation() {
  const scrollRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const footerRef = useRef<HTMLDivElement>(null)
  return <>
    <div ref={scrollRef}><div ref={contentRef} /></div>
    <div ref={footerRef}>
      <div data-pocket-composer=""><div data-agent-composer-editor="" /></div>
      <button>回到最新消息</button>
    </div>
    <MobileConversationScrollbar {...{ scrollRef, contentRef, footerRef }} />
  </>
}

function pointer(target: Element, type: string) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'isPrimary', { value: true })
  target.dispatchEvent(event)
  return event
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it.each(['pointercancel', 'pointerup'])('suppresses the thumb before focus, then releases on %s outside the input', type => {
  const { container } = render(<Conversation />)
  const thumb = container.querySelector('.agent-mobile-scroll-thumb')!
  const editor = container.querySelector('[data-agent-composer-editor]')!
  const press = pointer(editor, 'pointerdown')
  expect(press.defaultPrevented).toBe(false)
  expect(thumb.hasAttribute('data-pressed')).toBe(true)
  vi.advanceTimersByTime(450)
  expect(thumb.hasAttribute('data-pressed')).toBe(true)
  pointer(document.body, type)
  vi.advanceTimersByTime(25)
  expect(thumb.hasAttribute('data-pressed')).toBe(false)
})

it('ignores the return button and preserves a repeated press across a pending release', () => {
  const { container, unmount } = render(<Conversation />)
  const thumb = container.querySelector('.agent-mobile-scroll-thumb')!
  const editor = container.querySelector('[data-agent-composer-editor]')!
  pointer(container.querySelector('button')!, 'pointerdown')
  expect(thumb.hasAttribute('data-pressed')).toBe(false)
  pointer(editor, 'pointerdown')
  pointer(editor, 'pointerup')
  pointer(editor, 'pointerdown')
  vi.advanceTimersByTime(25)
  expect(thumb.hasAttribute('data-pressed')).toBe(true)
  window.dispatchEvent(new Event('blur'))
  vi.advanceTimersByTime(25)
  expect(thumb.hasAttribute('data-pressed')).toBe(false)
  unmount()
  pointer(editor, 'pointerdown')
  expect(thumb.hasAttribute('data-pressed')).toBe(false)
})
