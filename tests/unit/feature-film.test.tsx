// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { PropsWithChildren } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, expect, it, vi } from 'vitest'
import FeaturesPage from '@/features/account/FeaturesPage'
import captions from '@/features/account/feature-film/captions.vtt?raw'

vi.mock('@/features/account/AccountLayout', () => ({ default: ({ children }: PropsWithChildren) => children }))
vi.mock('@/store/useShellStore', () => ({
  useShellStore: (select: (state: unknown) => unknown) => select({ studioAppearance: { reducedMotion: true } }),
}))

const filmTitle = '启创墨域 · 一念成境，落笔成世界'
const originalScroll = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollIntoView')

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  if (originalScroll) Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', originalScroll)
  else Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView')
})

function openFeatures(hash = '') {
  const scroll = vi.fn()
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: scroll })
  const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined)
  render(<MemoryRouter initialEntries={['/features' + hash]}><FeaturesPage /></MemoryRouter>)
  return { scroll, play, video: screen.getByLabelText<HTMLVideoElement>(filmTitle) }
}

it('opens the film at its anchor with manual playback and accessible alternatives', () => {
  const { video, scroll, play } = openFeatures('#feature-film')
  expect(scroll.mock.instances).toEqual([document.getElementById('feature-film')])
  expect(play).not.toHaveBeenCalled()
  expect(video.controls && video.playsInline).toBe(true)
  expect(video.autoplay).toBe(false)
  expect(video.preload).toBe('metadata')
  expect(video.poster).toContain('poster.webp')
  expect(video.querySelector('source[type="video/mp4"]:not([media])')?.getAttribute('src')).toContain('chevoink-studio.mp4')
  expect(video.querySelector('track[kind="captions"][srclang="zh-CN"][label="简体中文"]')?.getAttribute('src')).toBeTruthy()
  expect(screen.getByText(/00:32/)).toBeTruthy()
  const summary = screen.getByText('查看影片文字稿')
  fireEvent.click(summary)
  expect(summary.closest('details')?.open).toBe(true)
  expect(summary.closest('details')?.textContent).toMatch(/Studio.*对话框.*让江边的太阳升起。/)
  expect(summary.closest('details')?.textContent).toMatch(/古筝.*从江面升起.*洞箫.*朝霞/)
  expect(summary.closest('details')?.textContent).not.toMatch(/三声振翅|风声起/)
  expect(screen.getByRole('link', { name: '配乐与素材署名' }).getAttribute('href')).toContain('NOTICE.txt')
  expect(summary.closest('details')?.textContent).not.toContain('Editor')
  expect(screen.queryByRole('button', { name: /播放片段|播放此段/ })).toBeNull()
})

it('tries a smaller movie on narrow screens and lets the browser fall back to HD', () => {
  const { video } = openFeatures()
  const sources = video.querySelectorAll('source')
  expect(sources).toHaveLength(2)
  expect(sources[0].media).toBe('(max-width: 767px)')
  expect(sources[0].src).toContain('chevoink-studio-mobile.mp4')
  expect(sources[1].hasAttribute('media')).toBe(false)
  fireEvent.error(sources[0])
  expect(screen.queryByRole('link', { name: '下载影片' })).toBeNull()
})

it('keeps the same film available for download if the source or playback fails', () => {
  const { video } = openFeatures()
  const source = video.querySelector('source:not([media])')!
  for (const target of [source, video]) {
    fireEvent.error(target)
    const link = screen.getByRole('link', { name: '下载影片' })
    expect(link.hasAttribute('download')).toBe(true)
    expect(link.getAttribute('href')).toBe(source.getAttribute('src'))
    fireEvent.playing(video)
    expect(screen.queryByRole('link', { name: '下载影片' })).toBeNull()
  }
})

it('preserves the writing scenarios and guide controls without starting the film', () => {
  const { scroll, play } = openFeatures('#writing-scenarios')
  expect(scroll.mock.instances).toEqual([document.getElementById('writing-scenarios')])
  expect(screen.getByRole('heading', { name: '你可以这样用墨域' })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '让人物前后一致' }))
  expect(screen.getByRole('link', { name: '阅读指南' }).getAttribute('href')).toContain('doc=memory')
  expect(screen.getByRole('heading', { name: '探索更多' })).toBeTruthy()
  expect(play).not.toHaveBeenCalled()
})

it('times the Simplified Chinese captions from the opening sound through the 32-second end card', () => {
  const [header, ...cues] = captions.trim().split(/\r?\n\r?\n/)
  expect(header).toBe('WEBVTT')
  let end = 0
  for (const cue of cues) {
    const match = /^00:00:(\d{2}\.\d{3}) --> 00:00:(\d{2}\.\d{3})\r?\n\S/.exec(cue)
    expect(match).not.toBeNull()
    expect(Number(match![1])).toBe(end)
    expect(Number(match![2])).toBeGreaterThan(end)
    end = Number(match![2])
  }
  expect(end).toBe(32)
  expect(cues[0]).toContain('古筝弦音')
  expect(captions).toMatch(/风过松梢[\s\S]*洞箫渐入[\s\S]*孤鹜展翅/)
  expect(captions).not.toMatch(/振翅声|风起/)
  expect(captions).toMatch(/Studio[\s\S]*对话框.*让江边的太阳升起。/)
  expect(captions).toMatch(/从江面升起[\s\S]*朝霞/)
  expect(captions).not.toContain('Editor')
  expect(cues.at(-1)).toContain('一念成境，落笔成世界')
})


it('requests 4K only on demand and restores the responsive film at the same time on failure', () => {
  const { video } = openFeatures()
  const quality = screen.getByRole('button', { name: '4K 画质' })
  const load = vi.spyOn(video, 'load').mockImplementation(() => {})
  expect(video.hasAttribute('src')).toBe(false)
  video.currentTime = 12
  fireEvent.click(quality)
  expect(video.src).toContain('chevoink-studio-4k.mp4')
  expect(quality.getAttribute('aria-pressed')).toBe('true')
  video.currentTime = 0
  fireEvent.error(video)
  expect(load).toHaveBeenCalledOnce()
  expect(video.hasAttribute('src')).toBe(false)
  fireEvent.loadedMetadata(video)
  expect(video.currentTime).toBe(12)
  expect(quality.getAttribute('aria-pressed')).toBe('false')
  expect(screen.queryByRole('link', { name: '下载影片' })).toBeNull()
})
