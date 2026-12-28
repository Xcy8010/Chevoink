import { createHash } from 'node:crypto'
import { z } from 'zod'
import type { PrismaClient } from '@prisma/client'
import { isDeviceSessionActive } from '../auth-session.js'
import { decryptSecret, encryptSecret } from '../secret-box.js'
import { sendBrowserNotice, subscription, vapidConfig, type Notice, type PushNotice } from './push-transport.js'

const binding = z.string().regex(/^[0-9a-f]{64}$/)
export const noticeClaim = z.strictObject({ binding })
export const noticeSetting = z.discriminatedUnion('mode', [
  z.strictObject({ binding, mode: z.literal('off') }),
  z.strictObject({ binding, mode: z.literal('page') }),
  z.strictObject({ binding, mode: z.literal('push'), subscription }),
])
type Device = { deviceId: string; userId: string; tokenVersion: number }
// Concurrency precondition for a UI flow which can outlive the login
// (permission prompt, delayed worker activation). Not an authorization token.
function loginTag({ deviceId, userId, tokenVersion }: Device) {
  return createHash('sha256').update(JSON.stringify(['ink', userId, deviceId, tokenVersion])).digest('hex')
}
type Pending = Device & { turnId: string; endpoint: string | null; attempts: number; queuedAt: Date }
type Deliver = (owner: string, id: string, present: boolean, deviceQuiet: boolean) => Promise<Notice | null>
type Options = {
  allow: (userId: string) => Promise<unknown>
  decision: Deliver
  present?: (owner: string) => boolean
  active?: (device: Device) => Promise<boolean>
  push?: typeof sendBrowserNotice
  config?: typeof vapidConfig
}

// Keep a primary kind understood by existing clients whenever possible.
// Only three fixed signals can cross the device boundary, never an ID or text.
function summary(kinds: Set<Notice['kind']>): { kind: Notice['kind'] | 'both'; result?: true } | null {
  const agreed = kinds.has('agreed')
  const kind = kinds.has('attention') ? agreed ? 'both' : 'attention' : agreed ? 'agreed' : kinds.has('result') ? 'result' : null
  if (!kind) return null
  return { kind, ...(kind !== 'result' && kinds.has('result') && { result: true as const }) }
}

