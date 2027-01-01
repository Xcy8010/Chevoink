import { randomUUID } from 'node:crypto'
import type { RequestHandler, Response } from 'express'

import { getSessionUserId, isDeviceSessionActive, requireDeviceIdentity } from './auth-session.js'
import { observeStudioChanges, type StudioChange } from './agent/studio-events.js'

type ConfigurationTopic = 'announcements' | 'models'
type Subscriber = { accessOnlyUntil?: number; pending: Map<string, string> }
type DeviceStreams = {
  key: string
  identity: Parameters<typeof isDeviceSessionActive>[0]
  tabs: Map<Response, Subscriber>
  timer?: NodeJS.Timeout
  checking: boolean
}
const connections = new Map<Response, DeviceStreams | null>()
const devices = new Map<string, Map<string, DeviceStreams>>()
const background = new WeakSet<Response>()

export function hasForegroundSession(userId: string) {
  for (const group of devices.get(userId)?.values() ?? []) {
    for (const res of group.tabs.keys()) {
      if (!background.has(res) && !res.destroyed && !res.writableEnded) return true
    }
  }
  return false
}
let heartbeat: ReturnType<typeof setInterval> | undefined
let unbindStudio: (() => void) | undefined

function subscribe(res: Response, { userId, deviceId, tokenVersion, accessOnlyUntil }: ReturnType<typeof requireDeviceIdentity>) {
  const owner = devices.get(userId) ?? new Map<string, DeviceStreams>()
  const key = JSON.stringify([deviceId, tokenVersion])
  const group = owner.get(key) ?? { key, identity: { userId, deviceId, tokenVersion }, tabs: new Map<Response, Subscriber>(), checking: false }
  group.tabs.set(res, { accessOnlyUntil, pending: new Map() })
  owner.set(key, group)
  devices.set(userId, owner)
  unbindStudio ??= observeStudioChanges(notifyInkStudioCommitted)
  return group
}

function detach(connection: Response) {
  const group = connections.get(connection)
  connections.delete(connection)
  if (group && group.tabs.delete(connection) && !group.tabs.size) {
    clearTimeout(group.timer)
    const owner = devices.get(group.identity.userId)!
    owner.delete(group.key)
    if (!owner.size) devices.delete(group.identity.userId)
  }
  if (!connections.size) {
    clearInterval(heartbeat)
    heartbeat = undefined
  }
  if (!devices.size) {
    unbindStudio?.()
    unbindStudio = undefined
  }
}

function send(response: Response, frame: string) {
  // A stalled browser can reconnect and fetch the latest data. Don't queue
  // heartbeats and updates behind a blocked connection.
  if (response.destroyed || response.writableEnded) return detach(response)
  try {
    if (response.write(frame)) return
  } catch { /* The socket closed between the ready check and write. */ }
  detach(response)
  response.destroy()
}

function schedule(group: DeviceStreams) {
  if (group.checking || group.timer) return
  group.timer = setTimeout(() => void flush(group), 50).unref()
}

// Snapshot recipients and frames BEFORE checking. Neither a new tab nor a
// later commit may inherit an earlier authorization, even for the same device.
async function flush(group: DeviceStreams) {
  group.timer = undefined
  group.checking = true
  const batch = new Map<Response, Map<string, string>>()
  for (const [res, tab] of group.tabs) {
    if (!tab.pending.size) continue
    batch.set(res, tab.pending)
    tab.pending = new Map()
  }
  let active = false
  try { active = await isDeviceSessionActive(group.identity) }
  catch { /* Reconnect through the login gate when verification is unavailable. */ }
  for (const [res, frames] of batch) {
    const tab = group.tabs.get(res)
    if (!tab) continue
    if (!active || tab.accessOnlyUntil !== undefined && tab.accessOnlyUntil * 1000 <= Date.now()) {
      detach(res)
      res.end()
      continue
    }
    for (const frame of frames.values()) {
      if (!group.tabs.has(res)) break
      send(res, frame)
    }
  }
  group.checking = false
  for (const tab of group.tabs.values()) {
    if (tab.pending.size) return schedule(group)
  }
}

function notifyPrivate(userId: string, frame: string, key = frame) {
  for (const group of devices.get(userId)?.values() ?? []) {
    for (const tab of group.tabs.values()) tab.pending.set(key, frame)
    schedule(group)
  }
}

export const streamConfigurationChanges: RequestHandler = (req, res) => {
  const viewerId = getSessionUserId(req)
  res.set({
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-store, no-transform',
    'X-Accel-Buffering': 'no',
  })
  if (req.method === 'HEAD') {
    res.end()
    return
  }
  const group = viewerId ? subscribe(res, requireDeviceIdentity(req)) : null
  res.once('close', () => detach(res))
  if (req.query?.inkBackground === '1') background.add(res)
  connections.set(res, group)
  heartbeat ??= setInterval(() => {
    for (const connection of connections.keys()) send(connection, ': keep-alive\n\n')
  }, 25_000).unref()
  send(res, 'retry: 5000\n\n')
}

/** Publish cache invalidations after the write commits. No content or user data. */
export function notifyConfigurationChange(topic: ConfigurationTopic) {
  for (const connection of connections.keys()) send(connection, `event: ${topic}\ndata: changed\n\n`)
}

export function notifyCreditResetCommitted(scope: string[] | 'all') {
  const targets = scope === 'all' ? devices.keys() : new Set(scope)
  for (const userId of targets) notifyPrivate(userId, 'event: credit-reset\ndata: changed\n\n')
}

export function notifyMembershipCommitted(userId: string) {
  notifyPrivate(userId, 'event: membership\ndata: changed\n\n')
}

export function notifyInkCommitted(userId: string) {
  notifyPrivate(userId, 'event: ink\ndata: changed\n\n')
}

export type InkStudioChange = StudioChange & { planSaved?: true; contentSaved?: true; chapterId?: string }

// Send an invalidation only. The viewer reloads permitted data from Studio;
// neither author text nor a title, user id or task result crosses this stream.
export function notifyInkStudioCommitted(userId: string, change: InkStudioChange) {
  if (!devices.has(userId)) return
  const { novelId, sessionId, library, created, runId, throughSeq, planSaved, contentSaved, chapterId } = change
  if (!novelId && !library) return
  const payload = JSON.stringify({ id: randomUUID(), novelId, sessionId, library, created, runId, throughSeq, planSaved, contentSaved, chapterId })
  notifyPrivate(userId, 'event: ink-studio\ndata: ' + payload + '\n\n', JSON.stringify([novelId, sessionId, library, created, runId, planSaved, contentSaved, chapterId]))
}

export function closeConfigurationStreams() {
  const closing = [...connections.keys()]
  for (const connection of closing) detach(connection)
  for (const connection of closing) connection.end()
}
