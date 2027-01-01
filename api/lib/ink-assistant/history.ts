import type { InkReply, InkTarget, InkTurn } from '../../../shared/contracts/ink-assistant.js'
import { confirmedShelfReads, recordReadTools } from './read-policy.js'
import { protectedCopy } from './disclosure.js'
import { serviceReceipt } from './memory-context.js'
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

const inaccessible: InkReply = { status: true, text: '这里引用的内容已经变更，或是暂时无法查看。' }

type HistoryAccess = Pick<StudioBridge, 'readable'> & Partial<Pick<StudioBridge, 'contextRefLabels' | 'accountAllowed' | 'communityReadable' | 'memoryAccess'>>

function sources(row: RecordEntry) {
  return [...(row.communityRead?.refs ?? []), ...(row.communitySources ?? [])]
}

// Check the union first. Only split a denied batch by capability, never by
// message. A missing verifier cannot turn a stored reply into authorization.
async function privateAccess(studio: HistoryAccess, owner: string, records: RecordEntry[], display: boolean) {
  const invalidRefs = new Set<RecordEntry>()
  const labels = new Map<RecordEntry, InkTurn['contextLabels']>()
  const refs = records.flatMap(row => [...(row.contextRefs ?? []), ...(row.referenceSources ?? []).flatMap(source => source.refs)])
  const names = refs.length && studio.contextRefLabels ? await studio.contextRefLabels(owner, refs).catch(() => new Map()) : undefined
  for (const row of records) {
    if (row.referenceSources?.some(source => source.refs.some(ref => !names?.has(ref)))) invalidRefs.add(row)
    if (!row.contextRefs?.length) continue
    if (!row.turn.message || !names || row.contextRefs.some(r => !names.has(r))) invalidRefs.add(row)
    else labels.set(row, row.contextRefs.map(ref => ({ kind: ref.kind, offset: ref.offset, name: names.get(ref)! })))
  }
  const access = records.some(row => row.memoryAccess || row.inheritedMemory) ? await studio.memoryAccess?.(owner) : undefined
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
  const allowed = (row: RecordEntry) => {
    if (invalidRefs.has(row)) return false
    if (row.inheritedMemory?.some(stamp => !access || access.version !== stamp.version ||
        access.epoch !== stamp.epoch || access.ask && !stamp.approved)) return false
    const stamp = row.memoryAccess
    if (stamp && (!access || access.version !== stamp.version || access.epoch !== stamp.epoch || access.ask && !stamp.approved)) return false
    if (!stamp && (row.globalMemory?.list || row.globalMemory?.pending?.command.action === 'item' && row.globalMemory.pending.phase !== 'read')) return false
    if (!approved?.has(row) && capabilities.get(row)?.some(tool => blocked.has(tool))) return false
    if (row.communityRead && (row.communityRead.owner !== owner || !row.communityRead.refs.length)) return false
    return sources(row).every(ref => ref.stamp && current?.has(ref.stamp))
  }
  return { allowed, labels }
}

export function withSessionShortcut(speech: InkReply, target: InkTarget): InkReply {
  if (speech.status || !speech.text.trim() || speech.component || speech.sticker || speech.delivery) return speech
  const { novelId, sessionId, title } = target
  if (speech.links?.some(l => l.kind === 'session' && l.sessionId === sessionId && l.novelId === novelId && l.below)) return speech
  const links = speech.links?.filter(l => l.kind !== 'session' || l.sessionId !== sessionId) ?? []
  return { ...speech, links: [...links,
    { kind: 'session', novelId, sessionId, title, label: '查看「' + title + '」', below: true }] }
}

