import type { AgentStreamEvent } from '../../../shared/contracts/agent-events.js'

export type StudioChange = { novelId?: string; sessionId?: string; library?: true; created?: true; runId?: string; throughSeq?: number }
export type StudioSession = { userId: string; novelId: string; sessionId: string }
type Listener = (userId: string, change: StudioChange) => void

// The HTTP stream owns subscription lifetime. No auth, Prisma or provider
// modules are imported by an Agent worker just to invalidate an open tab.
const listeners = new Set<Listener>()
const recent = new Set<string>()
export function observeStudioChanges(listener: Listener) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
    if (!listeners.size) recent.clear()
  }
}

const identifier = /^[\w-]{1,64}$/u
function firstReceipt(owner: string, change: StudioChange, receipt: string) {
  const key = JSON.stringify([owner, change.novelId, change.sessionId, receipt])
  if (recent.has(key)) return false
  recent.add(key)
  if (recent.size > 1024) recent.delete(recent.values().next().value!)
  return true
}

export function studioCommitted(owner: string, change: StudioChange, receipt?: string) {
  if (!listeners.size || !owner || !change.novelId || !identifier.test(change.novelId)
    || change.sessionId !== undefined && !identifier.test(change.sessionId)) return
  const { novelId, sessionId, library, created, runId, throughSeq } = change
  if (receipt && !firstReceipt(owner, change, receipt)) return
  const hint = { novelId, ...(sessionId && { sessionId }), ...(library === true && { library }),
     ...(created === true && library === true && { created }),
    ...(runId && identifier.test(runId) && Number.isSafeInteger(throughSeq) && throughSeq! > 0 && { runId, throughSeq }) }
  for (const listener of listeners) {
    try { listener(owner, hint) } catch { /* A disconnected subscriber cannot undo the commit. */ }
  }
}

export function studioOutboxCommitted(scope: StudioSession, requestId: string) {
  studioCommitted(scope.userId, { novelId: scope.novelId, sessionId: scope.sessionId }, 'outbox:' + requestId)
}

const bookTools = new Set(['novel_create', 'novel_rename', 'novel_update_meta', 'novel_publish', 'novel_archive', 'novel_delete', 'cover_apply'])
const libraryTools = new Set(['agent_configure', 'model_assign', 'style_profile_extract', 'style_learn', 'style_create', 'style_apply', 'skill_enable',
  'skill_publish', 'skill_rollback', 'skill_install_shared', 'skill_install_writing'])

// A metadata adapter may finish before any tab has opened the run stream.
export function studioMetadataCommitted(scope: StudioSession, action: string, operationId: string) {
  if (action !== 'session_rename' && !bookTools.has(action)) return
  studioCommitted(scope.userId, { novelId: scope.novelId, sessionId: scope.sessionId,
    ...(action !== 'session_rename' && { library: true }) }, 'metadata:' + operationId)
}

// One invalidation per committed batch. Stream previews, deltas, tool
// arguments, read results and all replayed frames stay on the per-run SSE.
export function studioEventsCommitted(scope: StudioSession | undefined, events: readonly AgentStreamEvent[], durable = false,
  sources?: ReadonlyMap<number, string>) {
  if (!listeners.size || !scope) return
  const fresh = new Set<string>()
  let library = false
  let activity: { runId: string; throughSeq: number } | undefined
  for (const event of events) {
    if (event.type === 'tool.result') {
      if (!event.ok) continue
      if (libraryTools.has(event.toolName) || !durable && bookTools.has(event.toolName)) library = true
      else if (durable || event.toolName !== 'session_rename') continue
    } else if (event.type === 'text.final') {
      if (event.asReasoning || !event.text.trim()) continue
    } else if (event.type === 'run.finished') {
      if (event.deletedNovelId === scope.novelId) library = true
    } else if (event.type === 'tool.call') {
      if (event.toolName !== 'ask_user' && !event.importWaiting) continue
    } else if (event.type !== 'run.paused' && event.type !== 'run.question_wait' &&
      event.type !== 'permission.ask' && event.type !== 'permission.resolved' &&
      // Durable activation publishes directly after the running status CAS.
      (event.type !== 'run.started' || durable)) continue
    const source = sources?.get(event.seq)
    const key = source ? 'outbox:' + source : 'event:' + event.runId + ':' + event.seq
    // A single committed outbox source can project both text.final and
    // run.finished. Deduplicate batches without truncating the first batch.
    if (fresh.has(key) || firstReceipt(scope.userId, scope, key)) {
      fresh.add(key)
      if ((event.type === 'text.final' || event.type === 'run.finished' || event.type === 'permission.ask' ||
          event.type === 'run.question_wait' || event.type === 'tool.call' && event.toolName === 'ask_user')
          && (activity?.runId !== event.runId || event.seq > activity.throughSeq))
        activity = { runId: event.runId, throughSeq: event.seq }
    }
  }
  if (fresh.size) studioCommitted(scope.userId, { novelId: scope.novelId, sessionId: scope.sessionId, ...(library && { library: true }), ...activity })
}
