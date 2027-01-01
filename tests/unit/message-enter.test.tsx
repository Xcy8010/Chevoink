// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import ChatComposer from '@/features/messages/components/ChatComposer'
import { GuestPhoneComposer } from '@/features/studio/GuestPhoneComposer'
import { messageEnter } from '@/lib/message-enter'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function chat(initial = '', isSending = false) {
  const send = vi.fn()
  function Host() {
    const [value, setValue] = useState(initial)
    return <ChatComposer value={value} onChange={setValue} isSending={isSending} onSend={() => send(value)}/>
  }
  render(<Host/>)
  return { send, field: screen.getByRole<HTMLTextAreaElement>('textbox'), button: screen.getByRole('button', { name: '发送' }) }
}

it.each(['Android 15', 'iPhone', 'HarmonyOS', 'ChevoinkApp/1.0.20'])(
  'requires a button tap for multiline private messages on %s, regardless of screen width', async ua => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(ua)
    const { send, field, button } = chat('前后')
    expect(field.getAttribute('enterkeyhint')).toBe('enter')
    field.focus()
    field.setSelectionRange(1, 1)
    await userEvent.setup().keyboard('{Enter}')
    expect(field.value).toBe('前\n后')
    for (const extra of [{ isComposing: true }, { keyCode: 229 }, { ctrlKey: true }, { metaKey: true }]) {
      expect(fireEvent.keyDown(field, { key: 'Enter', ...extra })).toBe(true)
    }
    expect(send).not.toHaveBeenCalled()
    fireEvent.click(button)
    expect(send).toHaveBeenCalledExactlyOnceWith('前\n后')
  },
)

it('recognizes an iPad requesting desktop sites without changing its saved desktop shortcut', () => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Macintosh; Intel Mac OS X)')
  Object.defineProperty(navigator, 'maxTouchPoints', { configurable: true, value: 5 })
  try {
    const enter = messageEnter(true)
    expect(enter.hint).toBe('enter')
    expect(enter.sends(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true }))).toBe(false)
  } finally {
    Reflect.deleteProperty(navigator, 'maxTouchPoints')
  }
})

it('preserves desktop Enter in a narrow window without sending IME candidates or Shift+Enter', async () => {
  vi.stubGlobal('innerWidth', 390)
  const { send, field } = chat('第一行')
  fireEvent.keyDown(field, { key: 'Enter', isComposing: true })
  fireEvent.keyDown(field, { key: 'Enter', keyCode: 229 })
  field.focus()
  field.setSelectionRange(3, 3)
  await userEvent.setup().keyboard('{Shift>}{Enter}{/Shift}b')
  expect(send).not.toHaveBeenCalled()
  fireEvent.keyDown(field, { key: 'Enter' })
  expect(send).toHaveBeenCalledExactlyOnceWith('第一行\nb')
})

it.each([['   ', false], ['pending', true]] as const)('preserves the disabled private send action for "%s"', (text, pending) => {
  const { send, button, field } = chat(text, pending)
  fireEvent.keyDown(field, { key: 'Enter' })
  fireEvent.click(button)
  expect(send).not.toHaveBeenCalled()
})

it('respects modifier mode for desktop Ctrl+Enter and Cmd+Enter', () => {
  const policy = messageEnter(true)
  expect(policy.hint).toBe('enter')
  const sends = (extra: KeyboardEventInit) => policy.sends(new KeyboardEvent('keydown', { key: 'Enter', ...extra }))
  expect(sends({})).toBe(false)
  expect(sends({ ctrlKey: true })).toBe(true)
  expect(sends({ metaKey: true })).toBe(true)
  expect(sends({ shiftKey: true, ctrlKey: true })).toBe(false)
})

it('keeps guest phone drafts in place until the send button opens login', async () => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Android')
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  const login = vi.fn()
  function Guest() {
    const [draft, setDraft] = useState('访客')
    return <GuestPhoneComposer draft={draft} setDraft={setDraft} promptLogin={login} />
  }
  render(<Guest />)
  const field = screen.getByRole<HTMLTextAreaElement>('textbox')
  const user = userEvent.setup()
  expect(field.getAttribute('enterkeyhint')).toBe('enter')
  await user.click(field)
  await user.keyboard('{Enter}a')
  expect(field.value).toBe('访客\na')
  expect(login).not.toHaveBeenCalled()
  await user.click(screen.getByRole('button', { name: '发送' }))
  expect(login).toHaveBeenCalledTimes(1)
})
