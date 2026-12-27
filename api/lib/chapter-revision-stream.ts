import type { Response } from 'express'
import { listActiveChapterRevisions } from './data-access.js'

type Watch = { userId: string; novelId: string; chapterId: string; revision: number; response: Response; lastWrite: number }
const watches = new Set<Watch>()
let timer: ReturnType<typeof setTimeout> | undefined
let polling = false

function write(watch: Watch, data: string) {
  if (watch.response.destroyed || watch.response.writableEnded) return
  watch.lastWrite = Date.now()
  if (!watch.response.write(data)) watch.response.end()
}

function sendRevision(watch: Watch, revision: number) {
  if (revision <= watch.revision) return
  watch.revision = revision
  write(watch, `event: chapter.revision\ndata: ${JSON.stringify({ chapterId: watch.chapterId, revision })}\n\n`)
}

// Same-worker saves notify immediately. A batched revision-only read also
// covers Agent writes, other API workers, and a missed notification on connect.
type Listener = (userId: string, novelId: string, chapterId: string, revision: number) => void
const listeners = new Set<Listener>()
export function onChapterSaved(listener: Listener) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function notifyChapterSaved(userId: string, novelId: string, chapterId: string, revision: number) {
  for (const listener of listeners) listener(userId, novelId, chapterId, revision)
  for (const watch of watches) {
    if (watch.chapterId === chapterId && watch.novelId === novelId && watch.userId === userId) sendRevision(watch, revision)
  }
}

function schedule() {
  if (!timer && !polling && watches.size) timer = setTimeout(poll, 2_000).unref()
}

async function poll() {
  timer = undefined
  polling = true
  const current = [...watches]
  const ids = [...new Set(current.map(watch => watch.chapterId))]
  try {
    const rows = new Map<string, Awaited<ReturnType<typeof listActiveChapterRevisions>>[number]>()
    for (let i = 0; i < ids.length; i += 256) {
      for (const row of await listActiveChapterRevisions(ids.slice(i, i + 256))) rows.set(row.id, row)
    }
    for (const watch of current) {
      if (!watches.has(watch)) continue
      const row = rows.get(watch.chapterId)
      if (!row || row.novelId !== watch.novelId || row.novel.authorId !== watch.userId) watch.response.end()
      else if (row.revision > watch.revision) sendRevision(watch, row.revision)
      else if (Date.now() - watch.lastWrite >= 15_000) write(watch, ': heartbeat\n\n')
    }
  } catch {
    // Reconnect through normal authentication and read back the latest revision.
    for (const watch of current) if (watches.has(watch)) watch.response.end()
  } finally {
    polling = false
    schedule()
  }
}

export function streamChapterRevision(response: Response, userId: string, novelId: string, chapterId: string, revision: number) {
  if (response.destroyed) return
  response.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'private, no-cache, no-transform', 'X-Accel-Buffering': 'no' })
  response.flushHeaders()
  const watch = { userId, novelId, chapterId, revision: -1, response, lastWrite: Date.now() }
  watches.add(watch)
  // Periodically re-enter the ordinary session/account access middleware.
  const expires = setTimeout(() => response.end(), 300_000).unref()
  response.once('close', () => {
    clearTimeout(expires)
    watches.delete(watch)
    if (!watches.size) { clearTimeout(timer); timer = undefined }
  })
  sendRevision(watch, revision)
  schedule()
}
