// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import AgentEmptyWelcome from '@/features/studio/agent/components/AgentEmptyWelcome'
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
