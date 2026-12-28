import type { InkReply, InkTurn } from '../../../shared/contracts/ink-assistant.js'
import { confirmedShelfReads, recordReadTools } from './read-policy.js'
import { protectedCopy } from './disclosure.js'
import { describeActivity } from './activity.js'
import { sourceKey, type Source } from './catalog-access.js'
import type { RecordEntry } from './store.js'
import type { StudioBridge } from './workspace.js'

export type ReadSet = {
  books: Set<string>
  sessions: Set<string>
  chapters: Set<string>
  assets?: Map<string, Source>
}
export type Readable = {
  books: Set<string>
  names?: Map<string, string>
  sessions: Map<string, string>
  chapters: Map<string, { novelId: string; savedAt: number }>
  assets?: Set<string>
}

const inaccessible: InkReply = { text: '这里引用的内容已经变更，或是暂时无法查看。' }

type HistoryAccess = Pick<StudioBridge, 'readable'> & Partial<Pick<StudioBridge, 'accountAllowed' | 'communityReadable' | 'memoryAccess'>>

function sources(row: RecordEntry) {
  return [...(row.communityRead?.refs ?? []), ...(row.communitySources ?? [])]
}

// Check the union first. Only split a denied batch by capability, never by
// message. A missing verifier cannot turn a stored reply into authorization.
async function privateAccess(studio: HistoryAccess, owner: string, records: RecordEntry[], display: boolean) {
  const access = records.some(row => row.memoryAccess) ? await studio.memoryAccess?.(owner) : undefined
  const capabilities = new Map<RecordEntry, readonly string[]>(records.map(row => {
    const tools = recordReadTools(row)
    const component = row.turn.reply.component
    if (row.offer || component?.kind === 'studio-limit' && (component.expiresAt || component.resetsAt || component.next.includes('confirm-card'))) {
      return [row, [...tools, 'account_credits']] as const
    }
    return [row, tools] as const
  }))
  const tools = [...new Set([...capabilities.values()].flat())]
  const blocked = new Set<string>()
  if (tools.length && !await studio.accountAllowed?.(owner, tools)) {
    for (const tool of tools) {
      if (tools.length === 1 || !await studio.accountAllowed?.(owner, [tool])) blocked.add(tool)
    }
  }
  const approved = display && blocked.size
    ? await confirmedShelfReads(owner, capabilities, blocked, tool => studio.accountAllowed?.(owner, [tool], tool)) : undefined
  const unique = new Map(records.flatMap(row => row.communityRead && row.communityRead.owner !== owner
    ? [] : sources(row).flatMap(ref => ref.stamp ? [[ref.stamp, ref] as const] : [])))
  const current = unique.size ? await studio.communityReadable?.(owner, [...unique.values()]) : undefined
  return (row: RecordEntry) => {
    const stamp = row.memoryAccess
    if (stamp && (!access || access.version !== stamp.version || access.epoch !== stamp.epoch || access.ask && !stamp.approved)) return false
    if (!stamp && (row.globalMemory?.list || row.globalMemory?.pending?.command.action === 'item' && row.globalMemory.pending.phase !== 'read')) return false
    if (!approved?.has(row) && capabilities.get(row)?.some(tool => blocked.has(tool))) return false
    if (row.communityRead && (row.communityRead.owner !== owner || !row.communityRead.refs.length)) return false
    return sources(row).every(ref => ref.stamp && current?.has(ref.stamp))
  }
}

