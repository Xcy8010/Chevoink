// The anonymous draft belongs to this tab until an interactive sign-in claims it.
const guestKey = 'chevoink:guest-composer'
const ownerKey = (owner: string, id: string) => `${guestKey}:${owner}:${id}`
type GuestDraft = { id: string; text: string }
let transient: GuestDraft | null = null
let pending: { owner: string; draft: GuestDraft } | null = null

export function readGuestDraft(): GuestDraft | null {
  try {
    const stored = sessionStorage.getItem(guestKey)
    return stored ? JSON.parse(stored) as GuestDraft : transient
  } catch { return transient }
}

export function writeGuestDraft(text: string): GuestDraft | null {
  const previous = readGuestDraft()
  transient = text ? { id: previous?.id ?? crypto.randomUUID(), text } : null
  try {
    if (transient) sessionStorage.setItem(guestKey, JSON.stringify(transient))
    else sessionStorage.removeItem(guestKey)
  } catch { /* Keep typing if browser storage is unavailable. */ }
  return transient
}

export function guestStudioReturnPath(path: string, search: string, draft: GuestDraft | null) {
  const params = new URLSearchParams(search)
  params.set('session', 'new')
  if (draft) params.set('guestDraft', draft.id)
  else params.delete('guestDraft')
  return path + '?' + params.toString()
}

export function claimGuestDraft(redirect: string, owner: string) {
  const draft = readGuestDraft()
  if (!draft) return
  const target = new URL(redirect || '/', 'https://chevoink.invalid')
  if (target.searchParams.get('guestDraft') === draft.id && target.searchParams.get('session') === 'new') {
    pending = { owner, draft }
    try { sessionStorage.setItem(ownerKey(owner, draft.id), draft.text) }
    catch { /* Same-tab sign-in can still hand over the in-memory text. */ }
  }
  writeGuestDraft('')
}

export function takeGuestDraft(owner: string, id: string) {
  const key = ownerKey(owner, id)
  const match = pending?.owner === owner && pending.draft.id === id ? pending : null
  if (match) pending = null
  try {
    const text = sessionStorage.getItem(key) ?? match?.draft.text ?? null
    sessionStorage.removeItem(key)
    return text
  } catch { return match?.draft.text ?? null }
}
