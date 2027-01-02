import { describe, expect, it } from 'vitest'
import { chapterAudience, readerScope } from '../../api/lib/data/publication.js'
import { scheduleDates } from '../../api/lib/ink-assistant/publication-plan.js'
import { confirm } from '../../api/lib/ink-assistant/workbench-input.js'
import { readVerdict, reviewKey } from '../../api/lib/ink-assistant/publication-model.js'

describe('publication scope and time boundaries', () => {
  it('requires explicitly public samples in a follower book and checks publication time', () => {
    const now = new Date()
    const book = { status: 'published', visibility: 'followers' } as const
    expect(readerScope(book, false, now)).toEqual({ status: 'published', visibility: 'public', publicationScope: 'public',
      OR: [{ publishedAt: null }, { publishedAt: { lte: now } }] })
    expect(readerScope(book, true)).toMatchObject({ visibility: { in: ['public','followers'] }, publicationScope: { not: null } })
    expect(readerScope({ ...book, visibility: 'private' }, true)).toBeNull()
    expect(readerScope({ ...book, status: 'archived' }, true)).toBeNull()
    expect(readerScope({ ...book, status: 'draft' }, true)).toBeNull()
  })
  it('preserves explicit chapter settings across republication', () => {
    const old = { status: 'published', visibility: 'private' as const, publicationScope: 'private' }
    expect(chapterAudience({ ...old, visibility: 'public', publicationScope: null }, 'followers'))
      .toEqual({ visibility: 'followers', publicationScope: 'followers' })
    expect(chapterAudience(old, 'public')).toEqual({ visibility: 'private', publicationScope: 'private' })
    expect(chapterAudience(old, 'followers', 'public')).toEqual({ visibility: 'public', publicationScope: 'public' })
    expect(chapterAudience({ ...old, status: 'draft' }, 'followers')).toEqual({ visibility: 'followers', publicationScope: 'inherit' })
  })
  it('interprets explicit UTC offsets and makes the last approved release a hard boundary', () => {
    const now = Date.parse('2027-01-02T00:00:00Z')
    const start = '2027-01-02T09:00:00+08:00'
    expect(scheduleDates(now, 3, start, 60).map(Number)).toEqual([now+3600000, now+7200000, now+10800000])
    expect(scheduleDates(now, 2, start).map(Number)).toEqual([now+3600000, now+3600000])
    expect(scheduleDates(now, 2)).toEqual([])
    expect(() => scheduleDates(now, 3, start, 60, '2027-01-02T11:00:00+08:00')).toThrow()
    expect(() => scheduleDates(now+3600000, 1, start)).toThrow()
    expect(() => scheduleDates(now, 1, undefined, 20)).toThrow()
  })
  it('cannot accept self approval or an ambiguous local time', () => {
    const change = { action: 'publication', chapters: [{ order: 1, revision: 3, visibility: 'public' }], bookVisibility: 'followers' }
    const ok = (extra: object) => confirm.safeParse({ book: '合成作品', change: { ...change, ...extra } }).success
    expect(ok({})).toBe(true)
    expect(ok({ approved: true })).toBe(false)
    expect(ok({ startsAt: '2027-01-02T09:00:00' })).toBe(false)
    expect(ok({ startsAt: '2027-01-02T09:00:00+08:00' })).toBe(true)
  })
  it('does not turn broken review output into permission and uses stable, owner-bound receipts', () => {
    expect(readVerdict('ready')).toEqual({ ready: false })
    expect(readVerdict('{"ready":true}')).toEqual({ ready: true })
    expect(readVerdict('{"ready":false,"question":"第二章还差结尾，要等你补齐吗？"}').ready).toBe(false)
    const input = { owner: 'a', novelId: 'n', chapterId: 'c', executionId: 'job', title: '', content: '', isCurrent: async () => true }
    expect(reviewKey(input)).toEqual(reviewKey({ ...input }))
    expect(reviewKey(input)).not.toEqual(reviewKey({ ...input, owner: 'b' }))
  })
})
