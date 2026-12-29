import { afterEach, describe, expect, it, vi } from 'vitest'
import { formatDurableToolObservation, runtimeJson, type RuntimeTx } from '../../api/lib/agent/runtime-common.js'
import { verifyToolObservations } from '../../api/lib/agent/runtime-tool-observations.js'
import { encodeFrame, expandFrame, frameBlockSize, frameDelta, frameRange, storageDelta,
  writeDeltaEnabled } from '../../api/lib/agent/runtime-frame-storage.js'
import { verifyExecutionFrame, verifySnapshotContent } from '../../api/lib/agent/runtime-state.js'
import { materializeExecutionFrames } from '../../scripts/lib/materialize-agent-frames.js'

const root = 'synthetic-root'
const original = { version: 1, turn: 0, nextOperationSequence: 0, checkpointIndex: 0, phase: 'idle', pendingOperationId: null,
  messages: [{ role: 'system', content: '合成测试'.repeat(2000) }, { role: 'user', content: 'first' }], successfulToolSignatures: ['a', 'b'] }
const base = { revision: 0, snapshotHash: runtimeJson(original).hash, state: original }
const next = { ...original, messages: [original.messages[0], { role: 'user', content: 'replaced' }], successfulToolSignatures: ['a', 'c'] }

function sample() {
  vi.stubEnv('AGENT_FRAME_DELTA_PERCENT', '100')
  const saved = runtimeJson(next)
  const body = encodeFrame(root, 1, saved.value, next, base)
  const delta = frameDelta(root, 1, body)!
  const event = (revision: number, snapshotHash: string, previousHash: string | null) => ({
    taskRootId: root, runId: 'run', type: 'execution.state.saved', eventKey: 'state:' + root + ':' + revision,
    payload: { revision, previousHash, snapshotHash },
  })
  const first = { taskRootId: root, revision: 0, originRunId: 'run', snapshot: original, snapshotHash: base.snapshotHash,
    previousHash: null, head: 1, event: event(0, base.snapshotHash, null) }
  const last = { ...first, revision: 1, snapshot: body, snapshotHash: saved.hash, previousHash: base.snapshotHash,
    event: event(1, saved.hash, base.snapshotHash) }
  return { first, last, body, delta, saved }
}

afterEach(() => vi.unstubAllEnvs())

