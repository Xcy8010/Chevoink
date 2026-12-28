import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type PropsWithChildren } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { InkView } from '../../../shared/contracts/ink-assistant'
import { assistantRoute, inkApi, readPetPreferences, type InkIdentity, type PetPreferences } from './ink-client'
import { InkContext, type InkSessionState } from './ink-context'
import { listenForNotices } from './ink-notices'
import { inboxReader, inboxSync } from './inbox-reader'
import { useShellStore } from '@/store/useShellStore'
import { useInkDraftScope } from './thread/use-ink-draft'
import { keepFailedChats } from './thread/ink-retry-cache'
import { keepComposition } from './thread/draft-storage'
import { useInspectorSession } from './thread/use-activity-panel'

const InkDock = lazy(() => import('./InkDock'))
const InkPetDialog = lazy(() => import('./InkPetDialog'))

// The provider is tied to the authenticated query scope. Clock, SSE and
// broadcast events invalidate data only. A receipt comes from a visible
// message list after layout, never from a background query.
export function InkSession({ children, owner }: PropsWithChildren<{ owner: string | null }>) {
  const client = useQueryClient()
  const navigate = useNavigate()
  const { pathname, search } = useLocation()
  const binding = useRef<InkSessionState['binding']['current']>(null)
  const [invited, setInvited] = useState(false)
  const [toast, setToast] = useState('')
  const [count, setCount] = useState(0)
  const reader = useRef<ReturnType<typeof inboxReader> | null>(null)
  const feed = useRef<{ owner: string; sync: ReturnType<typeof inboxSync> } | null>(null)
  const channel = useRef<BroadcastChannel | null>(null)
  const full = assistantRoute(pathname, search)
  const novelId = /^\/studio\/novel\/([^/]+)/.exec(pathname)?.[1]
  const [saved, setSaved] = useState<{ owner: string; value: PetPreferences }>()
  const [popup, setPopup] = useState<{ owner: string; open: boolean }>()
  const identity = useQuery({
    queryKey: ['ink', owner, 'identity'],
    queryFn: ({ signal }) => inkApi.identity(signal),
    enabled: !!owner,
    retry: 1, staleTime: 30_000, refetchOnWindowFocus: true,
    refetchInterval: query => query.state.data?.profile ? 120_000 : false,
    refetchIntervalInBackground: false,
  })
  const refresh = useCallback((broadcast = false) => {
    if (!owner || feed.current?.owner !== owner) return
    void feed.current.sync.request()
    if (broadcast) channel.current?.postMessage('changed')
  }, [owner])
  const updated = useCallback(({ inbox, epoch, version, profile, silence, quietOnce }: InkView) => {
    reader.current?.receive(inbox)
    client.setQueryData<InkIdentity>(['ink', owner, 'identity'], prior => {
      if (prior && (prior.epoch > epoch || prior.epoch === epoch && (
        prior.version > version || prior.inbox.received > inbox.received || prior.inbox.seen > inbox.seen))) return prior
      return { inbox, epoch, version, profile, silence, quietOnce }
    })
  }, [client, owner])
  useLayoutEffect(() => {
    setCount(0)
    setInvited(false)
    setToast('')
    if (!owner) return
    const mailbox = inboxReader({
      changed: () => setCount(mailbox.unread()),
      seen: inkApi.seen,
      signal: () => channel.current?.postMessage('changed'),
    })
    const filters = { queryKey: ['ink', owner] }
    const scheduler = inboxSync(
      () => client.isFetching(filters) > 0,
      () => client.invalidateQueries(filters, { cancelRefetch: false }),
    )
    feed.current = { owner, sync: scheduler }
    reader.current = mailbox
    setSaved({ owner, value: readPetPreferences(owner) })
    try { setPopup({ owner, open: sessionStorage.getItem('chevoink:ink:mini:' + owner) === '1' }) } catch { /* optional */ }
    let debounce = 0
    function sync() {
      if (document.visibilityState === 'hidden') return
      clearTimeout(debounce)
      debounce = window.setTimeout(() => refresh(), 60)
    }
    function external(event: StorageEvent) {
      if (owner && event.key === 'chevoink:ink:pet:' + owner) setSaved({ owner, value: readPetPreferences(owner) })
    }
    try {
      if (typeof BroadcastChannel !== 'undefined') {
        channel.current = new BroadcastChannel('chevoink:ink:' + owner)
        channel.current.onmessage = sync
      }
    } catch { /* Same-origin event stream still works. */ }
    window.addEventListener('chevoink:ink-updated', sync)
    window.addEventListener('online', sync)
    window.addEventListener('pageshow', sync)
    window.addEventListener('storage', external)
    document.addEventListener('visibilitychange', sync)
    return () => {
      window.removeEventListener('chevoink:ink-updated', sync)
      window.removeEventListener('online', sync)
      window.removeEventListener('pageshow', sync)
      window.removeEventListener('storage', external)
      document.removeEventListener('visibilitychange', sync)
      clearTimeout(debounce)
      channel.current?.close()
      channel.current = null
      mailbox.stop()
      scheduler.stop()
      feed.current = null
      reader.current = null
    }
  }, [client, owner, refresh])
  useEffect(() => {
    if (identity.data) {
      reader.current?.receive(identity.data.inbox)
      void reader.current?.flush()
    }
  }, [identity.data, identity.dataUpdatedAt])
  useEffect(() => {
    if (!toast) return
    const timeout = window.setTimeout(() => setToast(''), 2900)
    return () => clearTimeout(timeout)
  }, [toast])
  const pet = owner && saved?.owner === owner ? saved.value : readPetPreferences(owner ?? '')
  const adopted = !!identity.data?.profile
  const mini = !!owner && popup?.owner === owner && popup.open && !full && adopted
  const changeMini = useCallback((open: boolean) => {
    if (!owner) return
    setPopup({ owner, open })
    try { sessionStorage.setItem('chevoink:ink:mini:' + owner, open ? '1' : '0') } catch { /* optional */ }
  }, [owner])
  const setPet = useCallback((patch: Partial<PetPreferences>) => {
    if (!owner) return
    const value = { ...readPetPreferences(owner), ...patch }
    setSaved({ owner, value })
    try { localStorage.setItem('chevoink:ink:pet:' + owner, JSON.stringify(value)) } catch { /* in memory */ }
  }, [owner])
  const togglePet = useCallback(() => {
    if (!adopted) { setInvited(true); return }
    if (pet.show) {
      setToast('已隐藏伙伴，可在个人菜单或用 Alt + Shift + P 恢复。')
      changeMini(false)
    }
    setPet({ show: !pet.show })
  }, [adopted, pet.show, changeMini, setPet])
  useEffect(() => {
    if (!owner) return
    function hotkey(event: KeyboardEvent) {
      if (event.repeat || event.defaultPrevented || event.ctrlKey || event.metaKey || !event.shiftKey || !event.altKey ||
          event.code !== 'KeyP' || document.querySelector('dialog[open]')) return
      event.preventDefault()
      togglePet()
    }
    window.addEventListener('keydown', hotkey)
    return () => window.removeEventListener('keydown', hotkey)
  }, [owner, togglePet])

  // The router can defer navigation. Retire the mini window only once the
  // workspace owns the conversation, without visiting the desktop in between.
  useLayoutEffect(() => { if (full) changeMini(false) }, [full, changeMini])
  useEffect(() => {
    if (!adopted || !owner) return
    return listenForNotices(owner, () => {
      setInvited(false)
      if (binding.current) binding.current.open()
      else navigate('/studio?assistant=ink')
    })
  }, [owner, adopted, navigate])

  const available = adopted && pet.show && (pet.scope === 'all' || /^\/studio(?:\/|$)/.test(pathname))
    && !/^\/(?:login|register|checkout|packs|plan)(?:\/|$)/.test(pathname)
  const present = adopted && (available || mini || full)
  const epoch = identity.data?.epoch
  useInspectorSession(owner, epoch)
  const device = useShellStore(state => state.sessionUser?.id === owner ? state.deviceSessionId : null)
  const draft = useInkDraftScope(owner, epoch, device)
  useEffect(() => keepFailedChats(draft.outbox, device), [draft, device])
  useLayoutEffect(() => keepComposition(draft, device), [draft, device])
  const fish = identity.data?.profile?.look === 'fish'
  // Same player across route and Shadow DOM changes, never across accounts or resets.
  const portrait = useMemo<InkSessionState['portrait']>(() => ({ owner, epoch, fish, present }), [owner, epoch, fish, present])
  useLayoutEffect(() => () => {
    portrait.current?.dispose()
    portrait.current = undefined
  }, [portrait])
  if (!owner) return <InkContext.Provider value={null}>{children}</InkContext.Provider>
  function open() {
    setInvited(false)
    if (binding.current) { binding.current.open(); return }
    navigate('/studio?assistant=ink')
  }
  function leave(keepMini = false) {
    changeMini(keepMini)
    if (full) {
      const params = new URLSearchParams(search)
      params.delete('assistant')
      navigate({ pathname, search: params.toString() }, { replace: true, preventScrollReset: true })
    }
  }
  return <InkContext.Provider value={{
    owner, full, mini, novelId, identity: identity.data, failed: identity.isError, pet, portrait, draft, unread: count, binding,
    togglePet, setPet, open, leave, changeMini, viewed: inbox => { void reader.current?.viewed(inbox) }, refresh, updated,
  }}>
    {children}
    <Suspense fallback={null}>
      {!full && (available || mini) && <InkDock key={owner} showPet={available}/>}
      {invited && <InkPetDialog onDismiss={() => setInvited(false)} onAdopt={open}/>}
    </Suspense>
    {toast && <div role="status" className="pointer-events-none fixed inset-x-0 top-3 z-[230] flex justify-center px-3">
      <span className="rounded-full border border-[var(--border-default)] bg-[var(--surface-muted)] px-4 py-2.5 text-sm text-[var(--text-primary)]">{toast}</span>
    </div>}
  </InkContext.Provider>
}
