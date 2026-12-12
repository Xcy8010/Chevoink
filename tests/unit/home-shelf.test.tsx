// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { afterEach, expect, it, vi } from 'vitest'
import type { NovelCard } from '../../shared/contracts/index.js'
import { HomeSkeleton } from '@/components/ui/Skeleton'
import BannerCarousel from '@/features/home/components/BannerCarousel'
import ContinueReadingRail from '@/features/home/components/ContinueReadingRail'

const read = vi.hoisted(() => vi.fn())
vi.mock('@/features/discover/useStartReading', () => ({ useStartReading: () => ({ startReading: read, isStarting: false, pendingNovelId: null }) }))

function novel(id: string, tags = ['玄幻'], wordCount = 1000): NovelCard {
  return { id, title: id, displayTitle: null, slug: id, summary: '一段公开简介', tags, status: 'published', coverUrl: null, wordCount, chapterCount: 3, lastPublishedAt: '2026-11-13T00:00:00Z', updatedAt: '2026-11-13T00:00:00Z', author: { id: 'author', nickname: '作者', avatarUrl: null } }
}
const books = [novel('短篇'), novel('长篇', ['都市'], 9000)]

afterEach(() => { cleanup(); read.mockClear(); vi.useRealTimers(); vi.unstubAllGlobals() })

it('keeps vertical scrolling independent from cover swipes, button selection and reading', () => {
  render(<MemoryRouter><BannerCarousel novels={books} /></MemoryRouter>)
  const shelf = screen.getByRole('region', { name: '精选推荐轮播' })
  const drag = (x: number, y: number) => {
    fireEvent.touchStart(shelf, { touches: [{ clientX: 150, clientY: 220 }] })
    fireEvent.touchEnd(shelf, { changedTouches: [{ clientX: x, clientY: y }] })
  }
  drag(80, 20)
  expect(screen.getByRole('heading').textContent).toBe('短篇')
  drag(30, 230)
  expect(screen.getByRole('link', { name: '查看详情' }).getAttribute('href')).toBe('/novel/长篇')
  fireEvent.click(screen.getByRole('button', { name: '开始阅读' }))
  expect(read).toHaveBeenCalledWith('长篇')
  fireEvent.click(screen.getByRole('button', { name: '切换到第 1 张' }))
  expect(screen.getByRole('heading').textContent).toBe('短篇')
})

it('does not autoplay when reduced motion is requested', () => {
  vi.useFakeTimers()
  vi.stubGlobal('matchMedia', () => ({ matches: true }))
  render(<MemoryRouter><BannerCarousel novels={books} /></MemoryRouter>)
  vi.advanceTimersByTime(6000)
  expect(screen.getByRole('heading').textContent).toBe('短篇')
})

it('opens the saved chapter directly and falls back to start reading for another book', () => {
  function Route() { return <output>{useLocation().pathname}</output> }
  const progress = { novelId: '短篇', novelTitle: '短篇', chapterId: 'last', chapterTitle: '雨夜', chapterOrder: 1, totalChapters: 2, updatedAt: 22 }
  render(<MemoryRouter><ContinueReadingRail novels={books} progressMap={{ 短篇: progress }} /><Route /></MemoryRouter>)
  fireEvent.click(screen.getByRole('button', { name: /雨夜/ }))
  expect(decodeURI(screen.getByRole('status').textContent ?? '')).toBe('/novel/短篇/read/last')
  expect(read).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: /长篇/ }))
  expect(read).toHaveBeenCalledWith('长篇')
})

it('shows the panorama and static category labels without blank cards or premature controls', () => {
  const { container } = render(<HomeSkeleton />)
  expect(container.querySelector('.weekly-shelf')?.textContent).toContain('本周力荐')
  expect(container.querySelectorAll('.weekly-text .skeleton-shimmer')).toHaveLength(3)
  expect(screen.getByText('玄幻')).toBeTruthy()
  expect(screen.getByText('精选好书')).toBeTruthy()
  expect(container.querySelector('button, a, .continue-reading')).toBeNull()
})

it('reserves the same five most recent reading positions as the loaded home page', () => {
  const progress = Object.fromEntries(Array.from({ length: 7 }, (_, i) => [i, { novelId: String(i) }]))
  vi.stubGlobal('localStorage', { getItem: () => JSON.stringify(progress) })
  const { container } = render(<HomeSkeleton />)
  expect(container.querySelectorAll('.continue-reading-list > div')).toHaveLength(5)
})