export function inkNotices(db: PrismaClient, deps: Options) {
  const active = deps.active ?? (device => isDeviceSessionActive(device, db))
  const push = deps.push ?? sendBrowserNotice
  const config = deps.config ?? vapidConfig
  async function preference({ deviceId, userId, tokenVersion }: Device) {
    const [row] = await db.$queryRaw<{ remote: boolean }[]>`
      SELECT secret IS NOT NULL AS remote FROM ink_assistant_devices
      WHERE owner = ${userId} AND device = ${deviceId} AND version = ${tokenVersion}
    `
    return { owner: userId, binding: loginTag({ userId, deviceId, tokenVersion }),
      mode: row ? row.remote ? 'push' : 'page' : 'off', publicKey: config()?.publicKey ?? null }
  }

  async function enroll(device: Device, setting: z.infer<typeof noticeSetting>) {
    const { deviceId, userId, tokenVersion } = device
    if (setting.binding !== loginTag(device)) return { ok: false }
    if (setting.mode !== 'off' && !await active(device)) return { ok: false }
    const target = setting.mode === 'push' ? setting.subscription : null
    if (target && !config()) return { ok: false }
    const hash = target && createHash('sha256').update(target.endpoint).digest('hex')
    const cipher = target && encryptSecret(JSON.stringify(target))
    return db.$transaction(async tx => {
      const [row] = await tx.$queryRaw<{ adopted: boolean }[]>`
        SELECT data->>'profile' IS NOT NULL AS adopted FROM ink_assistant_accounts WHERE owner = ${userId} FOR UPDATE
      `
      if (setting.mode !== 'off' && !row?.adopted) return { ok: false }
      await tx.$executeRaw`DELETE FROM ink_assistant_devices WHERE owner = ${userId} AND device = ${deviceId}`
      if (setting.mode === 'off') return { ok: true }
      // Do not steal another account's destination. A new browser session
      // gets a new subscription after the old subscription is released.
      await tx.$executeRaw`
        INSERT INTO ink_assistant_devices (owner, device, version, endpoint_key, secret)
        VALUES (${userId}, ${deviceId}, ${tokenVersion}, ${hash}, ${cipher})
      `
      return { ok: true }
    })
  }
  async function resolve(item: Pending) {
    if (!await active(item)) return null
    await deps.allow(item.userId)
    return deps.decision(item.userId, item.turnId, deps.present?.(item.userId) ?? false, false)
  }

  // Destructive reads are confined to the outbox. The conversation and its
  // unread counter are independent. A failed OS alert never re-runs work.
  async function take(device: Device, expected: string, acceptsResults = true) {
    if (expected !== loginTag(device)) return null
    const rows = await db.$queryRaw<Pending[]>`
      SELECT n.owner AS "userId", n.device AS "deviceId", d.version AS "tokenVersion", n.turn_id AS "turnId"
      FROM ink_assistant_notices n JOIN ink_assistant_devices d ON d.owner = n.owner AND d.device = n.device
      WHERE n.owner = ${device.userId} AND n.device = ${device.deviceId} AND NOT n.is_push
        AND d.version = ${device.tokenVersion} AND n.ready_at <= now() AND n.queued_at >= now() - interval '5 minutes'
      ORDER BY n.ready_at LIMIT 64
    `
    const resolved = new Map<string, Notice['kind']>()
    const eligible: string[] = []
    for (const item of rows) {
      const notice = await resolve(item)
      // Legacy tabs treat an unknown kind as a time reminder. Leave result
      // rows for a newer tab or ordinary expiry without touching chat unread.
      if (notice?.kind === 'result' && !acceptsResults) continue
      eligible.push(item.turnId)
      if (notice) resolved.set(item.turnId, notice.kind)
    }
    if (!eligible.length) return null
    // Validate before consuming. Concurrent tabs can both read, only one
    // receives a given row. Summarize the events without exposing content.
    const claimed = await db.$queryRaw<{ id: string }[]>`
      DELETE FROM ink_assistant_notices n USING ink_assistant_devices d
      WHERE n.owner = ${device.userId} AND n.device = ${device.deviceId} AND NOT n.is_push
        AND d.owner = n.owner AND d.device = n.device AND d.version = ${device.tokenVersion}
        AND n.turn_id = ANY(${eligible}::uuid[]) RETURNING n.turn_id AS id
    `
    const kinds = new Set(claimed.flatMap(({ id }) => resolved.get(id) ?? []))
    return summary(kinds)
  }

  async function defer(item: Pending) {
    // Only a failed preflight or an explicit rate limit can return to this
    // same subscription. A reset, sign-out or destination change wins.
    if (item.attempts >= 2) return
    await db.$executeRaw`
      INSERT INTO ink_assistant_notices(owner, device, turn_id, is_push, ready_at, queued_at, attempts)
      SELECT d.owner, d.device, t.id, true, now() + ${item.attempts === 0 ? 30 : 90} * interval '1 second',
        ${item.queuedAt}, ${item.attempts + 1}
      FROM ink_assistant_devices d JOIN ink_assistant_turns t ON t.owner = d.owner
      WHERE d.owner = ${item.userId} AND d.device = ${item.deviceId} AND d.version = ${item.tokenVersion}
        AND d.endpoint_key = ${item.endpoint} AND t.id = ${item.turnId}::uuid
        AND ${item.queuedAt} >= now() - interval '5 minutes'
      ON CONFLICT DO NOTHING
    `
  }

  async function send(items: Pending[]) {
    const ready: Pending[] = []
    const kinds = new Set<Notice['kind']>()
    for (const item of items) {
      try {
        const notice = await resolve(item)
        if (!notice) continue
        ready.push(item)
        kinds.add(notice.kind)
      } catch { await defer(item).catch(() => {}) }
    }
    const combined = summary(kinds)
    if (!combined) return
    const item = ready[0]
    const packet: PushNotice = { turnId: item.turnId,
      ...(combined.kind === 'both' ? { kind: 'attention', agreed: true } : { kind: combined.kind }),
      ...(combined.result && { result: true }) }
    let posted = false
    try {
      const [target] = await db.$queryRaw<{ secret: string }[]>`
        SELECT secret FROM ink_assistant_devices WHERE owner = ${item.userId} AND device = ${item.deviceId}
          AND endpoint_key = ${item.endpoint} AND version = ${item.tokenVersion}
      `
      if (!target || deps.present?.(item.userId)) return
      const destination = subscription.parse(JSON.parse(decryptSecret(target.secret)))
      posted = true
      const status = await push(destination, packet)
      if (status === 404 || status === 410) {
        await db.$executeRaw`
          DELETE FROM ink_assistant_devices WHERE owner = ${item.userId} AND device = ${item.deviceId} AND secret = ${target.secret}
        `
      }
      if (status !== 429) return
    } catch {
      if (posted) return // Unknown delivery. Never replay a possible notification.
    }
    await Promise.allSettled(ready.map(defer))
  }

  async function tick() {
    await db.$executeRaw`
      DELETE FROM ink_assistant_notices WHERE (owner, device, turn_id) IN
        (SELECT owner, device, turn_id FROM ink_assistant_notices WHERE queued_at < now() - interval '5 minutes'
          LIMIT 128 FOR UPDATE SKIP LOCKED)
    `
    if (!config()) return
    const rows = await db.$queryRaw<Pending[]>`
      WITH candidates AS (
        SELECT owner, device, turn_id FROM ink_assistant_notices WHERE is_push
          AND ready_at <= now() AND queued_at >= now() - interval '5 minutes'
        ORDER BY ready_at LIMIT 16 FOR UPDATE SKIP LOCKED
      )
      DELETE FROM ink_assistant_notices n USING candidates c, ink_assistant_devices d
      WHERE n.owner = c.owner AND n.device = c.device AND n.turn_id = c.turn_id
        AND d.owner = n.owner AND d.device = n.device AND d.secret IS NOT NULL
      RETURNING n.owner AS "userId", n.device AS "deviceId", d.version AS "tokenVersion",
        d.endpoint_key AS endpoint, n.turn_id AS "turnId", n.queued_at AS "queuedAt", n.attempts
    `
    const groups = new Map<string, Pending[]>()
    for (const row of rows) {
      const key = JSON.stringify([row.userId, row.deviceId, row.tokenVersion, row.endpoint])
      const group = groups.get(key)
      if (group) group.push(row)
      else groups.set(key, [row])
    }
    const batches = [...groups.values()]
    for (let i = 0; i < batches.length; i += 4) await Promise.allSettled(batches.slice(i, i + 4).map(send))
  }
  return { preference, enroll, take, tick }
}