// Persisted UI is a snapshot, never a permission. Resolve one page in
// batches. Preserve the cursor without exposing the original turn.
export async function readableTurns(studio: HistoryAccess, owner: string, records: RecordEntry[],
  activity?: { active: ReadonlySet<string>; now?: number }, purpose: 'display' | 'context' = 'display'): Promise<InkTurn[]> {
  const allowed = await privateAccess(studio, owner, records, purpose === 'display')
  const refs: ReadSet = { books: new Set(), sessions: new Set(), chapters: new Set() }
  for (const row of records) {
    if (row.hidden || !allowed(row)) continue
    if (row.scope) refs.books.add(row.scope)
    for (const ref of row.dependencies ?? []) {
      if ('asset' in ref) {
        const assets = refs.assets ??= new Map()
        assets.set(sourceKey(ref), ref)
        if ('thread' in ref) refs.sessions.add(ref.thread)
      } else if ('book' in ref) refs.books.add(ref.novelId)
      else if ('sessionId' in ref) refs.sessions.add(ref.sessionId)
      else refs.chapters.add(ref.chapterId)
    }
    if (row.delivery) refs.sessions.add(row.delivery.target.sessionId)
    for (const link of row.turn.reply.links ?? []) {
      if ('novelId' in link && link.novelId) refs.books.add(link.novelId)
      if (link.kind === 'session') refs.sessions.add(link.sessionId)
      if (link.kind === 'chapter') refs.chapters.add(link.chapterId)
    }
    const card = row.turn.reply.component
    if (card?.kind === 'books') card.options.forEach(b => refs.books.add(b.id))
    if (card?.kind === 'target') card.options.forEach(t => refs.sessions.add(t.sessionId))
    if (card?.kind === 'task') refs.sessions.add(card.target.sessionId)
    if (card?.kind === 'session') refs.sessions.add(card.sessionId)
    if (card?.kind === 'passage') refs.chapters.add(card.chapterId)
    if (card?.kind === 'applied' || card?.kind === 'book') refs.books.add(card.novelId)
    if (card?.kind === 'note' && card.scope.kind === 'work') refs.books.add(card.scope.novelId)
  }
  const allow = refs.books.size || refs.sessions.size || refs.chapters.size || refs.assets?.size ? await studio.readable(owner, refs) : null
  return records.map(row => {
    const { turn, scope, hidden, observation, delivery } = row
    const masked = { at: turn.at, id: turn.id, reply: inaccessible }
    if (hidden || !allowed(row) || (scope && !allow?.books.has(scope))) return masked
    if (row.accountContext && protectedCopy(turn.reply.text, row.verifiedReward === true)) return masked
    if (turn.reply.component?.kind === 'task' && turn.reply.component.result?.summary && protectedCopy(turn.reply.component.result.summary)) return masked
    for (const link of turn.reply.links ?? []) {
      if ('novelId' in link && link.novelId && !allow?.books.has(link.novelId)) return masked
      if (link.kind === 'session' && allow?.sessions.get(link.sessionId) !== link.novelId) return masked
      if (link.kind === 'chapter' && allow?.chapters.get(link.chapterId)?.novelId !== link.novelId) return masked
    }
    const creating = delivery?.newSession && (row.phase === 'pending' || row.phase === 'unknown') && !turn.reply.component
    if (delivery && !creating && allow?.sessions.get(delivery.target.sessionId) !== delivery.target.novelId) return masked
    for (const ref of row.dependencies ?? []) {
      if ('asset' in ref) {
        if (!allow?.assets?.has(sourceKey(ref))) return masked
      } else if ('book' in ref) {
        if (!allow?.books.has(ref.novelId)) return masked
      } else if ('sessionId' in ref) {
        if (allow?.sessions.get(ref.sessionId) !== ref.novelId) return masked
      } else {
        const current = allow?.chapters.get(ref.chapterId)
        if (!current || current.novelId !== ref.novelId || current.savedAt !== ref.savedAt) return masked
      }
    }
    const card = turn.reply.component
    if (card?.kind === 'task' && allow?.sessions.get(card.target.sessionId) !== card.target.novelId) return masked
    if (card?.kind === 'session' && allow?.sessions.get(card.sessionId) !== card.novelId) return masked
    if ((card?.kind === 'applied' || card?.kind === 'book') && !allow?.books.has(card.novelId)) return masked
    if (card?.kind === 'note' && card.scope.kind === 'work' && !allow?.books.has(card.scope.novelId)) return masked
    if (card?.kind === 'passage') {
      const current = allow?.chapters.get(card.chapterId)
      const saved = observation ?? row.passage
      if (!current || !saved || saved.chapterId !== card.chapterId || saved.novelId !== card.novelId ||
        current.novelId !== card.novelId || current.savedAt !== saved.savedAt) return masked
    }
    if (card?.kind === 'target') {
      const options = card.options.filter(t => allow?.sessions.get(t.sessionId) === t.novelId)
      return options.length ? { ...turn, reply: { ...turn.reply, component: { ...card, options } } } : masked
    }
    // Choices authorize a single action. Do not revive spent or expired
    // controls when reading history on a second device.
    if (card?.kind === 'studio' && (!row.studioOffer || row.studioOffer.deadline <= (activity?.now ?? Date.now()))) {
      return { ...turn, reply: { ...turn.reply, component: undefined } }
    }
    if (card?.kind === 'communitySend' && (!row.communitySendOffer || row.communitySendOffer.deadline <= (activity?.now ?? Date.now()))) {
      return { ...turn, reply: { text: '发送预览已过期，请重新核对后再发送。', plain: true } }
    }
    if (card?.kind === 'profileAvatar' && (!row.profileAvatarOffer || row.profileAvatarOffer.deadline <= (activity?.now ?? Date.now()))) {
      return { ...turn, reply: { text: '头像预览已过期，请重新选择图片。' } }
    }
    if (card?.kind === 'books') {
      const options = card.options.filter(b => allow?.books.has(b.id))
      if (!options.length) return masked
      if (activity && row.choice && (row.choice.used || row.choice.deadline <= (activity.now ?? 0))) {
        return { ...turn, reply: { text: turn.reply.text } }
      }
      return { ...turn, reply: { ...turn.reply, component: { ...card, options } } }
    }
    if (activity && card?.kind === 'studio-limit' && row.offer &&
        (row.offer.usedBy || row.offer.deadline <= (activity.now ?? 0))) {
      return { ...turn, reply: { ...turn.reply, component: { ...card, next: card.next.filter(n => n !== 'confirm-card') } } }
    }
    const work = activity && describeActivity(row, activity.active)
    if (activity && row.answeredBy) {
      return { ...turn, reply: { text: '' }, answeredBy: row.answeredBy, ...(work && { activity: work }) }
    }
    if (row.phase === 'cancel-pending') return { ...turn, withdrawing: true, ...(work && { activity: work }) }
    if (row.phase === 'pending') return { ...turn, pending: true, ...(work && { activity: work }) }
    if (row.phase === 'done' && row.chatRetry && turn.reply.delivery === 'not-sent') {
      return { ...turn, reply: { ...turn.reply, retryAttempt: row.chatRetry.attempt } }
    }
    // Older clients stored an invented assistant sentence for a lost chat
    // response. Keep the author’s message and project only its delivery state.
    if (row.phase === 'unknown' && card?.kind === 'recheck' && !row.picture && !delivery
      && !row.withdrawing && !row.redemption) {
      return { ...turn, reply: { text: '', delivery: 'unanswered', ...(row.settingsChanged && { settingsChanged: row.settingsChanged }) } }
    }
    return work ? { ...turn, activity: work } : turn
  })
}

