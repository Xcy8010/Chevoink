// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createPortal } from 'react-dom'
import { afterEach, expect, it, vi } from 'vitest'
import AdminTextInput from '../../src/features/admin/components/AdminTextInput'

afterEach(cleanup)

it('preserves external labels and forwards the native input attributes', async () => {
  const user = userEvent.setup()
  const onChange = vi.fn()
  render(
    <label>
      联系邮箱
      <AdminTextInput type="email" name="email" autoComplete="email" maxLength={4} onChange={onChange} />
    </label>,
  )
  const input = screen.getByRole('textbox', { name: '联系邮箱' }) as HTMLInputElement
  expect(input.parentElement?.tagName).toBe('SPAN')
  expect(input.autocomplete).toBe('email')
  expect(input.name).toBe('email')
  await user.click(screen.getByText('联系邮箱'))
  expect(document.activeElement).toBe(input)
  await user.type(input, 'test-more')
  expect(input.value).toBe('test')
  expect(onChange).toHaveBeenCalledTimes(4)
})

it('retains keyboard submission and a separate trailing action for a compound search', async () => {
  const user = userEvent.setup()
  const submit = vi.fn()
  const clear = vi.fn()
  render(
    <form className="admin-workspace" onSubmit={event => { event.preventDefault(); submit() }}>
      <AdminTextInput aria-label="搜索订单" type="search" name="order" leading={<span aria-hidden="true">⌕</span>}
        trailing={<button type="button" onClick={clear}>清除搜索</button>} />
      <button type="submit">搜索</button>
    </form>,
  )
  const input = screen.getByRole('searchbox', { name: '搜索订单' })
  await user.tab()
  expect(document.activeElement).toBe(input)
  await user.keyboard('订单{Enter}')
  expect(submit).toHaveBeenCalledOnce()
  await user.tab()
  expect(document.activeElement).toBe(screen.getByRole('button', { name: '清除搜索' }))
  await user.keyboard('{Enter}')
  expect(clear).toHaveBeenCalledOnce()
  expect(submit).toHaveBeenCalledOnce()
})

it('keeps label clicks, focus order and disabled fields working inside a portal', async () => {
  const user = userEvent.setup()
  render(createPortal(
    <section className="admin-portal" role="dialog" aria-label="订单筛选">
      <AdminTextInput wrapperAs="label" type="search" aria-label="搜索订单" leading={<span data-testid="search-icon" aria-hidden="true">⌕</span>} />
      <AdminTextInput disabled aria-label="只读信息" />
      <select aria-label="状态筛选"><option>全部</option></select>
      <textarea aria-label="处理备注" />
    </section>,
    document.body,
  ))
  await user.click(screen.getByTestId('search-icon'))
  expect(document.activeElement).toBe(screen.getByRole('searchbox', { name: '搜索订单' }))
  await user.tab()
  expect(document.activeElement).toBe(screen.getByRole('combobox', { name: '状态筛选' }))
  await user.tab()
  expect(document.activeElement).toBe(screen.getByRole('textbox', { name: '处理备注' }))
})
