import { EventEmitter } from 'node:events'
import type { Response } from 'express'
import { afterEach, expect, it, vi } from 'vitest'
import { notifyChapterSaved, streamChapterRevision } from '../../api/lib/chapter-revision-stream.js'
import { listActiveChapterRevisions } from '../../api/lib/data-access.js'

vi.mock('../../api/lib/data-access.js', () => ({ listActiveChapterRevisions: vi.fn() }))
afterEach(() => { vi.useRealTimers(); vi.clearAllMocks() })

it('shares one revision read across windows and stops all timers after the last disconnect', async () => {
  vi.useFakeTimers()
  const clients = Array.from({ length: 12 }, () => Object.assign(new EventEmitter(), {
    set: vi.fn(), flushHeaders: vi.fn(), write: vi.fn(() => true), end: vi.fn(),
  }))
  try {
    for (const client of clients) streamChapterRevision(client as unknown as Response, 'author', 'book', 'chapter', 1)
    notifyChapterSaved('other', 'book', 'chapter', 2)
    notifyChapterSaved('author', 'other-book', 'chapter', 2)
    expect(clients[0].write).toHaveBeenCalledTimes(1)
    notifyChapterSaved('author', 'book', 'chapter', 2)
    vi.mocked(listActiveChapterRevisions).mockResolvedValue([{ id: 'chapter', novelId: 'book', revision: 2, novel: { authorId: 'author' } }])
    await vi.advanceTimersByTimeAsync(2_000)
    expect(listActiveChapterRevisions).toHaveBeenCalledExactlyOnceWith(['chapter'])
    for (const client of clients) expect(client.write).toHaveBeenCalledTimes(2)
  } finally {
    for (const client of clients) client.emit('close')
  }
  expect(vi.getTimerCount()).toBe(0)
})
