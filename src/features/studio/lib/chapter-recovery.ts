import { z } from 'zod'
import { setDesktopChapterExitCheck } from '@/lib/desktop-lifecycle'

const editsSchema = z.object({
  title: z.string(), summary: z.string(), content: z.string(),
  status: z.enum(['draft', 'published', 'scheduled', 'archived']),
  visibility: z.enum(['private', 'public', 'followers']),
  revision: z.number().int().positive(),
})
type Edits = z.infer<typeof editsSchema>
export type ChapterCopy = { slot: string; time: number; edits: Edits; unconfirmed?: boolean; dispatchedRevision?: number }

// Unique per document, including a duplicated browser tab. A fresh document can
// recover persisted copies without sharing a mutable slot with the original tab.
const writer = Math.random().toString(36).slice(2) + Date.now().toString(36)
let nextCopy = 0
const adopted = new Map<string, ChapterCopy>()
const volatile = new Map<string, ChapterCopy>()
const shelvedVolatile = new Map<string, ChapterCopy>()
setDesktopChapterExitCheck(() => !volatile.size && !shelvedVolatile.size)
const archivedInMemory = new Set<string>()
type Replacement = (key: string, previous: ChapterCopy, next: ChapterCopy) => void
const replacements = new Set<Replacement>()
export function onChapterCopyReplaced(listener: Replacement) {
  replacements.add(listener)
  return () => { replacements.delete(listener) }
}

// The lock outlives React scopes, but not the writing document. A second
// window waits for release before offering a decision, never for a timeout.
type Writing = { token: string; slot: string; finish: () => void }
const writing = new Map<string, Writing>()
const observed = new Set<string>()
const unavailableLocks = new Map<string, string>()
let nextWrite = 0
function clearWriter(slot: string, token: string) {
  try {
    if (localStorage.getItem(slot + ':writing') === token) localStorage.removeItem(slot + ':writing')
  } catch { /* Storage access may have changed since dispatch. */ }
}
function beginWrite(key: string, copy: ChapterCopy) {
  const token = 'chevoink:chapter-write:' + writer + ':' + (++nextWrite)
  let unlock: (() => void) | undefined
  let finished = false
  const write: Writing = { token, slot: copy.slot, finish() {
    if (finished) return
    finished = true
    if (writing.get(key) === write) writing.delete(key)
    clearWriter(write.slot, token)
    unlock?.()
    // WebViews without locks still notify sibling tabs only on a settled
    // failure. A newly opened page can always inspect the original local data.
    if (!unlock) {
      const pending = currentChapterCopy(key)
      if (pending?.unconfirmed && pending.slot === write.slot) {
        try {
          localStorage.setItem(write.slot + ':review', token)
        } catch { /* The memory-only copy is visible to the writing page. */ }
      }
    }
  } }
  try {
    if (navigator.locks) {
      const released = new Promise<void>(resolve => { unlock = resolve })
      void navigator.locks.request(token, () => released).catch(() => {
        unlock?.()
        unlock = undefined
      })
      localStorage.setItem(copy.slot + ':writing', token)
      writing.set(key, write)
    }
  } catch { unlock?.(); unlock = undefined }
  return write.finish
}

export function chapterCopyWriting(slot: string) {
  try {
    const token = localStorage.getItem(slot + ':writing')
    if (unavailableLocks.get(slot) !== token) unavailableLocks.delete(slot)
    if (!token?.startsWith('chevoink:chapter-write:') || !navigator.locks || unavailableLocks.has(slot)) return false
    if (!observed.has(token + slot)) {
      void navigator.locks.request(token, () => {
        // A crashed owner cannot clear its marker. Only the matching lock
        // holder can retire that marker. The unconfirmed text stays intact.
        clearWriter(slot, token)
        window.dispatchEvent(new Event('chevoink:chapter-recovery'))
      }).catch(() => {
        // Denied Web Locks degrade to the same explicit local-only recovery
        // as an unsupported WebView, never to a successful save receipt.
        unavailableLocks.set(slot, token)
        window.dispatchEvent(new Event('chevoink:chapter-recovery'))
      }).finally(() => { observed.delete(token + slot) })
      // A synchronous rejection creates no promise and therefore no cleanup.
      // Register only once the observation has a matching finally handler.
      observed.add(token + slot)
    }
    return true
  } catch { return false }
}
function preventLoss(event: BeforeUnloadEvent) {
  event.preventDefault()
  event.returnValue = ''
}

