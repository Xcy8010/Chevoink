// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import userEvent from '@testing-library/user-event'
import { ComposerDial } from '@/features/studio/agent/components/ComposerMotion'
import { AgentMobileModelSheet } from '../../src/features/studio/agent/components/AgentMobileModelSheet'

const originalShow = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, 'showModal')
const originalClose = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, 'close')
beforeEach(() => {
  vi.stubGlobal('innerWidth', 320)
  vi.stubGlobal('matchMedia', (query: string) => {
    const width = /\(max-width:\s*(\d+)px\)/u.exec(query)
    return { matches: !!width && window.innerWidth <= Number(width[1]), addEventListener: vi.fn(), removeEventListener: vi.fn() }
  })
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value: function (this: HTMLDialogElement) { this.setAttribute('open', '') } })
  Object.defineProperty(HTMLDialogElement.prototype, 'close', { configurable: true, value: function (this: HTMLDialogElement) { this.removeAttribute('open') } })
})
afterEach(() => {
  cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals()
  if (originalShow) Object.defineProperty(HTMLDialogElement.prototype, 'showModal', originalShow)
  else Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal')
  if (originalClose) Object.defineProperty(HTMLDialogElement.prototype, 'close', originalClose)
  else Reflect.deleteProperty(HTMLDialogElement.prototype, 'close')
})

function setup() {
  const callbacks = { onTier: vi.fn(), onCustom: vi.fn(), onReasoning: vi.fn(), onSettings: vi.fn(), onClose: vi.fn() }
  const view = render(<AgentMobileModelSheet {...callbacks} modelOptions={[
    { tier: 'speed', label: '极速', available: true, multiplier: 1, selectedByDefault: true, reasoningEfforts: ['low', 'high'], defaultReasoningEffort: 'high', visionEnabled: true },
    { tier: 'standard', label: '标准', available: true, multiplier: 2, selectedByDefault: false, reasoningEfforts: ['low', 'high'], defaultReasoningEffort: 'high', visionEnabled: false },
    { tier: 'basic', label: '不可用', available: false, multiplier: 0, selectedByDefault: false, reasoningEfforts: ['low', 'high'], defaultReasoningEffort: 'high', visionEnabled: false },
  ]} customModels={[]} customModelId={null} modelTier="speed" activeModelLabel="极速" activeReasoningEffort="high" activeReasoningEfforts={['low', 'high']} />)
  return { ...callbacks, ...view }
}

it('exposes selected model/effort and real callbacks with a single modal surface', () => {
  const view = setup()
  expect(screen.getAllByRole('dialog')).toHaveLength(1)
  expect(screen.getByRole('button', { name: /极速\s*1x/ }).getAttribute('aria-pressed')).toBe('true')
  expect(screen.queryByText('不可用')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: /标准\s*2x/ }))
  expect(view.onTier).toHaveBeenCalledWith('standard')
  expect(screen.queryByRole('slider')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '查看极速模型详情' }))
  fireEvent.click(screen.getByRole('button', { name: '编辑极速思考模式' }))
  fireEvent.click(screen.getByRole('button', { name: '设置极速思考强度为低' }))
  expect(view.onReasoning).toHaveBeenCalledWith('low')
  fireEvent.click(screen.getByRole('button', { name: '完成' }))
  expect(view.onClose).toHaveBeenCalledOnce()
})

it('uses the desktop effects and drag behavior, committing once at release and dropping a cancelled gesture', async () => {
  const view = { onReasoning: vi.fn() }
  render(<ComposerDial place="center" closing={false} efforts={['low','high']} value="high" label="极速" onChoose={view.onReasoning} onList={vi.fn()} onClose={vi.fn()} />)
  const slider = screen.getByRole('slider', { name: '调整当前模型推理强度' })
  const track = slider.parentElement!
  const thumb = track.querySelector('.reasoning-thumb')!
  vi.spyOn(slider, 'getBoundingClientRect').mockReturnValue(DOMRect.fromRect({ x: 100, width: 200 }))
  vi.spyOn(thumb, 'getBoundingClientRect').mockReturnValue(DOMRect.fromRect({ x: 273, width: 28 }))
  Object.defineProperty(slider, 'setPointerCapture', { value: vi.fn() })
  const touch = (type: string, clientX: number) => {
    const event = new MouseEvent(type, { bubbles: true, button: 0, clientX })
    Object.defineProperties(event, { pointerId: { value: 1 }, pointerType: { value: 'touch' } })
    fireEvent(slider, event)
  }
  expect(track.querySelectorAll('.reasoning-max-particle')).toHaveLength(14)
  expect(track.querySelector('canvas')).toBeTruthy()
  touch('pointerdown', 287)
  touch('pointermove', 183)
  await waitFor(() => expect(Number(track.style.getPropertyValue('--reasoning-position'))).toBeCloseTo((183 - 127) / 146, 3))
  expect(screen.getByRole('button', { name: '选择模型' }).querySelector('.ink-strength')?.textContent === '低').toBeTruthy()
  expect(view.onReasoning).not.toHaveBeenCalled()
  touch('pointercancel', 183)
  expect(screen.getByRole('button', { name: '选择模型' }).querySelector('.ink-strength')?.textContent === '高').toBeTruthy()
  expect(track.querySelector('.reasoning-max-burst')).toBeTruthy()
  expect(view.onReasoning).not.toHaveBeenCalled()
  touch('pointerdown', 287)
  touch('pointermove', 113)
  touch('pointerup', 113)
  touch('lostpointercapture', 113)
  expect(view.onReasoning).toHaveBeenCalledExactlyOnceWith('low')
})

