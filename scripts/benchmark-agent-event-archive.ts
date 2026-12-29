import assert from 'node:assert/strict'
import { exactDelta, packJournalDelta, readJournalEvent } from '../api/lib/agent/event-archive-codec.js'

// Synthetic journal only, no database client, env loader, account or model.
for (const width of [1, 12, 1024]) {
  const count = width === 1024 ? 1024 : 8192
  let before = 0, after = 0, converted = 0
  const start = performance.now()
  for (let i = 0; i < count; i++) {
    const runId = 'r'.repeat(36), seq = i + 2, createdAt = new Date(1750000000000 + i)
    const type = i % 2 ? 'text.delta' : 'reasoning.delta'
    const payload = { runId, seq, type, ts: createdAt.toISOString(), messageId: 'm'.repeat(36),
      delta: '甲乙丙丁'.repeat(Math.ceil(width / 4)).slice(0, width), ...(i % 2 ? {} : { activity: true }) }
    const row = { id: 'synthetic-' + i, runId, seq, createdAt, type, payload }
    const part = exactDelta(row)
    assert.ok(part)
    const packed = packJournalDelta(row, part)
    before += Buffer.byteLength(JSON.stringify(payload))
    after += Buffer.byteLength(JSON.stringify(packed ?? payload))
    if (packed) converted++
    assert.deepStrictEqual(readJournalEvent({ ...row, payload: packed ?? payload }), payload)
  }
  console.log(JSON.stringify({ width, count, converted, jsonBytesBefore: before, jsonBytesAfter: after,
    elapsedMs: Math.round(performance.now() - start) }))
}