export function chapterRecoveryKey(userId: string | undefined, novelId: string, chapterId: string) {
  return userId ? 'chevoink:chapter-draft:' + JSON.stringify([userId, novelId, chapterId]) : undefined
}

function readCopy(slot: string): ChapterCopy | undefined {
  try {
    const raw = localStorage.getItem(slot)
    if (!raw) return
    const data = JSON.parse(raw)
    const edits = editsSchema.safeParse(data.edits).data
    if (edits && Number.isFinite(data.time)) return { slot, time: data.time, edits,
      ...(localStorage.getItem(slot + ':unconfirmed') === '1' ? { unconfirmed: true } : {}) }
  } catch { /* Storage may be unavailable in a webview. */ }
}

export function listChapterCopies(key: string | undefined): ChapterCopy[] {
  if (!key) return []
  const prefix = key + ':copy:'
  const copies = new Map<string, ChapterCopy>()
  try {
    for (let index = 0; index < localStorage.length; index++) {
      const slot = localStorage.key(index)
      if (!slot?.startsWith(prefix) || (slot.endsWith(':position') || slot.endsWith(':acknowledged') || slot.endsWith(':unconfirmed') || slot.endsWith(':local-only') || slot.endsWith(':writing') || slot.endsWith(':review'))) continue
      const copy = readCopy(slot)
      if (copy) copies.set(slot, copy)
    }
  } catch { /* A quota failure may have left a recoverable in-memory copy. */ }
  const pending = volatile.get(key)
  for (const copy of shelvedVolatile.values()) if (copy.slot.startsWith(prefix)) copies.set(copy.slot, copy)
  if (pending) copies.set(pending.slot, pending)
  return [...copies.values()].sort((a, b) => b.time - a.time)
}

export function adoptChapterCopy(key: string, copy: ChapterCopy) {
  const pending = volatile.get(key)
  if (pending) {
    if (pending.slot !== copy.slot || pending.time !== copy.time || pending.edits.revision > copy.edits.revision) return false
    volatile.set(key, copy)
    // A quota failure may leave the previous persisted slot behind. Keep its
    // identity until a successful save can retire this writer's superseded copy.
    if (adopted.get(key)?.slot !== copy.slot) return true
  }
  if (shelvedVolatile.delete(copy.slot)) volatile.set(key, copy)
  adopted.set(key, copy)
  return true
}

export function currentChapterCopy(key: string | undefined) {
  if (!key) return
  return volatile.get(key) ?? adopted.get(key)
}

// Mark the immutable local slot before dispatch. Moving the mark to a newer
// edit must precede retiring the old slot, including an undo to the cached text.
export function markChapterUnconfirmed(key: string | undefined) {
  const copy = currentChapterCopy(key)
  if (!key || !copy) return
  const finish = beginWrite(key, copy)
  copy.dispatchedRevision = copy.edits.revision
  if (copy.unconfirmed) return finish
  copy.unconfirmed = true
  try { localStorage.setItem(copy.slot + ':unconfirmed', '1') } catch {
    volatile.set(key, copy)
    window.addEventListener('beforeunload', preventLoss)
  }
  return finish
}

export type LocalChapterEntry = { key: string; chapterId: string; copy: ChapterCopy; kept: boolean }

