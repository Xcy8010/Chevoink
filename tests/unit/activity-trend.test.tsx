// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import ActivityTrend from '../../src/features/account/ActivityTrend'

afterEach(cleanup)

it('merges labels, fills gaps and excludes other kinds and dates', () => {
  const changeRange = vi.fn()
  render(
    <ActivityTrend
      changeRange={changeRange}
      kind="message"
      days={7}
      end="2026-12-04"
      rows={[
        { kind: 'message', date: '2026-12-04', label: '标准', calls: 3 },
        { kind: 'message', date: '2026-12-04', label: '标准', calls: 2 },
        { kind: 'message', date: '2026-11-27', label: '性能', calls: 11 },
        { kind: 'tool', date: '2026-12-04', label: '生图', calls: 20 },
      ]}
    />,
  )
  const slider = screen.getByRole('slider')
  expect(slider.getAttribute('aria-valuetext')).toBe('2026-11-28 标准 0')
  fireEvent.change(slider, { target: { value: '6' } })
  expect(slider.getAttribute('aria-valuetext')).toBe('2026-12-04 标准 5')
  fireEvent.click(screen.getByRole('button', { name: '消息 30 天' }))
  expect(changeRange).toHaveBeenCalledWith(30)
})

it('does not invent trend points when no activity exists', () => {
  render(<ActivityTrend changeRange={vi.fn()} kind="tool" days={7} end="2026-12-04" rows={[]} />)
  expect(screen.getByText('此期间暂无记录')).toBeTruthy()
  expect(screen.queryByRole('slider')).toBeNull()
})