describe('execution frame storage', () => {
  it('stores full snapshots by default while retaining reads of already committed deltas', () => {
    const { saved, body, delta } = sample()
    vi.stubEnv('AGENT_FRAME_DELTA_PERCENT', undefined)
    expect(writeDeltaEnabled(root)).toBe(false)
    expect(encodeFrame(root, 1, saved.value, next, base)).toBe(saved.value)
    expect(verifySnapshotContent(expandFrame(body, delta, base), saved.hash)).toEqual(next)
  })

  it('has a stable task rollout, full initial and periodic checkpoints, and bounded trades for high churn', () => {
    expect(writeDeltaEnabled(root, '100')).toBe(true)
    for (const invalid of ['0', '', '-1', '101', '10%', '0.5']) expect(writeDeltaEnabled(root, invalid)).toBe(false)
    const rollout = Array.from({ length: 100 }, (_, i) => writeDeltaEnabled(root, String(i + 1)))
    expect(rollout).toEqual([...rollout].sort())
    const { saved } = sample()
    expect(encodeFrame(root, 0, saved.value, next)).toBe(saved.value)
    expect(encodeFrame(root, frameBlockSize, saved.value, next, { ...base, revision: frameBlockSize - 1 })).toBe(saved.value)
    const large = { ...next, reportDraft: 'x'.repeat(130_000) }
    const changed = runtimeJson(large).value
    expect(encodeFrame(root, 1, changed, large, base)).toBe(changed)
    const tiny = { ...next, messages: [next.messages[1]] }
    const small = runtimeJson(tiny).value
    expect(encodeFrame(root, 1, small, tiny, base)).toBe(small)
    vi.stubEnv('AGENT_FRAME_DELTA_PERCENT', '0')
    expect(encodeFrame(root, 1, saved.value, next, base)).toBe(saved.value)
  })

  it('handles replacements and appends without referring to any previous delta', () => {
    const { body, delta, saved } = sample()
    expect(delta).toMatchObject({ messages: 1, signatures: 1, baseRevision: 0 })
    expect(verifySnapshotContent(expandFrame(body, delta, base), saved.hash)).toEqual(next)
    const later = { ...next, messages: [...next.messages, { role: 'assistant', content: 'done' }] }
    const full = runtimeJson(later)
    const encoded = encodeFrame(root, 2, full.value, later, { revision: 1, snapshotHash: saved.hash, state: next, [storageDelta]: delta })
    const marker = frameDelta(root, 2, encoded)!
    expect(marker.baseRevision).toBe(0)
    expect(verifySnapshotContent(expandFrame(encoded, marker, base), full.hash)).toEqual(later)
    expect(original.messages[1].content).toBe('first')
  })

  it('rejects foreign, malformed, stale, unbounded or injected references and altered SQL-visible fields', () => {
    const { body, delta, saved } = sample()
    const envelope = body as object
    for (const override of [{ taskRootId: 'other' }, { revision: 2 }, { version: 2 }, { baseRevision: 1 }, { baseRevision: -1 },
      { messages: 1.5 }, { messages: 0, signatures: 0 }, { path: '__proto__' }]) {
      expect(() => frameDelta(root, 1, { ...envelope, frameDelta: { ...delta, ...override } })).toThrow()
    }
    expect(() => frameDelta(root, 17, { frameDelta: { ...delta, revision: 17 } })).toThrow()
    expect(() => frameRange(0, 16)).toThrow()
    for (const override of [{ messages: 3 }, { signatures: 3 }, { baseHash: 'f'.repeat(64) }]) {
      const marker = { ...delta, ...override }
      expect(() => expandFrame({ ...envelope, frameDelta: marker }, marker, base)).toThrow()
    }
    expect(() => expandFrame(body, delta)).toThrow()
    for (const override of [{ messages: {} }, { successfulToolSignatures: null }, JSON.parse('{"__proto__":{"injected":true}}')]) {
      expect(() => expandFrame({ ...envelope, ...override }, delta, base)).toThrow()
    }
    const forged = { ...envelope, phase: 'awaiting_operation', pendingOperationId: 'other' }
    expect(() => verifySnapshotContent(expandFrame(forged, delta, base), saved.hash)).toThrow()
    expect({}).not.toHaveProperty('injected')
  })

  it('re-reads checkpoint contents, the event, origin and predecessor on each verified recovery', async () => {
    const { first, last } = sample()
    const anchor = { revision: 0, previousHash: null, snapshotHash: base.snapshotHash, predecessor: null,
      stamp: 'one', body: JSON.stringify(original), event: first.event.payload }
    const rows = [anchor]
    const tx = { agentExecutionFrame: { findUnique: async () => base }, agentExecutionOutbox: { findUnique: async () => last.event },
      $queryRaw: vi.fn(async () => rows) } as unknown as RuntimeTx
    const read = () => verifyExecutionFrame(tx, root, 1, { ...last, createdAt: new Date() } as Parameters<typeof verifyExecutionFrame>[3])
    expect(await read()).toMatchObject({ state: next, snapshot: next })
    expect(tx.$queryRaw).toHaveBeenCalledOnce()
    last.event.runId = 'different'
    await expect(read()).rejects.toMatchObject({ code: 'RUNTIME_RECEIPT_INVALID' })
    last.event.runId = 'run'
    rows[0] = { ...anchor, body: JSON.stringify(next) }
    await expect(read()).rejects.toMatchObject({ code: 'RUNTIME_RECEIPT_INVALID' })
    rows[0] = { ...anchor, event: last.event.payload }
    await expect(read()).rejects.toMatchObject({ code: 'RUNTIME_RECEIPT_INVALID' })
    rows.length = 0
    await expect(read()).rejects.toMatchObject({ code: 'RUNTIME_RECEIPT_INVALID' })
  })

  it('checks checkpoint tuple identity on warm reads and batches the two dependent bodies on a miss', async () => {
    vi.stubEnv('AGENT_FRAME_DELTA_PERCENT', '100')
    const action = 'chapter_read', output = 'synthetic result', operationId = 'op', callId = 'call'
    const pending = { ...original, phase: 'awaiting_operation', nextOperationSequence: 1, pendingOperationId: operationId }
    const reduced = { ...pending, phase: 'idle', pendingOperationId: null, messages: [...original.messages,
      { role: 'tool', toolCallId: callId, content: formatDurableToolObservation(action, output) }] }
    const rows = [original, pending, reduced].map((state, revision, all) => {
      const previous = revision ? runtimeJson(all[revision - 1]).hash : null
      const { value, hash } = runtimeJson(state)
      return { revision, stamp: 'v' + revision, hash, previous, predecessor: previous,
        event: { revision, previousHash: previous, snapshotHash: hash },
        body: JSON.stringify(encodeFrame(root, revision, value, state, base)) }
    })
    const stamps = () => rows.map(({ revision, stamp, hash, previous, predecessor, event }) =>
      ({ revision, stamp, hash, previous, predecessor, event }))
    const bodies = () => rows.slice(1)
    const anchors = () => rows.slice(0, 2).map(row => ({ ...row, snapshotHash: row.hash,
      previousHash: row.previous, body: row.revision ? null : row.body }))
    const query = vi.fn().mockImplementationOnce(stamps).mockImplementationOnce(bodies).mockImplementationOnce(anchors)
      .mockImplementationOnce(stamps).mockImplementationOnce(stamps).mockImplementationOnce(bodies).mockImplementationOnce(anchors)
    const read = () => verifyToolObservations({ $queryRaw: query } as unknown as RuntimeTx, root, [
      { sourceRevision: 0, operationId, callId, action, output, resultHash: runtimeJson({ output }).hash },
    ])
    expect(await read()).toEqual(new Set([operationId]))
    expect(query).toHaveBeenCalledTimes(3)
    expect(await read()).toEqual(new Set([operationId]))
    expect(query).toHaveBeenCalledTimes(4)
    rows[0].stamp = 'updated'
    rows[0].body = JSON.stringify(next)
    await expect(read()).rejects.toMatchObject({ code: 'RUNTIME_RECEIPT_INVALID' })
    expect(query).toHaveBeenCalledTimes(7)
  })

  it('expands offline records only in order, with complete heads, valid origins and unchanged logical hashes', async () => {
    const { first, last, saved } = sample()
    async function materialize(...rows: unknown[]) {
      async function* input() { for (const row of rows) yield JSON.stringify(row) }
      const output = []
      for await (const line of materializeExecutionFrames(input())) output.push(JSON.parse(line))
      return output
    }
    expect(await materialize(first, last)).toEqual([{ taskRootId: root, revision: 1, snapshotHash: saved.hash, snapshot: next }])
    for (const rows of [[first], [last], [first, first], [first, { ...last, originRunId: 'other' }],
      [first, { ...last, snapshot: original }], [first, { ...last, previousHash: null }]]) {
      await expect(materialize(...rows)).rejects.toThrow()
    }
  })
})
