// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, expect, it, vi } from 'vitest'
import GuestStudio from '@/features/studio/GuestStudio'

const openGuestStudio = () => render(<MemoryRouter initialEntries={['/studio']}><GuestStudio /></MemoryRouter>)

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  localStorage.removeItem('chevoink:guest-studio:introduction')
})

it('keeps the writing assistant identity on the guest landing page, in the reply and on reload', () => {
  vi.useFakeTimers().setSystemTime(new Date(2026, 11, 28, 11))
  const first = openGuestStudio()
  expect(screen.getByRole('heading', { name: '墨域写作助手 · 中午好！有什么新想法？' })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '墨域写作助手能帮我做什么？' }))
  expect(screen.getByRole('status', { name: '墨域写作助手正在思考' })).toBeTruthy()
  first.unmount()

  openGuestStudio()
  const thread = screen.getByRole('log')
  expect(thread.textContent).toContain('我是墨域写作助手')
  expect(within(thread).getAllByRole('heading').map(node => node.textContent))
    .toEqual(['构思大纲', '梳理人物和线索', '起草和改稿', '核对前后文'])
  expect(document.body.textContent).not.toContain('小墨')
})

it('keeps Enter in the guest draft on a wide mobile layout', () => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Linux; Android 15)')
  openGuestStudio()
  const field = screen.getByRole('textbox', { name: 'Agent 提示词' })
  expect(field.getAttribute('enterkeyhint')).toBe('enter')
  fireEvent.change(field, { target: { value: '写到这里' } })
  expect(fireEvent.keyDown(field, { key: 'Enter' })).toBe(true)
  expect(fireEvent.keyDown(field, { key: 'Enter', ctrlKey: true })).toBe(true)
  expect(screen.queryByText('登录后使用墨域写作助手')).toBeNull()
})

it('identifies the same writing assistant at the sign-in prompt', () => {
  // jsdom lacks the native modal methods. Keep the shim local to this test.
  const proto = HTMLDialogElement.prototype
  const methods = ['showModal', 'close'] as const
  const missing = methods.filter(key => !proto[key])
  for (const key of missing) {
    Object.defineProperty(proto, key, {
      configurable: true,
      value(this: HTMLDialogElement) { this.open = key === 'showModal' },
    })
  }
  try {
    openGuestStudio()
    fireEvent.click(screen.getByRole('button', { name: '发送' }))
    expect(screen.getByText('登录后使用墨域写作助手')).toBeTruthy()
    expect(document.body.textContent).not.toContain('小墨')
  } finally {
    cleanup()
    for (const key of missing) Reflect.deleteProperty(proto, key)
  }
})
