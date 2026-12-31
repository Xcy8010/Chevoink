import { useEffect } from 'react'
import type { QueryClient, QueryKey } from '@tanstack/react-query'
import type { CreditAccountSummary } from '../../shared/contracts'
import { DEVICE_SELECTION_KEY, selectedDevice } from '@/lib/auth-token'
import { useShellStore } from '@/store/useShellStore'
import { buildApiUrl } from './api-base'
import { backgroundLogin, noticePreference, preferenceChanged } from '../features/ink-assistant/notice-preference'
import { listenInkStudio } from '../features/ink-assistant/ink-studio-sync'

const announcementKeys = [['site-content', 'announcement-inbox'], ['site-content', 'public']] as const
const creditKeys = [['credits', 'summary'], ['credits', 'usage'], ['credits', 'activity']] as const
const publicModelConfigKey = ['ai', 'public-config'] as const
const modelKeys = [...creditKeys, publicModelConfigKey, ['admin', 'models']] as const
const billingKeys = [['credits'], publicModelConfigKey] as const
export const BILLING_CHANGE_STORAGE_KEY = 'chevoink:bill-changed'
type ConfigurationTopic = 'announcements' | 'models' | 'credits' | 'membership' | 'all'
const pendingRefresh = new WeakMap<QueryClient, { keys: Set<QueryKey>; done: Promise<void> }>()

/** A single save can arrive by server event, browser broadcast and mutation response. */
export function refreshConfigurationQueries(client: QueryClient, topic: ConfigurationTopic) {
  const keys = topic === 'announcements' ? announcementKeys : topic === 'models' ? modelKeys : topic === 'credits' ? creditKeys : topic === 'membership' ? billingKeys : [...announcementKeys, ...modelKeys]
  const pending = pendingRefresh.get(client)
  if (pending) {
    keys.forEach(key => pending.keys.add(key))
    return pending.done
  }
  const batch = new Set<QueryKey>(keys)
  const done = new Promise<void>(resolve => window.setTimeout(resolve, 50)).then(async () => {
    pendingRefresh.delete(client)
    await Promise.all([...batch].map(async queryKey => {
      await client.cancelQueries({ queryKey, predicate: query => query.state.fetchStatus === 'fetching' && query.state.data === undefined })
      await client.invalidateQueries({ queryKey })
    }))
  })
  pendingRefresh.set(client, { keys: batch, done })
  return done
}

export function useLiveConfiguration(client: QueryClient, authStatus: string, viewerId: string | null) {
  const device = useShellStore(state => state.deviceSessionId)
  useEffect(() => {
    if (authStatus !== 'guest' && authStatus !== 'authenticated') return
    const owner = authStatus === 'authenticated' ? viewerId : null
    const studio = owner ? listenInkStudio(client, owner) : null
    let source: EventSource | undefined
    let retryNeeded = false
    let retryTimer: number | undefined
    let delay = 5_000
    let background: string | undefined

    function refresh(topic: ConfigurationTopic) {
      if (document.visibilityState !== 'hidden') void refreshConfigurationQueries(client, topic)
    }

    function onStorage(event: StorageEvent) {
      if (device && event.key === DEVICE_SELECTION_KEY && selectedDevice() !== device) return stop()
      if (owner && event.key === noticePreference(owner)) updateConnection()
      if (event.key === BILLING_CHANGE_STORAGE_KEY) void refreshConfigurationQueries(client, 'membership')
    }

    function disconnect() {
      window.clearTimeout(retryTimer)
      retryTimer = undefined
      const previous = source
      source = undefined
      previous?.close()
      retryNeeded = true
    }

    function retry() {
      window.clearTimeout(retryTimer)
      retryTimer = undefined
      updateConnection()
    }

    function updateConnection() {
      if (typeof EventSource === 'undefined') return
      const hidden = document.visibilityState === 'hidden'
      const binding = hidden && owner ? backgroundLogin(owner) : undefined
      if (hidden && !binding) return disconnect()
      if (background !== binding && (source || retryTimer !== undefined)) disconnect()
      if (source || retryTimer !== undefined) return
      if (navigator.onLine === false) return disconnect()

      background = binding
      const suffix = background ? '?inkBackground=1' : ''
      const connection = new EventSource(buildApiUrl('/api/site-content/updates' + suffix), { withCredentials: true })
      source = connection
      function listen(name: string, handle: (event: Event) => void) {
        connection.addEventListener(name, event => {
          if (source === connection) handle(event)
        })
      }
      const wakeInk = () => window.dispatchEvent(new Event('chevoink:ink-updated'))
      listen('announcements', () => refresh('announcements'))
      listen('models', () => refresh('models'))
      if (studio) {
        listen('credit-reset', () => refresh('credits'))
        listen('membership', () => refresh('membership'))
        listen('ink', wakeInk)
        listen('ink-studio', event => studio.receive((event as MessageEvent).data))
      }
      connection.onopen = () => {
        if (source !== connection) return
        delay = 5_000
        if (!retryNeeded) return
        retryNeeded = false
        refresh('all')
        studio?.recover()
        if (studio) window.dispatchEvent(new CustomEvent('chevoink:ink-updated', { detail: 'reconnect' }))
      }
      connection.onerror = () => {
        if (source !== connection) return
        retryNeeded = true
        // CONNECTING already retries natively. A rejected HTTP response can
        // leave the stream permanently CLOSED, even on a healthy network.
        if (connection.readyState !== EventSource.CLOSED) return
        disconnect()
        retryTimer = window.setTimeout(retry, delay)
        delay = Math.min(delay * 2, 60_000)
      }
    }

    updateConnection()
    if (owner) window.addEventListener('storage', onStorage)
    window.addEventListener('online', retry)
    window.addEventListener(preferenceChanged, updateConnection)
    document.addEventListener('visibilitychange', updateConnection)
    function stop() {
      studio?.stop()
      disconnect()
      window.removeEventListener('storage', onStorage)
      window.removeEventListener('online', retry)
      window.removeEventListener(preferenceChanged, updateConnection)
      document.removeEventListener('visibilitychange', updateConnection)
    }
    return stop
  }, [authStatus, client, viewerId, device])
}

