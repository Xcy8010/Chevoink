import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Prisma } from '@prisma/client'
import { renamePrivateBook } from '../../api/lib/ink-assistant/book-rename.js'

const controls = vi.hoisted(() => ({
  governance: vi.fn(async () => {}),
  rules: vi.fn<() => Promise<{ toolName: string; permission: string }[]>>(async () => []),
}))
vi.mock('../../api/lib/governance-access.js', () => ({ assertGovernanceAllowed: controls.governance }))
vi.mock('../../api/lib/agent/personalization.js', () => ({ readPersonalizationRules: controls.rules }))
const at = new Date('2026-12-18T00:00:00Z')
const row = { id: 'book', title: '雾港来信', displayTitle: null, updatedAt: at, status: 'draft', visibility: 'private' }
function data(next: typeof row | null = row, count = 1) {
  const findFirst = vi.fn(async () => next)
  const updateMany = vi.fn(async () => ({ count }))
  return { findFirst, updateMany, tx: { novel: { findFirst, updateMany } } as unknown as Prisma.TransactionClient }
}
beforeEach(() => {
  controls.rules.mockResolvedValue([])
  controls.governance.mockResolvedValue(undefined)
})

describe('actual private draft metadata transaction', () => {
  it('writes both titles only with the real author, current status and comparing revision', async () => {
    const f = data()
    expect(await renamePrivateBook(f.tx, 'a', 'book', '潮汐留言')).toEqual({ kind: 'renamed', book: { novelId: 'book', title: '潮汐留言' } })
    expect(controls.governance).toHaveBeenCalledWith('a', 'agent', f.tx)
    expect(f.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'book', authorId: 'a', status: { not: 'archived' } } }))
    expect(f.updateMany).toHaveBeenCalledExactlyOnceWith({
      where: { id: 'book', authorId: 'a', status: 'draft', visibility: 'private', title: '雾港来信', displayTitle: null, updatedAt: at },
      data: { title: '潮汐留言', displayTitle: '潮汐留言' },
    })
  })
  it.each([null, { ...row, visibility: 'public' }, { ...row, status: 'published' }])('never changes an inaccessible, published or public work', async current => {
    const f = data(current)
    expect((await renamePrivateBook(f.tx, 'a', 'book', '潮汐留言')).kind).toBe(current ? 'not_private' : 'denied')
    expect(f.updateMany).not.toHaveBeenCalled()
  })
  it('respects deny; permission ask returns a real old-version snapshot without writing before confirmation', async () => {
    const f = data()
    controls.rules.mockResolvedValue([{ toolName: 'novel_rename', permission: 'deny' }])
    expect((await renamePrivateBook(f.tx, 'a', 'book', '新书名')).kind).toBe('denied')
    controls.rules.mockResolvedValue([{ toolName: 'novel_rename', permission: 'ask' }])
    const pending = await renamePrivateBook(f.tx, 'a', 'book', '新书名')
    if (pending.kind !== 'confirm') throw Error(pending.kind)
    expect(f.updateMany).not.toHaveBeenCalled()
    expect((await renamePrivateBook(f.tx, 'a', 'book', '新书名', { ...pending.before, updatedAt: '2026-12-17T00:00:00Z' })).kind).toBe('stale')
    expect(f.updateMany).not.toHaveBeenCalled()
    expect((await renamePrivateBook(f.tx, 'a', 'book', '新书名', pending.before)).kind).toBe('renamed')
    expect(f.updateMany).toHaveBeenCalledOnce()
  })
  it('does not claim success when a concurrent write wins the compare and update', async () => {
    const f = data(row, 0)
    expect((await renamePrivateBook(f.tx, 'a', 'book', '新书名')).kind).toBe('stale')
    expect(f.updateMany).toHaveBeenCalledOnce()
  })
  it('is a no-op when both persisted titles are already the selected title', async () => {
    const f = data({ ...row, title: '新书名', displayTitle: '新书名' })
    expect((await renamePrivateBook(f.tx, 'a', 'book', '新书名')).kind).toBe('unchanged')
    expect(f.updateMany).not.toHaveBeenCalled()
  })
})
