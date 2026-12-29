// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ReasoningSlider } from '../../src/features/studio/agent/components/ReasoningSlider'
import { WorkConversationRestore } from '../../src/features/studio/components/WorkConversationRestore'

afterEach(cleanup)
it('uses one compact effort label without repeating the selected model, preserving actual effort values', () => {
  const change = vi.fn()
  render(<ReasoningSlider efforts={['low', 'high', 'max']} value="high" modelLabel="极速" onChange={change} />)
  expect(screen.queryByText('极速')).toBeNull()
  expect(screen.getByText('推理强度')).toBeTruthy()
  const slider = screen.getByRole('slider')
  expect(slider.getAttribute('aria-valuetext')).toBe('高 · 极速')
  fireEvent.change(slider, { target: { value: '2' } })
  expect(change).toHaveBeenCalledWith('max')
})
it('provides the explicit restore action, latest message and an ellipsis container', () => {
  const expand = vi.fn()
  render(<WorkConversationRestore onExpand={expand} recentMessage="第十二章已保存" />)
  const button = screen.getByRole('button', { name: '点击展开Agent会话区域：第十二章已保存' })
  expect(button.querySelector('svg')).toBeTruthy()
  expect(screen.queryByText(/最近一条/)).toBeNull()
  expect(button.querySelector('.truncate')?.textContent).toContain('第十二章已保存')
  fireEvent.click(button)
  expect(expand).toHaveBeenCalledOnce()
})

it('moves the phone thumb continuously within an effort without reannouncing that level or committing early', () => {
  const commit = vi.fn(), preview = vi.fn()
  render(<ReasoningSlider efforts={['none', 'low', 'medium', 'high', 'max']} value="none" modelLabel="test" onChange={commit} onPreview={preview} touch />)
  const slider = screen.getByRole('slider')
  const track = slider.parentElement!
  const thumb = track.querySelector('.reasoning-thumb')!
  vi.spyOn(slider, 'getBoundingClientRect').mockReturnValue(DOMRect.fromRect({ x: 100, width: 200 }))
  vi.spyOn(thumb, 'getBoundingClientRect').mockReturnValue(DOMRect.fromRect({ x: 113, width: 28 }))
  Object.defineProperty(slider, 'setPointerCapture', { value: vi.fn() })
  const touch = (type: string, clientX: number) => {
    const event = new MouseEvent(type, { bubbles: true, button: 0, clientX })
    Object.defineProperties(event, { pointerId: { value: 1 }, pointerType: { value: 'touch' } })
    fireEvent(slider, event)
  }
  touch('pointerdown', 127)
  const count = preview.mock.calls.length
  touch('pointermove', 132)
  expect(Number(track.style.getPropertyValue('--reasoning-position'))).toBeCloseTo(5 / 146, 3)
  touch('pointermove', 140)
  expect(Number(track.style.getPropertyValue('--reasoning-position'))).toBeCloseTo(13 / 146, 3)
  expect(preview).toHaveBeenCalledTimes(count)
  expect(commit).not.toHaveBeenCalled()
  touch('pointermove', 165)
  expect(preview).toHaveBeenLastCalledWith('low')
  touch('pointerup', 165)
  expect(commit).toHaveBeenCalledExactlyOnceWith('low')
  // Original mobile track-origin drags are also immediate (onPreview marks
  // the gesture onThumb); cancellation returns to the selected level.
  touch('pointerdown', 200)
  expect(Number(track.style.getPropertyValue('--reasoning-position'))).toBeCloseTo(73 / 146, 3)
  touch('pointermove', 215)
  expect(Number(track.style.getPropertyValue('--reasoning-position'))).toBeCloseTo(88 / 146, 3)
  touch('pointercancel', 215)
  expect(commit).toHaveBeenCalledTimes(1)
})