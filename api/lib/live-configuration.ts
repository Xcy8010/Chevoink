import type { RequestHandler, Response } from 'express'

import { getSessionUserId } from './auth-session.js'

type ConfigurationTopic = 'announcements' | 'models'
const connections = new Map<Response, string | null>()
const background = new WeakSet<Response>()

export function hasForegroundSession(userId: string) {
  for (const [res, viewer] of connections) {
    if (viewer === userId && !background.has(res) && !res.destroyed && !res.writableEnded) return true
  }
  return false
}
let heartbeat: ReturnType<typeof setInterval> | undefined

function send(response: Response, frame: string) {
  // A stalled browser can reconnect and fetch the latest data. Don't queue
  // heartbeats and updates behind a blocked connection.
  if (!response.destroyed && !response.writableEnded && !response.write(frame)) response.destroy()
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
  res.once('close', () => {
    connections.delete(res)
    if (!connections.size) {
      clearInterval(heartbeat)
      heartbeat = undefined
    }
  })
  if (req.query?.inkBackground === '1') background.add(res)
  connections.set(res, viewerId)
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
  const targets = scope === 'all' ? null : new Set(scope)
  for (const [connection, viewer] of connections) {
    if (viewer && (!targets || targets.has(viewer))) send(connection, 'event: credit-reset\ndata: changed\n\n')
  }
}

export function notifyMembershipCommitted(userId: string) {
  for (const [connection, viewer] of connections) {
    if (viewer === userId) send(connection, 'event: membership\ndata: changed\n\n')
  }
}

export function notifyInkCommitted(userId: string) {
  for (const [connection, viewer] of connections) {
    if (viewer === userId) send(connection, 'event: ink\ndata: changed\n\n')
  }
}

export function closeConfigurationStreams() {
  const closing = [...connections.keys()]
  connections.clear()
  clearInterval(heartbeat)
  heartbeat = undefined
  for (const connection of closing) connection.end()
}
