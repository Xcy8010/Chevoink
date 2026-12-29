import { createHash } from 'node:crypto'
import { brotliCompressSync, brotliDecompressSync, constants } from 'node:zlib'
import { isDeepStrictEqual } from 'node:util'
import type { AgentStreamEvent } from '../../../shared/contracts/index.js'

export type JournalRow = { id: string; runId: string; seq: number; createdAt: Date; type: string; payload: unknown }
export type JournalDelta = Extract<AgentStreamEvent, { type: 'text.delta' | 'reasoning.delta' }>
export const archiveDeltaBytes = 16 * 1024
export const deltaTypes = ['text.delta', 'reasoning.delta'] as const
const marker = 'ae1'

function invalid(): never {
  throw new Error('运行事件归档校验失败，请核对原始备份。')
}

function isDelta(row: JournalRow): row is JournalRow & { type: JournalDelta['type'] } {
  return row.type === 'text.delta' || row.type === 'reasoning.delta'
}

// Exact original fields, in fixed order, bound to immutable row identity. No
// dependency on the continued existence or authorization of another message.
function checksum(row: JournalRow, event: JournalDelta, flags: number, stored: string) {
  return createHash('sha256').update(JSON.stringify([marker, row.id, row.createdAt.getTime(),
    event.runId, event.seq, event.type, event.ts, event.messageId, event.delta, flags, stored])).digest('base64url')
}

function expand(row: JournalRow, ms: number, messageId: string, delta: string, active: boolean): JournalDelta {
  if (!isDelta(row) || !Number.isSafeInteger(ms) || Math.abs(ms) > 8640000000000000
    || typeof messageId !== 'string' || !messageId || messageId.length > 64
    || typeof delta !== 'string' || !delta || Buffer.byteLength(delta) > archiveDeltaBytes
    || active && row.type !== 'reasoning.delta') invalid()
  const base = { runId: row.runId, seq: row.seq, ts: new Date(ms).toISOString(), messageId, delta }
  return row.type === 'text.delta' ? { ...base, type: 'text.delta' }
    : { ...base, type: 'reasoning.delta', ...(active ? { activity: true as const } : {}) }
}

// Protocol 0 stores private authorization, claim, observation, completion and
// failure receipts in the journal too. Only the replacement verifier reads them.
export function privateJournalType(type: string) {
  return type.startsWith('review.replacement.')
}

function identified(row: JournalRow): boolean {
  const body = row.payload as Record<string, unknown> | null
  return !!body && typeof body === 'object' && body.runId === row.runId
    && body.seq === row.seq && body.type === row.type
}

/** The array namespace is reserved for storage. Never leak a malformed
 * envelope to SSE or turn it into an empty/synthetic success. */
export function readJournalEvent(row: JournalRow): AgentStreamEvent {
  if (!row.runId || typeof row.type !== 'string' || !row.type || !Number.isSafeInteger(row.seq) || row.seq < 1
    || privateJournalType(row.type)) return invalid()
  if (!Array.isArray(row.payload)) {
    if (!identified(row)) return invalid()
    return row.payload as AgentStreamEvent
  }
  const [version, ms, messageId, flags, data, digest] = row.payload
  if (version !== marker || row.payload.length !== 6 || !Number.isInteger(flags) || flags < 0 || flags > 3
    || typeof data !== 'string' || data.length > archiveDeltaBytes) invalid()
  let delta = data
  if (flags & 2) {
    try {
      const bytes = brotliDecompressSync(Buffer.from(data, 'base64'), { maxOutputLength: archiveDeltaBytes })
      delta = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
    } catch { return invalid() }
  }
  const event = expand(row, ms, messageId, delta, Boolean(flags & 1))
  if (checksum(row, event, flags, data) !== digest) invalid()
  return event
}

/** Classify, never normalize, legacy records. Unknown fields and noncanonical
 * timestamps must survive unmodified even when an older writer used them. */
export function exactDelta(row: JournalRow): JournalDelta | null {
  if (!isDelta(row) || !Array.isArray(row.payload) && !identified(row)) return null
  const source = readJournalEvent(row)
  if (!source || (source.type !== 'text.delta' && source.type !== 'reasoning.delta')
    || typeof source.ts !== 'string' || typeof source.delta !== 'string' || !source.delta
    || Buffer.byteLength(source.delta) > archiveDeltaBytes || typeof source.messageId !== 'string'
    || !source.messageId || source.messageId.length > 64 || !Number.isFinite(Date.parse(source.ts))) return null
  const canonical = expand(row, Date.parse(source.ts), source.messageId, source.delta,
    row.type === 'reasoning.delta' && source.type === 'reasoning.delta' && source.activity === true)
  return isDeepStrictEqual(source, canonical) ? canonical : null
}

export function packJournalDelta(row: JournalRow, event: JournalDelta): (string | number)[] | null {
  const original = Buffer.byteLength(JSON.stringify(row.payload))
  let data = event.delta
  let flags = event.type === 'reasoning.delta' && event.activity ? 1 : 0
  if (Buffer.byteLength(data) >= 512) {
    const compressed = brotliCompressSync(data, { params: { [constants.BROTLI_PARAM_QUALITY]: 4 } }).toString('base64')
    if (compressed.length < Buffer.byteLength(data)) { data = compressed; flags |= 2 }
  }
  const packed = [marker, Date.parse(event.ts), event.messageId, flags, data, checksum(row, event, flags, data)]
  if (Buffer.byteLength(JSON.stringify(packed)) > original * 0.9) return null
  if (!isDeepStrictEqual(readJournalEvent({ ...row, payload: packed }), row.payload)) invalid()
  return packed
}
