import { describe, expect, it, vi } from 'vitest'
import { readPersistedEventBatches, readReplayFallback } from '../../api/lib/agent/events.js'

const db = vi.hoisted(() => ({ findFirst: vi.fn(), findMany: vi.fn(), query: vi.fn() }))
vi.mock('../../api/lib/prisma.js', () => ({ prisma: { agentRunEvent: db, $queryRaw: db.query } }))
vi.mock('../../api/lib/agent/studio-events.js', () => ({ studioEventsCommitted: vi.fn() }))

const owner = { userId: 'owner', sessionId: 'session', novelId: 'novel' }
const visible = { runId: 'run', run: owner, NOT: { type: { startsWith: 'review.replacement.' } } }
const row = (seq: number) => ({ seq, runId: 'run', type: 'message.start', payload: { seq, runId: 'run', type: 'message.start' } })

describe('paged replay', () => {
  it('checks the whole acknowledged prefix in the same bounded statement as ownership and the frozen tail', async () => {
    const scope = { id: 'run', ...owner, taskRootId: null }
    db.query.mockResolvedValueOnce([]).mockResolvedValueOnce([{ status: 'failed' }])
    expect(await readReplayFallback(scope, 567, 600)).toBeNull()
    expect(await readReplayFallback(scope, 0, 600)).toEqual({ status: 'failed' })
    expect(db.query).toHaveBeenCalledTimes(2)
    for (const [index, [template, ...params]] of db.query.mock.calls.entries()) {
      expect(params).toEqual(['run', 'owner', 'session', 'novel', null, 600, index ? 0 : 567])
      const sql = template.join('?').replace(/\s+/g, ' ')
      expect(sql).toContain('s.user_id = r.user_id AND s.novel_id = r.novel_id')
      expect(sql).toContain('n.author_id = r.user_id')
      expect(sql).toContain("g.kind = 'inline'")
      expect(sql).toContain('e.run_id = r.id AND e.seq <= ?')
      expect(sql.match(/ORDER BY e.seq DESC LIMIT 1/g)).toHaveLength(2)
      expect(sql).toContain("e.payload->'recoverable' = 'true'::jsonb")
      expect(sql).toContain("e.payload->'runId' = to_jsonb(e.run_id)")
      expect(sql).toContain("e.payload->'seq' = to_jsonb(e.seq)")
      expect(sql).toContain("e.payload->'type' = to_jsonb(e.type)")
      expect(sql).toContain("IS NOT TRUE ELSE e.type IN ('run.started', 'run.paused', 'run.finished')")
      expect(sql).toContain('boundary.started IS NOT TRUE')
    }
  })

  it('rejects invalid cursors and ambiguous error flags instead of treating them as recoverable', async () => {
    for (const seq of [-1, 0.5, Number.MAX_SAFE_INTEGER + 1]) {
      await expect(readPersistedEventBatches('run', seq, owner).next()).rejects.toThrow('游标')
    }
    for (const recoverable of [undefined, null, 1, 'true']) {
      db.findFirst.mockResolvedValueOnce({ seq: 7, type: 'error' })
      db.findMany.mockResolvedValueOnce([{ seq: 7, type: 'error', runId: 'run',
        payload: { runId: 'run', seq: 7, type: 'error', recoverable } }])
      await expect(readPersistedEventBatches('run', 0, owner).next()).rejects.toThrow('终态')
    }
  })

  it('pins the last seq, scopes every page and skips transient gaps', async () => {
    db.findFirst.mockResolvedValueOnce({ seq: 519, type: 'message.start' })
    db.findMany.mockResolvedValueOnce(Array.from({ length: 256 }, (_, i) => row(i * 2 + 5))).mockResolvedValueOnce([row(519)])
    const pages = readPersistedEventBatches('run', 3, owner)
    expect((await pages.next()).value).toHaveLength(256)
    expect((await pages.next()).value).toEqual([row(519).payload])
    expect((await pages.next()).done).toBe(true)
    expect(db.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { runId: 'run', run: owner } }))
    expect(db.findMany).toHaveBeenLastCalledWith({ where: { ...visible, seq: { gt: 515, lte: 519 } },
      orderBy: { seq: 'asc' }, take: 256 })
  })
  it('keeps private replacement evidence off the wire across all-private pages and a private tail', async () => {
    const observed = vi.fn()
    const evidence = (seq: number) => ({ seq, runId: 'run', type: 'review.replacement.' +
      ['authorized', 'claimed', 'observed', 'completed', 'failed'][seq % 5], payload: { value: 'private', hash: 'internal' } })
    db.findFirst.mockResolvedValueOnce({ seq: 262, type: 'review.replacement.observed' }).mockResolvedValueOnce({ seq: 259 })
    // Defense in depth if the database adapter were to ignore the exclusion.
    db.findMany.mockResolvedValueOnce(Array.from({ length: 256 }, (_, i) => evidence(i + 1)))
      .mockResolvedValueOnce([row(259)])
    const pages = readPersistedEventBatches('run', 0, owner, () => false, observed)
    expect((await pages.next()).value).toEqual([row(259).payload])
    expect((await pages.next()).done).toBe(true)
    expect(observed).toHaveBeenCalledWith(262)
    expect(db.findFirst).toHaveBeenLastCalledWith({ where: { ...visible, seq: { gt: 0, lt: 262 } },
      orderBy: { seq: 'desc' }, select: { seq: true } })
    expect(db.findMany).toHaveBeenLastCalledWith({ where: { ...visible, seq: { gt: 256, lte: 259 } },
      orderBy: { seq: 'asc' }, take: 256 })
    db.findMany.mockClear()
    db.findFirst.mockResolvedValueOnce({ seq: 262, type: 'review.replacement.observed' }).mockResolvedValueOnce(null)
    expect((await readPersistedEventBatches('run', 259, owner).next()).done).toBe(true)
    expect(db.findMany).not.toHaveBeenCalled()
  })

  it('rejects invalid identities, forged terminal events and non-progressing pages before exposing the batch', async () => {
    for (const bad of [
      { ...row(8), runId: 'other', payload: { ...row(8).payload, runId: 'other' } }, row(4), row(5), row(101),
      { ...row(8), payload: { ...row(8).payload, seq: 2000 } },
      { ...row(8), payload: { ...row(8).payload, runId: 'other' } },
      { ...row(8), payload: { ...row(8).payload, type: 'run.finished', status: 'succeeded' } },
      { ...row(8), type: 'run.finished', payload: { ...row(8).payload, type: 'run.finished', status: 'succeeded' } },
    ]) {
      db.findFirst.mockResolvedValueOnce({ seq: 100, type: 'message.start' })
      db.findMany.mockResolvedValueOnce([row(5), bad])
      await expect(readPersistedEventBatches('run', 3, owner).next()).rejects.toThrow()
    }
  })

  it('does not fetch another batch after a disconnect or hide permission loss and query failures', async () => {
    db.findFirst.mockResolvedValue({ seq: 100, type: 'message.start' })
    db.findMany.mockResolvedValueOnce([row(12)])
    let closed = false
    const pages = readPersistedEventBatches('run', 0, owner, () => closed)
    await pages.next()
    closed = true
    db.findMany.mockClear()
    expect((await pages.next()).done).toBe(true)
    expect(db.findMany).not.toHaveBeenCalled()
    db.findMany.mockResolvedValueOnce([])
    await expect(readPersistedEventBatches('run', 0, owner).next()).rejects.toThrow('归属')
    db.findMany.mockRejectedValueOnce(new Error('interrupted'))
    await expect(readPersistedEventBatches('run', 0, owner).next()).rejects.toThrow('interrupted')
  })
})