// Catalog membership is not proof of a deletion. Use the owner's local slots
// even when the chapter is not in the current page, cache or active volume.
export function novelChapterCopies(userId: string | undefined, novelId: string, targetId?: string): LocalChapterEntry[] {
  if (!userId) return []
  const root = 'chevoink:chapter-draft:'
  const prefix = root + JSON.stringify([userId, novelId]).slice(0, -1) + ','
  const slots = new Map<string, ChapterCopy>()
  const targetKey = targetId && chapterRecoveryKey(userId, novelId, targetId)
  if (targetKey) for (const copy of listChapterCopies(targetKey)) slots.set(copy.slot, copy)
  try {
    for (let index = 0; !targetKey && index < localStorage.length; index++) {
      const marker = localStorage.key(index)
      if (!marker?.startsWith(prefix) || !(marker.endsWith(':unconfirmed') || marker.endsWith(':local-only'))) continue
      const slot = marker.slice(0, marker.lastIndexOf(':'))
      const copy = readCopy(slot)
      if (copy) slots.set(slot, copy)
    }
  } catch { /* Read memory-only copies below. */ }
  for (const copy of [...shelvedVolatile.values(), ...volatile.values()]) {
    if (copy.unconfirmed && copy.slot.startsWith(prefix)) slots.set(copy.slot, copy)
  }
  const result: LocalChapterEntry[] = []
  for (const copy of slots.values()) {
    const key = copy.slot.slice(0, copy.slot.lastIndexOf(':copy:'))
    if (targetKey && key !== targetKey) continue
    try {
      const id = JSON.parse(key.slice(root.length))[2]
      if (typeof id === 'string' && key === chapterRecoveryKey(userId, novelId, id)) {
        result.push({ key, chapterId: id, copy, kept: acknowledged(copy.slot) })
      }
    } catch { /* Ignore malformed keys. */ }
  }
  return result.sort((a, b) => Number(a.kept) - Number(b.kept) || b.copy.time - a.copy.time)
}

export function hasUnconfirmedChapter(userId: string | undefined, novelId: string) {
  return novelChapterCopies(userId, novelId).some(entry => entry.copy.unconfirmed && !entry.kept)
}

export function durableLocalChapterCopy(key: string, slot: string, edits: Edits) {
  if (!slot.startsWith(key + ':copy:') || chapterCopyWriting(slot)) return false
  try {
    const stored = readCopy(slot)
    return !!stored && stored.edits.revision === edits.revision && sameChapterEdits(stored.edits, edits)
      && localStorage.getItem(slot + ':local-only') === '1' && localStorage.getItem(slot + ':acknowledged') === '1'
  } catch { return false }
}

// An explicit decision to stop syncing must survive a refresh. Never downgrade
// this to an in-memory dismissal on quota failure.
export function keepLocalChapterCopy(key: string, copy: ChapterCopy) {
  const matches = (item?: ChapterCopy) => item?.slot === copy.slot && item.time === copy.time
    && item.edits.revision === copy.edits.revision && sameChapterEdits(item.edits, copy.edits)
  if (!listChapterCopies(key).some(matches) || acknowledged(copy.slot) || chapterCopyWriting(copy.slot)) return false
  try {
    if (!readCopy(copy.slot) && (volatile.get(key)?.slot === copy.slot || shelvedVolatile.has(copy.slot))) {
      if (copy.unconfirmed) localStorage.setItem(copy.slot + ':unconfirmed', '1')
      localStorage.setItem(copy.slot, JSON.stringify({ time: copy.time, edits: copy.edits }))
    }
    if (!matches(readCopy(copy.slot))) return false
    localStorage.setItem(copy.slot + ':local-only', '1')
    localStorage.setItem(copy.slot + ':acknowledged', '1')
    if (!durableLocalChapterCopy(key, copy.slot, copy.edits)) return false
  } catch { return false }
  viewSyncedChapter(key, [copy])
  shelvedVolatile.delete(copy.slot)
  if (!volatile.size && !shelvedVolatile.size) window.removeEventListener('beforeunload', preventLoss)
  return true
}

// A choice to view the synced chapter applies only to these immutable copies in
// this tab. Other tabs and future edits keep their own recovery choices.
function dismissedChapterCopies(key: string): string[] {
  try {
    const stored = JSON.parse(sessionStorage.getItem(key + ':view-synced') ?? '[]')
    if (Array.isArray(stored)) return stored
  } catch { /* Recovery also works without session storage. */ }
  return []
}

