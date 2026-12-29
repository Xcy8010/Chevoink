// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import AgentEmptyWelcome from '@/features/studio/agent/components/AgentEmptyWelcome'
import { SuggestionDeck } from '@/features/studio/agent/components/SuggestionDeck'
const { draft } = vi.hoisted(() => ({ draft: vi.fn() }))
vi.mock('@/features/studio/agent/agentStore', () => ({ useAgentStore: (select: (state: { setComposerDraft: typeof draft }) => unknown) => select({ setComposerDraft: draft }) }))
vi.mock('@/store/useShellStore', () => ({ useShellStore: (select: (state: unknown) => unknown) => select({ sessionUser: { nickname: '林小序' } }) }))
afterEach(() => { cleanup(); draft.mockClear(); vi.useRealTimers(); vi.unstubAllGlobals() })
describe('mobile welcome suggestions', () => {
  it.each([false, true])('shows three full-text draft-only suggestions (initializing=%s)', initializing => {
    render(<AgentEmptyWelcome mobile novelName="测试作品" seed="mobile-polish" initializingNovel={initializing} />)
    const cards = screen.getAllByRole('button')
    expect(cards).toHaveLength(3)
    for (const card of cards) expect(card.textContent!.length).toBeGreaterThan(8)
    fireEvent.click(cards[0])
    expect(draft.mock.calls).toEqual([[cards[0].textContent]])
  })
  it('shows three suggestions and addresses the author in an existing work', () => {
    vi.useFakeTimers().setSystemTime(new Date(2026, 11, 28, 18))
    render(<AgentEmptyWelcome novelName="测试作品" seed="mobile-polish" />)
    expect(screen.getAllByRole('button')).toHaveLength(3)
    expect(screen.getByRole('heading').textContent).toBe('林小序，晚上好！《测试作品》接下来怎么写？')
  })
  it('refreshes the greeting at a local clock boundary and preserves phone suggestions as drafts', () => {
    vi.stubGlobal('innerWidth', 390)
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('767px'), addEventListener: vi.fn(), removeEventListener: vi.fn() }))
    vi.useFakeTimers().setSystemTime(new Date(2026, 11, 28, 22, 59, 59))
    const { container } = render(<AgentEmptyWelcome mobile novelName="测试作品" seed="phone" />)
    expect(screen.getByRole('heading').textContent).toBe('林小序，晚上好！《测试作品》接下来怎么写？')
    act(() => { vi.advanceTimersByTime(1100) })
    expect(screen.getByRole('heading').textContent).toBe('林小序，夜深了《测试作品》接下来怎么写？')
    expect(container.querySelector('.ink-deck')?.hasAttribute('data-studio-ignore-swipe')).toBe(true)
    const cards = container.querySelectorAll('.ink-prompt')
    expect(cards).toHaveLength(3)
    for (const card of cards) expect(card.querySelector('i.symbol')).toBeTruthy()
    fireEvent.click(cards[0])
    expect(draft.mock.calls).toEqual([[cards[0].querySelector('span > span')?.textContent]])
  })
  it('retains the existing suggestion-disabled state', () => {
    vi.useFakeTimers().setSystemTime(new Date(2026, 11, 28, 5))
    render(<AgentEmptyWelcome mobile novelName="测试作品" seed="mobile-polish" initializingNovel showSuggestions={false} />)
    expect(screen.queryAllByRole('button')).toHaveLength(0)
    expect(screen.getByRole('heading').textContent).toBe('林小序，早上好！今天想写点什么？')
    expect(draft).not.toHaveBeenCalled()
  })
})

describe('vertical welcome deck', () => {
  function setup() {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('prefers-reduced-motion'), addEventListener: vi.fn(), removeEventListener: vi.fn() }))
    const { container } = render(<SuggestionDeck items={['构思下一章', '梳理人物关系', '设计剧情转折']} onUse={draft} />)
    const front = () => container.querySelector<HTMLButtonElement>('.ink-prompt[data-rank="0"]')!
    const current = () => front().dataset.index
    const root = screen.getByRole('region', { name: '创作提示，上下滑动翻阅' })
    for (const card of container.querySelectorAll('.ink-prompt')) Object.defineProperties(card, {
      offsetHeight: { value: 76 }, setPointerCapture: { value: vi.fn() },
    })
    const pointer = (type: string, x: number, y: number, time: number, pointerType = 'touch') => {
      const event = new MouseEvent(type, { bubbles: true, clientX: x, clientY: y, button: 0 })
      Object.defineProperties(event, { pointerId: { value: 1 }, pointerType: { value: pointerType }, isPrimary: { value: true }, timeStamp: { value: time } })
      fireEvent(front(), event)
    }
    return { front, current, root, pointer }
  }

  it.each(['touch', 'mouse'])('flips vertically in both directions with %s and preserves the active card', kind => {
    const { current, root, pointer } = setup()
    pointer('pointerdown', 100, 300, 10, kind)
    pointer('pointermove', 100, 245, 100, kind)
    expect(root.dataset.drag).toBe('next')
    pointer('pointerup', 100, 245, 120, kind)
    expect(current()).toBe('1')
    expect(root.dataset.drag).toBeUndefined()
    pointer('pointerdown', 100, 300, 200, kind)
    pointer('pointermove', 100, 355, 290, kind)
    expect(root.dataset.drag).toBe('prev')
    pointer('pointerup', 100, 355, 310, kind)
    expect(current()).toBe('0')
    expect(draft).not.toHaveBeenCalled()
  })

  it('keeps horizontal drags, short drags and cancelled gestures from flipping or adopting a suggestion', () => {
    const { front, current, root, pointer } = setup()
    for (const [x, y, type] of [[180, 300, 'pointerup'], [100, 308, 'pointerup'], [100, 250, 'pointercancel']] as const) {
      pointer('pointerdown', 100, 300, 10)
      pointer('pointermove', x, y, 100)
      pointer(type, x, y, 230)
      fireEvent.click(front(), { detail: 1 })
      expect(current()).toBe('0')
      expect(root.dataset.drag).toBeUndefined()
      expect(draft).not.toHaveBeenCalled()
    }
    pointer('pointerdown', 100, 300, 300)
    pointer('pointerup', 100, 300, 330)
    fireEvent.click(front(), { detail: 1 })
    expect(draft).toHaveBeenCalledExactlyOnceWith('构思下一章')
  })

  it('uses the matching vertical keyboard directions while leaving horizontal arrows alone', () => {
    const { front, current } = setup()
    fireEvent.keyDown(front(), { key: 'ArrowLeft' })
    expect(current()).toBe('0')
    fireEvent.keyDown(front(), { key: 'ArrowUp' })
    expect(current()).toBe('1')
    fireEvent.keyDown(front(), { key: 'ArrowDown' })
    expect(current()).toBe('0')
  })
})