/** One timer for all visible credit views, scheduled from the server's reset window. */
export function useCreditResetRefresh(client: QueryClient, viewerId: string | null) {
  useEffect(() => {
    if (!viewerId) return
    const cache = client.getQueryCache()
    let timer: number | undefined
    let scheduledAt = Infinity
    let handledReset = 0

    function schedule() {
      let next = Infinity
      let reset = 0
      if (document.visibilityState !== 'hidden') {
        for (const query of creditKeys.flatMap(queryKey => cache.findAll({ queryKey, type: 'active' }))) {
          const data = query.state.data as CreditAccountSummary | { account: CreditAccountSummary } | undefined
          const account = data && 'account' in data ? data.account : data
          if (!account) continue
          const formal = account.formalMembership
          const boundaries = formal ? [formal.resetsAt, formal.subscriptionEndsAt] : account.publicBetaEnabled ? [account.resetsAt] : []
          const boundary = Math.min(...boundaries.map(time => Date.parse(time ?? '')).filter(time => time > handledReset))
          if (!Number.isFinite(boundary)) continue
          const serverTime = Date.parse(account.modelPricesAsOf ?? '')
          const due = Number.isFinite(serverTime) ? query.state.dataUpdatedAt + boundary - serverTime : boundary
          if (due < next) { next = due; reset = boundary }
        }
      }
      if (next === scheduledAt) return
      window.clearTimeout(timer)
      scheduledAt = next
      if (!Number.isFinite(next)) return
      timer = window.setTimeout(() => {
        scheduledAt = Infinity
        if (document.visibilityState === 'hidden') return
        if (Date.now() + 50 < next) { schedule(); return }
        handledReset = reset
        void refreshConfigurationQueries(client, 'membership')
      }, Math.min(Math.max(0, next - Date.now()) + 50, 2_147_483_647))
    }

    const unsubscribe = cache.subscribe(event => {
      if (event.query.queryKey[0] === 'credits') schedule()
    })
    document.addEventListener('visibilitychange', schedule)
    schedule()
    return () => {
      unsubscribe()
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', schedule)
    }
  }, [client, viewerId])
}

type ModelPriceSchedule = {
  freePromotion?: { endsAt: string } | null
  activity?: { nextSwitchAt: string | null; asOf: string } | null
}

export function nextModelPriceRefreshAt(models: readonly ModelPriceSchedule[], updatedAt: number, serverAsOf?: string) {
  let next = Infinity
  for (const model of models) {
    const asOf = Date.parse(serverAsOf ?? model.activity?.asOf ?? '')
    const snapshotTime = Number.isFinite(asOf) ? asOf : updatedAt
    for (const boundary of [model.freePromotion?.endsAt, model.activity?.nextSwitchAt]) {
      const time = Date.parse(boundary ?? '')
      if (time > snapshotTime) next = Math.min(next, updatedAt + time - snapshotTime)
    }
  }
  return Number.isFinite(next) ? next + 50 : undefined
}

/** Schedule one refresh of the shared query at its earliest price boundary. */
export function useModelPriceRefresh(client: QueryClient, queryKey: QueryKey, dueAt: number | undefined) {
  useEffect(() => {
    if (dueAt === undefined) return
    const deadline = dueAt
    let timer: number
    let refreshed = false
    function refreshWhenDue() {
      window.clearTimeout(timer)
      if (refreshed || document.visibilityState === 'hidden') return
      const remaining = deadline - Date.now()
      if (remaining > 0) timer = window.setTimeout(refreshWhenDue, Math.min(remaining, 2_147_483_647))
      else {
        refreshed = true
        void client.invalidateQueries({ queryKey, exact: true }, { cancelRefetch: false })
      }
    }
    refreshWhenDue()
    document.addEventListener('visibilitychange', refreshWhenDue)
    return () => {
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', refreshWhenDue)
    }
  }, [client, dueAt, queryKey])
}