function acknowledged(slot: string) {
  if (archivedInMemory.has(slot)) return true
  try { return localStorage.getItem(slot + ':acknowledged') === '1' } catch { return false }
}
export function archivedChapterCopies(key: string | undefined): ChapterCopy[] {
  return listChapterCopies(key).filter(copy => acknowledged(copy.slot))
}
export function pendingChapterCopies(key: string): ChapterCopy[] {
  const dismissed = dismissedChapterCopies(key)
  return listChapterCopies(key).filter(copy => !dismissed.includes(copy.slot) && !acknowledged(copy.slot)
    && (writing.get(key)?.slot === copy.slot || !chapterCopyWriting(copy.slot)))
}

// A choice applies only to these immutable copies, including across new tabs.
// Acknowledging never deletes the manuscript and a later edit gets a new slot.
export function acknowledgeChapterCopies(key: string, copies: ChapterCopy[]) {
  const current = listChapterCopies(key)
  const matching = copies.filter(copy => current.some(saved => saved.slot === copy.slot && saved.time === copy.time && saved.edits.revision === copy.edits.revision && sameChapterEdits(saved.edits, copy.edits)))
  for (const copy of matching) {
    try { localStorage.setItem(copy.slot + ':acknowledged', '1'); archivedInMemory.delete(copy.slot) } catch { archivedInMemory.add(copy.slot) }
  }
  viewSyncedChapter(key, matching)
}

export function acknowledgeAcceptedChapterBase(key: string | undefined, before: Pick<Edits, 'title' | 'summary' | 'content'>,
  accepted: Pick<Edits, 'title' | 'summary' | 'content' | 'revision'>, server: Edits, protectSlot?: string) {
  if (!key || accepted.revision !== server.revision || accepted.title !== server.title || !sameText(accepted.summary, server.summary) || !sameText(accepted.content, server.content)) return
  const copies = listChapterCopies(key).filter(copy => !copy.unconfirmed && copy.slot !== protectSlot && copy.edits.revision < server.revision
    && sameChapterText(copy.edits, before))
  acknowledgeChapterCopies(key, copies)
}

export function reopenChapterCopy(key: string, copy: ChapterCopy) {
  archivedInMemory.delete(copy.slot)
  try { sessionStorage.setItem(key + ':view-synced', JSON.stringify(dismissedChapterCopies(key).filter(slot => slot !== copy.slot))) } catch { /* Optional per-tab choice. */ }
  try {
    localStorage.removeItem(copy.slot + ':acknowledged')
    localStorage.removeItem(copy.slot + ':local-only')
  } catch { /* The copy remains safe. */ }
}
export function viewSyncedChapter(key: string, copies: ChapterCopy[]) {
  // Keep bypassed copies on disk. A fresh tab can still recover their text.
  const ignored = new Set([...dismissedChapterCopies(key), ...copies.map(copy => copy.slot)])
  const slots = listChapterCopies(key).map(copy => copy.slot).filter(slot => ignored.has(slot))
  const active = adopted.get(key)
  if (active && ignored.has(active.slot)) adopted.delete(key)
  const pending = volatile.get(key)
  if (pending && ignored.has(pending.slot)) {
    shelvedVolatile.set(pending.slot, pending)
    volatile.delete(key)
  }
  try { sessionStorage.setItem(key + ':view-synced', JSON.stringify(slots)) } catch { /* Optional per-tab choice. */ }
}

export function readChapterEdits(key: string | undefined) {
  return currentChapterCopy(key)?.edits
}