// Carry the original permission boundaries through replies and subsequent
// context. Never save an excerpt or an expanded copy of the original message.
export function inheritAccess(entry: RecordEntry, rows: RecordEntry[]) {
  const guards = new Map<string, NonNullable<RecordEntry['dependencies']>[number]>()
  for (const ref of entry.dependencies ?? []) guards.set(sourceKey(ref), ref)
  for (const row of rows) {
    if (row.accountContext) entry.accountContext = true
    if (row.noArchive || row.accountContext) entry.noArchive = true
    if (row.communityPrivate) entry.communityPrivate = true
    const community = sources(row)
    if (community.length) entry.communitySources = [...new Map([...(entry.communitySources ?? []), ...community].map(ref => [ref.stamp, ref])).values()]
    const tools = recordReadTools(row)
    if (tools.length) entry.readTools = [...new Set([...(entry.readTools ?? []), ...tools])]
    const card = row.turn.reply.component
    const refs = [...(row.dependencies ?? [])]
    if (row.scope && row.scope !== entry.scope) refs.push({ book: true, novelId: row.scope })
    if (card?.kind === 'session') refs.push({ sessionId: card.sessionId, novelId: card.novelId })
    if (card?.kind === 'task') refs.push({ sessionId: card.target.sessionId, novelId: card.target.novelId })
    if (card?.kind === 'passage' && row.observation) {
      refs.push({ chapterId: card.chapterId, novelId: card.novelId, savedAt: row.observation.savedAt })
    }
    for (const ref of refs) {
      guards.set(sourceKey(ref), ref)
    }
  }
  if (guards.size) entry.dependencies = [...guards.values()]
}

export async function contextFor(studio: StudioBridge, owner: string, records: RecordEntry[]) {
  const visible = await readableTurns(studio, owner, records, undefined, 'context')
  return records.filter((_, i) => visible[i].reply !== inaccessible).slice(-6)
}

export async function readableSource(studio: HistoryAccess, owner: string, row: RecordEntry) {
  const [turn] = await readableTurns(studio, owner, [row], undefined, 'context')
  return turn?.reply === inaccessible ? undefined : turn
}
