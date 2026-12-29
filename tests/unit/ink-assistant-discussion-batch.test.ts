import type { Prisma, PrismaClient } from '@prisma/client'
import { describe, expect, it, vi } from 'vitest'
import { liveDiscussion, recentDiscussion, type DiscussionBinding } from '../../api/lib/ink-assistant/context-facts.js'
import { inJournal } from '../../api/lib/ink-assistant/read-scope.js'
import { emptyAccount, type RecordEntry } from '../../api/lib/ink-assistant/store.js'
import { studioBridge, type StudioBridge } from '../../api/lib/ink-assistant/workspace.js'
import { fixture, origin } from './ink-assistant.fixture.js'

type Query = {
  where: { authorId: string; status: { not: string }; title: string | { in: string[] } }
  select: { id: true; title?: true }
  take: number
}

// Exercise both production bridge queries through the journal reader.
// Only the final Prisma boundary is synthetic; no database is opened.
function setup(count = 3) {
  const account = emptyAccount()
  const books = Array.from({ length: count }, (_, i) => ({ title: '北站手记' + (i + 1), novelId: 'book-' + i }))
  const rows = books.map(b => ({ id: b.novelId, title: b.title, authorId: 'a', status: 'active' })).reverse()
  const source: RecordEntry = {
    epoch: account.epoch, version: account.version, phase: 'done', context: true, fingerprint: 'query',
    turn: { id: 'source', at: new Date(origin).toISOString(), reply: { text: books.map(b => '《' + b.title + '》').join('、') } },
    readTools: ['account_novels'], dependencies: books.map(b => ({ book: true, novelId: b.novelId })),
    tools: { steps: [{ name: 'ink_find', state: 'ok', source: 'model', at: origin }] },
    library: { page: 1, books: true, keyword: '北站' },
    ...(count === 1 ? { scope: books[0].novelId, bookReference: books[0] } : { bookCandidates: { books, lookups: 1 } }),
  }
  const rootRead = vi.fn(async () => { throw Error('read outside the owner transaction') })
  const root = { novel: { findMany: rootRead } } as unknown as PrismaClient
  const findMany = vi.fn(async ({ where, take }: Query) => {
    const titles = typeof where.title === 'string' ? [where.title] : where.title.in
    return rows.filter(r => r.authorId === where.authorId && r.status !== where.status.not && titles.includes(r.title))
      .slice(0, take).map(({ id, title }) => ({ id, title }))
  })
  const client = { novel: { findMany } } as unknown as Prisma.TransactionClient
  const bridge = studioBridge(root)
  const studio: StudioBridge = { ...fixture().studio, booksNamed: bridge.booksNamed, booksWithTitles: bridge.booksWithTitles,
    readable: async () => ({ books: new Set(books.map(b => b.novelId)), sessions: new Map(), chapters: new Map() }) }
  const read = (legacy = false) => inJournal(root, client, () =>
    recentDiscussion(account, legacy ? { ...studio, booksWithTitles: undefined } : studio, 'a', source, origin))
  const tx = { account, entry: async (id: string) => id === source.turn.id ? source : null }
  const check = (binding: DiscussionBinding, now = origin) =>
    inJournal(root, client, () => liveDiscussion(tx, studio, 'a', binding, now))
  return { read, check, rows, books, source, account, studio, findMany, rootRead }
}

describe('bounded title checks on each private discussion read', () => {
  it('does not issue an empty or oversized title query', async () => {
    const f = setup(13)
    expect(await f.read()).toBeUndefined()
    expect(await f.studio.booksWithTitles!('a', [])).toEqual([])
    expect(await f.studio.booksWithTitles!('a', f.books.map(b => b.title))).toEqual([])
    expect(f.findMany).not.toHaveBeenCalled()
    expect(f.rootRead).not.toHaveBeenCalled()
  })

  it.each([1, 2, 12])('uses one title query for %i works and preserves display order independently of database order', async count => {
    const f = setup(count)
    f.rows.push({ ...f.rows[0], id: 'archived', status: 'archived' }, { ...f.rows[0], id: 'foreign', authorId: 'b' })
    const current = await f.read()
    expect(current).toBeDefined()
    const titles = f.books.map(b => b.title)
    expect(current?.hint).toMatchObject(count === 1 ? { 作品名: titles[0] } : { 上轮答复顺序: titles })
    expect(f.findMany).toHaveBeenCalledOnce()
    expect(f.findMany).toHaveBeenCalledWith({
      where: { authorId: 'a', status: { not: 'archived' }, title: { in: titles } },
      select: { id: true, title: true }, take: count + 1,
    })
    f.findMany.mockClear()
    expect(await f.read(true)).toEqual(current)
    expect(f.findMany).toHaveBeenCalledTimes(count)
    expect(f.rootRead).not.toHaveBeenCalled()
  })

  it.each(['duplicate after full page', 'duplicate plus missing', 'reused name', 'renamed', 'swapped IDs', 'archived', 'other owner'])(
    'rejects the whole list on %s in both bridge versions', async mode => {
      const f = setup(12)
      const first = f.rows[0]
      if (mode === 'duplicate after full page') f.rows.push({ ...first, id: 'duplicate' })
      if (mode === 'duplicate plus missing') f.rows[1].title = first.title
      if (mode === 'reused name') first.id = 'replacement'
      if (mode === 'renamed') first.title += '续集'
      if (mode === 'swapped IDs') [first.id, f.rows[1].id] = [f.rows[1].id, first.id]
      if (mode === 'archived') first.status = 'archived'
      if (mode === 'other owner') first.authorId = 'b'
      expect(await f.read()).toBeUndefined()
      expect(f.findMany).toHaveBeenCalledOnce()
      expect(await f.read(true)).toBeUndefined()
      expect(f.rootRead).not.toHaveBeenCalled()
    })

  it('never reuses a prior authorization or retries an unavailable batch through the legacy reader', async () => {
    const f = setup(12)
    const { binding } = (await f.read())!
    expect(await f.check(binding)).toBe(true)
    f.rows[0].status = 'archived'
    expect(await f.check(binding)).toBe(false)
    expect(f.findMany).toHaveBeenCalledTimes(3)
    f.findMany.mockRejectedValueOnce(Error('read failed'))
    await expect(f.check(binding)).rejects.toThrow('read failed')
    expect(f.findMany).toHaveBeenCalledTimes(4)
    expect(f.rootRead).not.toHaveBeenCalled()
  })

  it('checks the original source, order, time, memory and access before looking up any titles', async () => {
    const f = setup()
    const { binding } = (await f.read())!
    f.findMany.mockClear()
    expect(await f.check(binding, origin + 1800001)).toBe(false)
    f.account.assistantMemoryDisabled = true
    expect(await f.check(binding)).toBe(false)
    f.account.assistantMemoryDisabled = false
    f.source.outcome = 'cancelled'
    expect(await f.check(binding)).toBe(false)
    delete f.source.outcome
    f.source.bookCandidates!.books.reverse()
    expect(await f.check(binding)).toBe(false)
    f.source.bookCandidates!.books.reverse()
    f.studio.accountAllowed = async () => false
    expect(await f.check(binding)).toBe(false)
    expect(f.findMany).not.toHaveBeenCalled()
    expect(f.rootRead).not.toHaveBeenCalled()
  })
})