export function retireChapterCopy(key: string, copy: ChapterCopy, automatic = false) {
  // Only retire the exact immutable slot, never a newer edit from another tab.
  if (!copy.slot.startsWith(key + ':copy:')) return false
  try {
    if (automatic && localStorage.getItem(copy.slot + ':local-only') === '1') {
      if (adopted.get(key)?.slot === copy.slot) adopted.delete(key)
      return false
    }
    localStorage.removeItem(copy.slot)
  } catch {
    if (volatile.get(key)?.slot !== copy.slot && !shelvedVolatile.has(copy.slot)) return false
  }
  const pending = volatile.get(key)
  if (pending?.slot === copy.slot && pending.time === copy.time) {
    volatile.delete(key)
  }
  shelvedVolatile.delete(copy.slot)
  archivedInMemory.delete(copy.slot)
  if (!volatile.size && !shelvedVolatile.size) window.removeEventListener('beforeunload', preventLoss)
  if (adopted.get(key)?.slot === copy.slot) adopted.delete(key)
  try {
    localStorage.removeItem(copy.slot + ':position')
    localStorage.removeItem(copy.slot + ':acknowledged')
    localStorage.removeItem(copy.slot + ':unconfirmed')
    localStorage.removeItem(copy.slot + ':review')
    localStorage.removeItem(copy.slot + ':local-only')
  } catch { /* Position is optional. */ }
  return true
}

export function storeChapterEdits(key: string | undefined, draft: Edits | null): boolean {
  if (!key) return false
  const previous = adopted.get(key)
  const ownSlots = key + ':copy:' + writer + ':'
  if (!draft) {
    const current = currentChapterCopy(key)
    if (current) retireChapterCopy(key, current, true)
    if (previous && previous !== current && previous.slot.startsWith(ownSlots)) retireChapterCopy(key, previous, true)
    const activeWrite = writing.get(key)
    if (activeWrite && activeWrite.slot === current?.slot) activeWrite.finish()
    adopted.delete(key)
    return true
  }
  const { title, summary, content, status, visibility, revision } = draft
  const slot = ownSlots + (++nextCopy)
  const before = currentChapterCopy(key)
  const copy: ChapterCopy = { slot, time: Date.now(), edits: { title, summary, content, status, visibility, revision },
    ...(before?.unconfirmed && !acknowledged(before.slot) ? { unconfirmed: true } : {}) }
  const moved = () => {
    if (before?.slot.startsWith(ownSlots) && before.edits.revision === revision) {
      for (const notify of replacements) notify(key, before, copy)
    }
  }
  const activeWrite = writing.get(key)
  try {
    if (activeWrite) localStorage.setItem(slot + ':writing', activeWrite.token)
    if (copy.unconfirmed) localStorage.setItem(slot + ':unconfirmed', '1')
    localStorage.setItem(slot, JSON.stringify({ time: copy.time, edits: copy.edits }))
  } catch {
    if (activeWrite) clearWriter(slot, activeWrite.token)
    volatile.set(key, copy)
    moved()
    window.addEventListener('beforeunload', preventLoss)
    return false
  }
  volatile.delete(key)
  if (!volatile.size && !shelvedVolatile.size) window.removeEventListener('beforeunload', preventLoss)
  // A recovered copy may still be the unsaved text visible in another tab.
  // Only a server acknowledgement can retire that other writer's version.
  if (previous?.slot.startsWith(ownSlots)) retireChapterCopy(key, previous, true)
  if (activeWrite) {
    clearWriter(activeWrite.slot, activeWrite.token)
    activeWrite.slot = slot
  }
  adopted.set(key, copy)
  moved()
  return true
}

function sameText(a: string, b: string) {
  return a === b || a.replace(/\r\n?/g, '\n') === b.replace(/\r\n?/g, '\n')
}

export function sameChapterText(a: Pick<Edits, 'title' | 'summary' | 'content'>, b: Pick<Edits, 'title' | 'summary' | 'content'>) {
  return sameText(a.content, b.content) && a.title === b.title && sameText(a.summary, b.summary)
}
export function sameChapterEdits(a: Edits, b: Edits) {
  return sameText(a.content, b.content) && a.title === b.title && sameText(a.summary, b.summary)
    && a.status === b.status && a.visibility === b.visibility
}