// Persisted UI is a snapshot, never a permission. Resolve one page in
// batches. Preserve the cursor without exposing the original turn.
export async function readableTurns(studio: HistoryAccess, owner: string, records: RecordEntry[],
  activity?: { active: ReadonlySet<string>; grants?: { id: string }[]; now?: number; version?: number; latest?: string }, purpose: 'display' | 'context' = 'display'): Promise<InkTurn[]> {
  const { allowed, labels } = await privateAccess(studio, owner, records, purpose === 'display')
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
      if (link.kind === 'workFile' && link.operation === 'export' && link.chapterId) refs.chapters.add(link.chapterId)
    }
    const card = row.turn.reply.component
    if (card?.kind === 'picture' && card.applied) refs.books.add(card.applied.novelId)
    if (card?.kind === 'books') card.options.forEach(b => refs.books.add(b.id))
    if (card?.kind === 'target') card.options.forEach(t => refs.sessions.add(t.sessionId))
    if (card?.kind === 'task') refs.sessions.add(card.target.sessionId)
    if (card?.kind === 'session') refs.sessions.add(card.sessionId)
    if (card?.kind === 'passage') refs.chapters.add(card.chapterId)
    if (card?.kind === 'applied' || card?.kind === 'book') refs.books.add(card.novelId)
    if (card?.kind === 'note' && card.scope.kind === 'work') refs.books.add(card.scope.novelId)
  }
  const allow = refs.books.size || refs.sessions.size || refs.chapters.size || refs.assets?.size ? await studio.readable(owner, refs) : null
  const projected: InkTurn[] = records.map(row => {
    const { scope, hidden, observation, delivery } = row
    const turn = { ...row.turn }
    if (row.phase === 'unknown' || row.phase === 'done' && turn.reply.delivery ||
        row.outcome === 'cancelled') {
      delete turn.modelHandedAt
      delete turn.modelReadAt
    }
    delete turn.contextLabels
    if (labels.has(row)) turn.contextLabels = labels.get(row)
    const masked = { at: turn.at, id: turn.id, reply: inaccessible }
    if (hidden || !allowed(row) || (scope && !allow?.books.has(scope))) return masked
    if (row.accountContext && (protectedCopy(turn.reply.text, row.verifiedReward === true) ||
        turn.reply.statusText && protectedCopy(turn.reply.statusText, row.verifiedReward === true))) return masked
    if (turn.reply.component?.kind === 'task' && turn.reply.component.result?.summary && protectedCopy(turn.reply.component.result.summary)) return masked
    for (const link of turn.reply.links ?? []) {
      if ('novelId' in link && link.novelId && !allow?.books.has(link.novelId)) return masked
      if (link.kind === 'session' && allow?.sessions.get(link.sessionId) !== link.novelId) return masked
      if (link.kind === 'workFile' && link.operation === 'export' && link.chapterId &&
          allow?.chapters.get(link.chapterId)?.novelId !== link.novelId) return masked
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
    // Never infer authorship from wording or plain formatting. Stored
    // letters and model replies can also be verbatim text.
    if (turn.reply.text && !turn.reply.delivery && !turn.reply.status && serviceReceipt(row)) {
      turn.reply = { ...turn.reply, status: true }
    }
    // Older button receipts bundled program-authored copy with the result.
    // Only a conversational tool turn can own its own generated prose.
    if (card?.kind === 'applied' && row.trace?.kind === 'apply-cover' && turn.reply.plain) {
      turn.reply = { text: '', status: true, component: card }
    }
    if (card?.kind === 'picture') {
      if (card.applied && (card.applied.novelId !== scope || !allow?.books.has(card.applied.novelId))) return masked
      if (activity && card.revokeGrant && !activity.grants?.some(g => g.id === card.revokeGrant)) {
        turn.reply = { ...turn.reply, component: { ...card, revokeGrant: undefined } }
      }
    }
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
    if (card?.kind === 'target' && !card.options.some(t => allow?.sessions.get(t.sessionId) === t.novelId)) return masked
    if (card?.kind === 'books' && !card.options.some(b => allow?.books.has(b.id))) return masked
    // Check access above, then suppress the source before any interactive
    // card projection can revive an already delivered duplicate.
    const work = activity && describeActivity(row, activity.active)
    if (activity && row.answeredBy) {
      return { ...turn, reply: { text: '' }, answeredBy: row.answeredBy, ...(work && { activity: work }) }
    }
    if (card?.kind === 'target') {
      const options = card.options.filter(t => allow?.sessions.get(t.sessionId) === t.novelId)
      return options.length ? { ...turn, reply: { ...turn.reply, component: { ...card, options } } } : masked
    }
    // Choices authorize a single action. Do not revive spent or expired
    // controls when reading history on a second device.
    if (activity?.version !== undefined && row.version !== activity.version &&
      (card?.kind === 'action' || card?.kind === 'studio')) {
      return { ...turn, reply: { ...turn.reply, component: undefined } }
    }
    if (activity && card?.kind === 'action' && (!row.actionOffer || row.actionConsumedBy || row.actionOffer.deadline <= (activity.now ?? Date.now()))) {
      return { ...turn, reply: { ...turn.reply, component: undefined } }
    }
    if (card?.kind === 'studio' && (!row.studioOffer || row.studioOffer.deadline <= (activity?.now ?? Date.now()))) {
      return { ...turn, reply: { ...turn.reply, component: undefined } }
    }
    const stale = activity?.latest !== undefined && activity.latest !== row.turn.id
    const now = activity?.now ?? Date.now()
    const pending = row.globalMemory?.pending
    const created = row.offerCreatedAt ?? Date.parse(turn.at)
    if (activity && (card?.kind === 'global-memory' && (stale || !pending || pending.id !== card.id ||
        row.globalMemory?.owner !== owner || now < pending.at || now - pending.at >= 300000) ||
        card?.kind === 'draftBook' && (stale || !row.confirmBookTitle || !Number.isFinite(created) || now < created || now - created > 300000) ||
        card?.kind === 'authorModel' && (!row.authorModelOffer || row.authorModelOffer.owner !== owner ||
          row.authorModelOffer.turnId !== turn.id || row.authorModelOffer.deadline <= now))) {
      return { ...turn, reply: { status: true, text: '这条确认已过期，请重新发起预览。', plain: true } }
    }
    if (card?.kind === 'communitySend' && (!row.communitySendOffer || row.communitySendOffer.owner !== owner ||
        row.communitySendOffer.turnId !== turn.id || row.communitySendOffer.deadline <= (activity?.now ?? Date.now()))) {
      return { ...turn, reply: { status: true, text: '发送预览已过期，请重新核对后再发送。', plain: true } }
    }
    if (card?.kind === 'profileAvatar' && (stale || !row.profileAvatarOffer || row.profileAvatarOffer.owner !== owner ||
        row.profileAvatarOffer.turnId !== turn.id || row.profileAvatarOffer.deadline <= (activity?.now ?? Date.now()))) {
      return { ...turn, reply: { status: true, text: '头像预览已过期，请重新选择图片。' } }
    }
    if (card?.kind === 'books') {
      const options = card.options.filter(b => allow?.books.has(b.id))
      if (!options.length) return masked
      if (activity && row.choice && (row.choice.used || row.choice.deadline <= (activity.now ?? 0))) {
        return { ...turn, reply: { text: turn.reply.text, ...(turn.reply.status && { status: true }) } }
      }
      return { ...turn, reply: { ...turn.reply, component: { ...card, options } } }
    }
    if (activity && card?.kind === 'studio-limit' && row.offer &&
        (row.offer.usedBy || row.offer.deadline <= (activity.now ?? 0))) {
      return { ...turn, reply: { ...turn.reply, component: { ...card, next: card.next.filter(n => n !== 'confirm-card') } } }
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
  if (purpose === 'display') {
    // Both rows already passed ownership and permission projection. Never
    // expose a link to a masked parent or revive a masked child.
    const byId = new Map(records.map((record, index) => [record.turn.id, index]))
    for (const [index, row] of records.entries()) {
      // A confirmation is a button, not an authored message. Restore its
      // request only from a reciprocal, same-epoch, visible decision. Never
      // look up an absent page or expose private trace identifiers.
      const decision = row.trace?.decision
      const work = projected[index].activity
      if (work?.steps[0]?.nonNavigable && decision?.state === 'confirmed') {
        const origin = byId.get(decision.originId)
        const offer = byId.get(decision.offerId)
        const source = offer !== undefined && (records[offer].turn.resultOf ?? records[offer].turn.id)
        const proposal = source ? byId.get(source) : undefined
        if (origin !== undefined && offer !== undefined && proposal !== undefined &&
            records[proposal].actionConsumedBy === row.turn.id &&
            (records[proposal].actionSource ?? records[proposal].turn.id) === decision.originId &&
            [origin, offer, proposal].every(i => records[i].epoch === row.epoch && projected[i].reply !== inaccessible) &&
            projected[origin].message) {
          work.requestId = projected[origin].id
          delete work.steps[0].nonNavigable
        }
      }
      const source = row.confirmedAction && byId.get(row.confirmedAction.source)
      // A delayed result can be delivered at the tail after intervening
      // chat. Follow only the reciprocal result reference on this operation.
      const tail = row.answeredBy && byId.get(row.answeredBy)
      const result = typeof tail === 'number' && projected[tail].resultOf === row.turn.id &&
        records[tail].epoch === row.epoch ? projected[tail] : projected[index]
      const task = result.reply.component
      if (source === undefined || projected[index].reply === inaccessible || task?.kind !== 'task' || records[source].actionConsumedBy !== row.turn.id ||
          records[source].epoch !== row.epoch || projected[source].reply === inaccessible) continue
      if (work?.steps[0]?.nonNavigable && row.trace?.kind === 'studioConfirm' && projected[source].message) {
        work.requestId = projected[source].id
        delete work.steps[0].nonNavigable
      }
      const visible = byId.get(records[source].answeredBy ?? records[source].turn.id)
      if (visible === undefined) continue
      const speech = projected[visible].reply
      projected[visible].reply = withSessionShortcut(speech, task.target)
      // Reuse only the original message which already carries the link.
      // A nearby chat or another job in the same session is not a match.
      const spoken = records[source].actionOffer?.speechId
      const indexOfReply = spoken ? byId.get(spoken) : visible
      if (work?.requestId === projected[source].id && indexOfReply !== undefined) {
        const response = projected[indexOfReply]
        const authored = spoken ? records[indexOfReply].modelMessageOf === work.requestId :
          indexOfReply === source || response.resultOf === work.requestId
        if (authored && records[indexOfReply].epoch === row.epoch && response.reply.links?.some(link =>
          link.kind === 'session' && link.below && link.novelId === task.target.novelId && link.sessionId === task.target.sessionId)) {
          work.responseId = response.id
        }
      }
    }
    const visibleParents = new Set(projected.filter(turn => turn.reply !== inaccessible &&
      (turn.message || turn.image || turn.attachmentNames?.length)).map(turn => turn.id))
    projected.forEach((turn, index) => {
      const parent = records[index].modelMessageOf
      if (parent && visibleParents.has(parent) && turn.reply !== inaccessible) turn.modelMessageOf = parent
    })
  }
  return projected
}

// Older derived rows retained the no-archive and account guards but no
// tool ledger. Treat those receipts as display-only as well.
export function privateReceipt(row: RecordEntry) {
  return Boolean(row.privateReceipt || row.tools?.private || row.noArchive &&
    (row.followUp && row.accountContext || row.readTools?.includes('account_preferences_get') ||
      row.profileAvatarOffer || row.authorModelOffer || row.craftOffer))
}

// Carry the original permission boundaries through replies and subsequent
// context. Never save an excerpt or an expanded copy of the original message.
export function inheritAccess(entry: RecordEntry, rows: RecordEntry[]) {
  const guards = new Map<string, NonNullable<RecordEntry['dependencies']>[number]>()
  for (const ref of entry.dependencies ?? []) guards.set(sourceKey(ref), ref)
  for (const row of rows) {
    if (row.memoryAccess || row.globalMemory || row.globalMemoryPrivate) {
      entry.globalMemoryPrivate = true
      entry.noArchive = true
      const stamps = [...(entry.inheritedMemory ?? []), ...(row.inheritedMemory ?? []), ...(row.memoryAccess ? [row.memoryAccess] : [])]
      if (stamps.length) entry.inheritedMemory = [...new Map(stamps.map(stamp => [JSON.stringify(stamp), stamp])).values()]
    }
    const witnesses = [...(row.referenceSources ?? []), ...(row.contextRefs?.length ? [{ source: row.turn.id, refs: row.contextRefs }] : [])]
    if (witnesses.length) entry.referenceSources = [...new Map([...(entry.referenceSources ?? []), ...witnesses].map(w => [w.source, w])).values()]
    if (privateReceipt(row)) entry.privateReceipt = entry.noArchive = true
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

export async function visibleContext(studio: StudioBridge, owner: string, records: RecordEntry[]) {
  const visible = await readableTurns(studio, owner, records, undefined, 'context')
  return records.filter((row, i) => !row.globalMemoryPrivate && !row.globalMemory && !row.memoryAccess && visible[i].reply !== inaccessible)
}

export async function contextFor(studio: StudioBridge, owner: string, records: RecordEntry[]) {
  return (await visibleContext(studio, owner, records.filter(row => !privateReceipt(row)))).slice(-6)
}

export async function readableSource(studio: HistoryAccess, owner: string, row: RecordEntry) {
  const [turn] = await readableTurns(studio, owner, [row], undefined, 'context')
  return turn?.reply === inaccessible ? undefined : turn
}