it('locks background scrolling and restores it and focus when closed', () => {
  const trigger = document.createElement('button')
  document.body.append(trigger)
  trigger.focus()
  const view = setup()
  expect(document.body.style.overflow).toBe('hidden')
  expect(screen.getByRole('dialog').style.maxHeight).toBe(`${window.innerHeight - 4}px`)
  view.unmount()
  expect(document.body.style.overflow).toBe('')
  expect(document.activeElement).toBe(trigger)
  trigger.remove()
})

it('closes the pocket sheet once when window and visual viewport both transition to desktop', () => {
  const viewport = Object.assign(new EventTarget(), { height: window.innerHeight, offsetTop: 0 })
  vi.stubGlobal('visualViewport', viewport)
  const view = setup()
  expect(view.onClose).not.toHaveBeenCalled()
  vi.stubGlobal('innerWidth', 1280)
  window.dispatchEvent(new Event('resize'))
  viewport.dispatchEvent(new Event('resize'))
  viewport.dispatchEvent(new Event('scroll'))
  expect(view.onClose).toHaveBeenCalledOnce()
})

it('shows whole-card details at narrow width and selects with one touch tap without intercepting thinking', async () => {
  const user = userEvent.setup()
  const onTier = vi.fn(), onReasoning = vi.fn()
  render(<AgentMobileModelSheet modelOptions={[{ tier: 'speed', label: '极速', available: true, multiplier: 0.125, baseMultiplier: 1.5,
    selectedByDefault: true, reasoningEfforts: ['low', 'high'], defaultReasoningEffort: 'high', visionEnabled: true,
    activity: { name: '晚间优惠', revision: 1, timezone: 'Asia/Shanghai', asOf: '2026-11-06T12:00:00Z', nextSwitchAt: null, rules: [] } }]}
    customModels={[{ id: 'mine', displayName: '我的模型', enabled: true, provider: 'owned', modelName: 'owned-model', baseUrl: 'https://owned.invalid/v1', apiKeyConfigured: true, reasoningEfforts: ['low', 'high'], defaultReasoningEffort: 'high', visionEnabled: false, contextWindowTokens: null, createdAt: '', updatedAt: '' }]} customModelId={null} modelTier="speed" activeModelLabel="极速"
    activeReasoningEffort="high" activeReasoningEfforts={['low', 'high']} onTier={onTier} onCustom={vi.fn()} onReasoning={onReasoning} onSettings={vi.fn()} onClose={vi.fn()} />)
  const row = screen.getByRole('button', { name: /极速.*晚间优惠.*0.125x/ })
  expect(row.querySelector('s')).toBeNull()
  expect(screen.queryByLabelText('极速价格与能力详情')).toBeNull()
  await user.hover(row)
  expect(screen.queryByRole('dialog', { name: '极速模型详情' })).toBeNull()
  await user.click(screen.getByRole('button', { name: '查看极速模型详情' }))
  expect(screen.getByRole('dialog', { name: '极速模型详情' }).closest('dialog')).toBe(screen.getByRole('dialog', { name: '选择模型' }))
  expect(screen.getByRole('dialog', { name: '极速模型详情' }).textContent).toMatch(/思考强度\s*高/)
  expect(screen.getByRole('dialog', { name: '极速模型详情' }).textContent).not.toContain('图片输入')
  expect(screen.getByRole('dialog', { name: '极速模型详情' }).textContent).not.toContain('基础价格')
  expect(screen.getByRole('dialog', { name: '极速模型详情' }).textContent).not.toContain('当前价格')
  expect(screen.getByRole('dialog', { name: '极速模型详情' }).textContent).not.toContain('当前计价')
  expect(onTier).not.toHaveBeenCalled()
  expect(onReasoning).not.toHaveBeenCalled()
  await user.click(screen.getByRole('button', { name: '自定义模型' }))
  expect(screen.getByRole('button', { name: /我的模型.*自有密钥/ })).toBeTruthy()
  await user.click(screen.getByRole('button', { name: '查看极速模型详情' }))
  await user.click(screen.getByRole('button', { name: '编辑极速思考模式' }))
  await user.click(screen.getByRole('button', { name: '设置极速思考强度为低' }))
  expect(onReasoning).toHaveBeenCalledWith('low')
  await user.pointer([{ keys: '[TouchA>]', target: row }, { keys: '[/TouchA]', target: row }])
  expect(onTier).toHaveBeenCalledExactlyOnceWith('speed')
  expect(onReasoning).toHaveBeenCalledTimes(1)
  expect(screen.queryByRole('dialog', { name: '极速模型详情' })).toBeNull()
})
