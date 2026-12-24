export type InlineReviewDraft = {
  slot: string
  before: string
  after: string
  line: number
  original: string
  text: string
  caret: number
  document?: true
  /** Normalized current-side UTF-16 offsets for an exact document edit. */
  span?: { start: number; end: number }
  /** Sequential native text changes, each relative to its preceding value. */
  edits?: Array<{ start: number; end: number; replacement: string }>
  time: number
}

const prefix = 'chevoink:inline-review-draft:v1:'
const volatile = new Map<string, InlineReviewDraft>()
function blockUnload(event: BeforeUnloadEvent) { event.preventDefault(); event.returnValue = '' }
function updateUnloadGuard() {
  if (volatile.size) window.addEventListener('beforeunload', blockUnload)
  else window.removeEventListener('beforeunload', blockUnload)
}
function key(scope: string) { return prefix + scope }
function current(scope: string) {
  try { return sessionStorage.getItem(key(scope)) ?? undefined } catch { return undefined }
}
function parse(raw: string | null, slot: string): InlineReviewDraft | undefined {
  if (!raw) return
  try {
    const d = JSON.parse(raw)
    if (typeof d.before === 'string' && typeof d.after === 'string' && typeof d.original === 'string' &&
      typeof d.text === 'string' && (d.document === undefined || d.document === true && d.original === d.after) && Number.isInteger(d.line) && d.line >= 0 && Number.isInteger(d.caret) && Number.isFinite(d.time)) return { ...d, slot }
  } catch { /* A damaged local copy must never be replayed. */ }
}
export function readInlineReviewDraft(scope: string): { draft: InlineReviewDraft; sameTab: boolean } | undefined {
  const root = key(scope) + ':'
  const own = current(scope)
  const records = new Map<string, InlineReviewDraft>()
  for (const [slot, draft] of volatile) if (slot.startsWith(root)) records.set(slot, draft)
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const slot = localStorage.key(i)
      if (!slot?.startsWith(root)) continue
      const draft = parse(localStorage.getItem(slot), slot)
      if (draft && !records.has(slot)) records.set(slot, draft)
    }
  } catch { /* In-memory copies remain recoverable in the current document. */ }
  const draft = (own ? records.get(own) : undefined) ?? [...records.values()].sort((a, b) => b.time - a.time)[0]
  return draft ? { draft, sameTab: own === draft.slot || volatile.has(draft.slot) } : undefined
}
export function writeInlineReviewDraft(scope: string, value: Omit<InlineReviewDraft, 'slot' | 'time'>, slot?: string): InlineReviewDraft {
  const root = key(scope) + ':'
  const id = slot?.startsWith(root) ? slot : root + Date.now() + '-' + Math.random().toString(36).slice(2)
  const draft = { ...value, slot: id, time: Date.now() }
  try {
    localStorage.setItem(id, JSON.stringify(draft))
    volatile.delete(id)
  } catch { volatile.set(id, draft) }
  try { sessionStorage.setItem(key(scope), id) } catch { /* The stored copy can still be explicitly recovered. */ }
  updateUnloadGuard()
  return draft
}
export function discardInlineReviewDraft(scope: string, draft: InlineReviewDraft) {
  const saved = volatile.get(draft.slot)
  if (saved?.time === draft.time && saved.text === draft.text) volatile.delete(draft.slot)
  try {
    const persisted = parse(localStorage.getItem(draft.slot), draft.slot)
    if (persisted?.time === draft.time && persisted.text === draft.text) localStorage.removeItem(draft.slot)
    if (current(scope) === draft.slot) sessionStorage.removeItem(key(scope))
  } catch { /* A failed cleanup must not delete an unrelated copy. */ }
  updateUnloadGuard()
}
