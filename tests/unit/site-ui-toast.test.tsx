// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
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
