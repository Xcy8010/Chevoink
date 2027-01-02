import type { PrismaClient } from '@prisma/client'
import { expect, it, vi } from 'vitest'
import { env } from '../../api/config/env.js'
import { createInkDispatch } from '../../api/lib/ink-assistant/dispatch.js'
import { databaseUrlWithUtcSession } from '../../api/lib/prisma.js'

const now = 1_780_000_000_000
const signal = { owner: 'a', epoch: 2, ticket: 7n, novelId: 'book', chapterId: 'ch', revision: 4, savedAt: new Date(now - 60_000) }

function fixture(rows = [signal], ready = true) {
  const queueObservation = vi.fn(async () => {})
  const allow = vi.fn(async () => {})
  const observe = vi.fn()
  const findFirst = vi.fn().mockResolvedValue({ updatedAt: signal.savedAt })
  const acknowledge = vi.fn()
  const db = {
    $queryRaw: vi.fn(async (sql: TemplateStringsArray) => {
      const source = sql.join('?')
      if (source.includes('current_setting')) return [{ ready }]
      if (source.includes('to_regclass')) return [{ ready: true }]
      if (source.includes('UPDATE ink_chapter_saves')) return rows
      if (source.includes('AS epoch')) return [{ epoch: 2 }]
      return []
    }),
    $executeRaw: acknowledge, chapter: { findFirst },
  }
  const work = { observe, queueObservation, status: vi.fn(), due: vi.fn().mockResolvedValue(undefined), review: vi.fn() }
  const worker = createInkDispatch(db as unknown as PrismaClient, work, allow, () => now)
  return { worker, db, queueObservation, allow, observe, findFirst, acknowledge }
}

it('enables SQL capture only for opted-in connections', () => {
  const url = 'postgresql://localhost/db?schema=other'
  expect(databaseUrlWithUtcSession(url)).not.toContain('capture_ink_saves')
  expect(new URL(databaseUrlWithUtcSession(url, true)!).searchParams.get('options')).toContain('chevoink.capture_ink_saves=on')
})

it('coalesces PATCH with a committed signal and only hands a current revision to the queue', async () => {
  const f = fixture()
  f.worker.saved('a', 'book', 'ch', 4)
  await f.worker.tick()
  expect(f.queueObservation).toHaveBeenCalledExactlyOnceWith('a', { epoch: 2, novelId: 'book', chapterId: 'ch',
    savedAt: signal.savedAt.getTime(), reason: 'revision' })
  expect(f.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: {
    id: 'ch', authorId: 'a', novelId: 'book', volume: { novelId: 'book', archivedAt: null }, archivedAt: null, revision: 4,
  } }))
  expect(f.observe).not.toHaveBeenCalled()
  expect(f.acknowledge).toHaveBeenCalledExactlyOnceWith(expect.any(Array), 'ch', 7n)
})

it('keeps a legacy PATCH listener available before migration', async () => {
  const f = fixture([], false)
  f.worker.saved('a', 'book', 'ch', 4)
  await f.worker.tick()
  expect(f.queueObservation).toHaveBeenCalledOnce()
  expect(f.acknowledge).not.toHaveBeenCalled()
})

it('prefers the last imported chapter at equal timestamps and leaves a failed handoff for retry', async () => {
  const f = fixture([signal, { ...signal, chapterId: 'tail', ticket: 11n }])
  f.queueObservation.mockRejectedValueOnce(Error('store offline'))
  await f.worker.tick()
  expect(f.queueObservation).toHaveBeenNthCalledWith(1, 'a', expect.objectContaining({ chapterId: 'tail' }))
  expect(f.acknowledge).toHaveBeenCalledExactlyOnceWith(expect.any(Array), 'ch', 7n)
})

it('ignores old, future, and previous-lifetime saves', async () => {
  const f = fixture([{ ...signal, savedAt: new Date(now - 1_800_001) }, { ...signal, savedAt: new Date(now + 1) },
    { ...signal, epoch: 1 }])
  await f.worker.tick()
  expect(f.queueObservation).not.toHaveBeenCalled()
  expect(f.allow).not.toHaveBeenCalled()
  expect(f.acknowledge).toHaveBeenCalledTimes(3)
})

it.each(['revoked', 'archived', 'replaced', 'failure', 'stopped'])('guards a %s source at delivery', async reason => {
  const f = fixture()
  if (reason === 'revoked') f.allow.mockRejectedValueOnce(Error('revoked'))
  if (reason === 'archived') f.findFirst.mockResolvedValueOnce(null)
  if (reason === 'replaced') f.findFirst.mockResolvedValueOnce({ updatedAt: new Date(now - 1) })
  if (reason === 'failure') f.findFirst.mockRejectedValueOnce(Error('unavailable'))
  if (reason === 'stopped') f.findFirst.mockImplementationOnce(async () => { f.worker.stop(); return { updatedAt: signal.savedAt } })
  await f.worker.tick()
  expect(f.queueObservation).not.toHaveBeenCalled()
  expect(f.acknowledge).toHaveBeenCalledTimes(['failure', 'stopped'].includes(reason) ? 0 : 1)
})

it('does not claim observations under the background kill switch', async () => {
  const prior = env.inkBackgroundReviewEnabled
  try {
    env.inkBackgroundReviewEnabled = false
    const f = fixture()
    f.worker.saved('a', 'book', 'ch', 4)
    await f.worker.tick()
    expect(f.queueObservation).not.toHaveBeenCalled()
    expect(f.acknowledge).not.toHaveBeenCalled()
  } finally { env.inkBackgroundReviewEnabled = prior }
})
