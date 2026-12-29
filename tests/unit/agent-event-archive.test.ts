import { brotliCompressSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { archiveDeltaBytes, exactDelta, packJournalDelta, readJournalEvent } from '../../api/lib/agent/event-archive-codec.js'
import { planEventPage, verifyEventChange, type StoredEvent } from '../../scripts/lib/agent-event-page.js'

const createdAt = new Date('2026-01-15T04:02:01.003Z')
const runId = 'synthetic-run'.repeat(3), messageId = 'synthetic-message'
const row = (seq: number, type: string, body: object): StoredEvent => ({
  id: 'event-' + seq, seq, type, runId, createdAt, bytes: 256,
  payload: { runId, seq, type, ts: createdAt.toISOString(), messageId, ...body },
})
const start = row(2, 'message.start', { role: 'assistant' })
const a = row(4, 'text.delta', { delta: '一' }), b = row(7, 'text.delta', { delta: '💡' })
const c = row(3, 'reasoning.delta', { delta: ' ', activity: true })
const end = row(8, 'text.final', { text: '一💡', asReasoning: false })
const page = [start, c, a, b, end]
const authority = { id: messageId, text: ['一💡'], reasoning: [' '] }

describe('self-contained legacy event storage', () => {
  it.each([a, c, row(6, 'reasoning.delta', { delta: '\uFEFF👩‍💻\n'.repeat(300) })])('restores exact deltas and binds every row key', original => {
    const packed = packJournalDelta(original, exactDelta(original)!)!
    expect(packed).toBeTruthy()
    const saved = { ...original, payload: JSON.parse(JSON.stringify(packed)) }
    expect(readJournalEvent(saved)).toStrictEqual(original.payload)
    expect(JSON.stringify(packed).length).toBeLessThan(JSON.stringify(original.payload).length)
    for (const change of [{ id: 'foreign' }, { seq: 99 }, { createdAt: new Date(0) }, { type: 'tool.call' }, { runId: 'foreign' }]) {
      expect(() => readJournalEvent({ ...saved, ...change })).toThrow('归档校验失败')
    }
    for (let index = 0; index < packed.length; index++) {
      const edited = [...packed]
      edited[index] = String(edited[index]) + 'x'
      expect(() => readJournalEvent({ ...saved, payload: edited })).toThrow('归档校验失败')
    }
  })
  it('checks every uncompressed identity without normalizing or leaking private envelopes', () => {
    for (const payload of [null, 'string', {}, { ...a.payload as object, seq: 9 },
      { ...a.payload as object, runId: 'other' }, { ...a.payload as object, type: 'run.finished' }]) {
      expect(() => readJournalEvent({ ...a, payload })).toThrow('归档校验失败')
    }
    expect(() => readJournalEvent(row(4, 'review.replacement.observed', { value: 'secret' }))).toThrow('归档校验失败')
  })

  it('rejects oversized expansion and does not accept extra keys or malformed events', () => {
    const packed = packJournalDelta(a, exactDelta(a)!)!
    packed[3] = 2
    packed[4] = brotliCompressSync('x'.repeat(archiveDeltaBytes + 1)).toString('base64')
    expect(() => readJournalEvent({ ...a, payload: packed })).toThrow('归档校验失败')
    for (const extra of [{ unexpected: true }, { activity: true }, { messageId: '' }, { delta: '' }, { ts: '2026-01-15' },
      { delta: 'x'.repeat(archiveDeltaBytes + 1) }, { seq: 77 }, { runId: 'other' }]) {
      expect(exactDelta(row(4, 'text.delta', { delta: '一', ...extra }))).toBeNull()
    }
    for (const type of ['tool.call','tool.result','run.finished','execution.state.saved','text.final','permission.ask']) {
      const protectedRow = row(5, type, {})
      expect(exactDelta(protectedRow)).toBeNull()
      expect(readJournalEvent(protectedRow)).toBe(protectedRow.payload)
    }
  })
  it('checks all chunks, matching message owner and exact final, including non-contiguous seq', () => {
    const plan = planEventPage(page, authority, 'archive')
    expect(plan.changes.map(change => change.row.seq)).toEqual([3,4,7])
    expect(planEventPage(page, undefined, 'archive').changes).toHaveLength(0)
    expect(planEventPage(page, { ...authority, id: 'elsewhere' }, 'archive').changes).toHaveLength(0)
    for (const partial of [[start,b,end],[start,b,a,end],[start,a,b],[start,a,b,end,end],
      [start,a,b,row(8,'text.final',{ text: 'different', asReasoning: false })]]) {
      expect(planEventPage(partial, authority, 'archive').changes).toHaveLength(0)
    }
    expect(planEventPage([start,c], { ...authority, reasoning: [' ', ' '] }, 'archive').changes).toHaveLength(0)
    expect(planEventPage([start,c], { ...authority, reasoning: ['other'] }, 'archive').changes).toHaveLength(0)
    const saved = page.map(original => {
      const change = plan.changes.find(item => item.row === original)
      if (!change) return original
      const next = { ...original, payload: change.next }
      verifyEventChange(change, next)
      expect(() => verifyEventChange(change, { ...next, id: 'other' })).toThrow('回读')
      return next
    })
    expect(planEventPage(saved, authority, 'archive').changes).toHaveLength(0)
    expect(planEventPage(saved, undefined, 'verify').stats.archived).toBe(3)
    expect(planEventPage(saved, authority, 'restore').changes.map(change => change.next)).toEqual([c.payload,a.payload,b.payload])
  })
})
