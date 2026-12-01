import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, cleanup, renderHook } from '@testing-library/react'
import type { Chapter } from '../../shared/contracts/index.js'
import { useLiveChapter } from '../../src/features/studio/components/use-live-chapter'
import { getChapterContent, requestData } from '../../src/features/studio/api'

// @vitest-environment jsdom
vi.mock('../../src/features/studio/api', () => ({ getChapterContent: vi.fn(), requestData: vi.fn() }))

class Events extends EventTarget {
  static connections: Events[] = []
  close = vi.fn()
  constructor() { super(); Events.connections.push(this) }
  send(chapterId: string, revision: number) {
    this.dispatchEvent(new MessageEvent('chapter.revision', { data: JSON.stringify({ chapterId, revision }) }))
  }
}
const chapter = (id: string, revision: number) => ({ novelId: 'novel', id, revision }) as Chapter
const options = { novelId: 'novel', scope: 'author', chapterId: 'one', revision: () => 1, busy: () => false, accept: vi.fn() }

beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  Events.connections = []
  vi.stubGlobal('EventSource', Events)
})
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers() })

it('coalesces notifications while editing and only reads a newer revision after edits settle', async () => {
  let busy = true, revision = 1
  const accept = vi.fn((saved: Chapter) => { revision = saved.revision })
  vi.mocked(getChapterContent).mockResolvedValue(chapter('one', 4))
  renderHook(() => useLiveChapter({ ...options, busy: () => busy, revision: () => revision, accept }))
  const stream = Events.connections[0]
  stream.send('one', 1)
  stream.send('one', 2)
  stream.send('one', 4)
  await act(() => vi.advanceTimersByTimeAsync(3000))
  expect(getChapterContent).not.toHaveBeenCalled()
  busy = false
  await act(() => vi.advanceTimersByTimeAsync(1000))
  stream.send('one', 4)
  expect(getChapterContent).toHaveBeenCalledTimes(1)
  expect(accept).toHaveBeenCalledExactlyOnceWith(chapter('one', 4))
  expect(Events.connections).toHaveLength(1)
})

it('discards a delayed chapter response after switching, and rechecks for local input after each read', async () => {
  let busy = false
  let finish!: (value: Chapter) => void
  vi.mocked(getChapterContent).mockImplementation(() => new Promise(resolve => { finish = resolve }))
  const hook = renderHook(({ id }) => useLiveChapter({ ...options, chapterId: id, busy: () => busy }), { initialProps: { id: 'one' } })
  const first = Events.connections[0]
  first.send('one', 3)
  hook.rerender({ id: 'two' })
  expect(first.close).toHaveBeenCalledOnce()
  await act(async () => finish(chapter('one', 3)))
  expect(options.accept).not.toHaveBeenCalled()
  Events.connections[1].send('two', 2)
  busy = true
  await act(async () => finish(chapter('two', 2)))
  expect(options.accept).not.toHaveBeenCalled()
})

it('an older shell polls only the revision while the chapter is unchanged', async () => {
  vi.stubGlobal('EventSource', undefined)
  vi.mocked(requestData).mockResolvedValue({ chapterId: 'one', revision: 1 })
  renderHook(() => useLiveChapter(options))
  await act(() => vi.advanceTimersByTimeAsync(10_000))
  expect(requestData).toHaveBeenCalledTimes(3)
  expect(getChapterContent).not.toHaveBeenCalled()
})
