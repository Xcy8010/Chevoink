import { performance } from 'node:perf_hooks'
import assert from 'node:assert/strict'

// No application environment, network, database or model input.
process.env.DOTENV_PATH = process.platform === 'win32' ? 'NUL' : '/dev/null'
delete process.env.DATABASE_URL
delete process.env.AGENT_FRAME_DELTA_PERCENT

const { runtimeJson } = await import('../api/lib/agent/runtime-common.js')
const { encodeFrame, frameDelta, expandFrame, storageDelta } = await import('../api/lib/agent/runtime-frame-storage.js')
const { verifySnapshotContent } = await import('../api/lib/agent/runtime-state.js')

const root = 'synthetic', frames = 913
let previous: Parameters<typeof encodeFrame>[4]
let checkpoint = { revision: -1, snapshotHash: '', text: '' }
let fullBytes = 0, defaultBytes = 0, storedBytes = 0, deltaCount = 0, encodeMs = 0, maxDistance = 0
const legacy: number[] = [], cold: number[] = []
const messages = [{ role: 'system', content: '合'.repeat(49_000) }]
for (let revision = 0; revision < frames; revision++) {
  if (revision) messages.push({ role: 'user', content: '测'.repeat(31) + revision })
  const state = { version: 1, phase: 'idle', turn: 0, nextOperationSequence: 0, checkpointIndex: 0,
    pendingOperationId: null, messages, successfulToolSignatures: [] }
  const full = runtimeJson(state)
  const text = JSON.stringify(full.value)
  fullBytes += Buffer.byteLength(text)
  delete process.env.AGENT_FRAME_DELTA_PERCENT
  const compatible = encodeFrame(root, revision, full.value, state, previous)
  assert.strictEqual(compatible, full.value)
  defaultBytes += Buffer.byteLength(JSON.stringify(compatible))
  process.env.AGENT_FRAME_DELTA_PERCENT = '100'
  const start = performance.now()
  const body = encodeFrame(root, revision, full.value, state, previous)
  encodeMs += performance.now() - start
  const stored = JSON.stringify(body)
  storedBytes += Buffer.byteLength(stored)
  const legacyStart = performance.now()
  const expected = verifySnapshotContent(JSON.parse(text), full.hash)
  legacy.push(performance.now() - legacyStart)
  const coldStart = performance.now()
  const parsed = JSON.parse(stored)
  const delta = frameDelta(root, revision, parsed)
  const expanded = delta ? expandFrame(parsed, delta, { ...checkpoint,
    state: verifySnapshotContent(JSON.parse(checkpoint.text), checkpoint.snapshotHash) }) : parsed
  const restored = verifySnapshotContent(expanded, full.hash)
  cold.push(performance.now() - coldStart)
  assert.deepStrictEqual(restored, expected)
  if (delta) {
    deltaCount++
    maxDistance = Math.max(maxDistance, revision - delta.baseRevision)
  } else checkpoint = { revision, snapshotHash: full.hash, text: stored }
  previous = { revision, state: restored, snapshotHash: full.hash, [storageDelta]: delta }
}
function summary(samples: number[]) {
  samples.sort((a, b) => a - b)
  return { p50: samples[Math.floor(samples.length / 2)], p95: samples[Math.floor(samples.length * 0.95)] }
}
assert.ok(deltaCount > 0)
console.info(JSON.stringify({ frames, deltaCount, fullBytes, defaultBytes, storedBytes, savedPercent: 100 * (1 - storedBytes / fullBytes),
  maxDistance, encodeMs, legacyReadMs: summary(legacy), coldReadMs: summary(cold), equivalent: true }))
