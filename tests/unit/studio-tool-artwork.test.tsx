// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useToolArtwork } from '@/features/studio/use-tool-artwork'

afterEach(() => vi.unstubAllGlobals())

function setup() {
  const images: HTMLImageElement[] = []
  vi.stubGlobal('Image', class {
    constructor() {
      const img = document.createElement('img')
      images.push(img)
      return img
    }
  })
  const view = renderHook(({mounted, visible}) => useToolArtwork(mounted, visible),
    { initialProps: { mounted: true, visible: false } })
  return { ...view, images }
}

it('prepares one sprite offscreen and reveals the tiles only after decode', async () => {
  const { images, result, rerender } = setup()
  let finish!: () => void
  images[0].decode = () => new Promise<void>(resolve => { finish = resolve })
  act(() => { images[0].dispatchEvent(new Event('load')) })
  expect(result.current).toBe('pending')
  await act(async () => finish())
  expect(result.current).toBe('ready')
  for (const visible of [true, false, true]) {
    rerender({ mounted: true, visible })
    expect(result.current).toBe('ready')
  }
  expect(images).toHaveLength(1)
})

it('shows local icons after failure and retries only on return or reconnect', () => {
  const { images, result, rerender } = setup()
  rerender({ mounted: true, visible: true })
  act(() => { images[0].dispatchEvent(new Event('error')) })
  expect(result.current).toBe('fallback')
  expect(images).toHaveLength(1)
  rerender({ mounted: true, visible: false })
  rerender({ mounted: true, visible: true })
  expect(images).toHaveLength(2)
  act(() => { images[1].dispatchEvent(new Event('error')) })
  act(() => { window.dispatchEvent(new Event('online')) })
  expect(images).toHaveLength(3)
  act(() => { images[2].dispatchEvent(new Event('load')) })
  expect(result.current).toBe('ready')
})
