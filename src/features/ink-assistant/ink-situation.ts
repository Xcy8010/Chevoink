import type { InkSituation } from '../../../shared/contracts/ink-assistant'
import type { InkIdentity } from './ink-client'
import type { InkSessionState } from './ink-context'

export function latestIdentity(prior: InkIdentity | undefined, next: InkIdentity, projected = false) {
  if (!prior || prior.epoch !== next.epoch) return prior && prior.epoch > next.epoch ? prior : next
  const state = prior.version > next.version ? prior : next
  const delivery = projected || prior.version > next.version ? prior.lastDelivery : next.lastDelivery
  const lastDelivery = delivery && delivery.sequence > Math.max(prior.inbox.seen, next.inbox.seen) ? delivery : undefined
  if (state.lastDelivery === lastDelivery && state.inbox.received >= Math.max(prior.inbox.received, next.inbox.received) &&
      state.inbox.seen >= Math.max(prior.inbox.seen, next.inbox.seen)) return state
  return { ...state, lastDelivery, inbox: { ...state.inbox, received: Math.max(prior.inbox.received, next.inbox.received),
    seen: Math.max(prior.inbox.seen, next.inbox.seen) } }
}

type Page = NonNullable<InkSituation['previous']>
export function inkPage(pathname: string, setting?: string, chapter?: InkSituation['chapter']): Page {
  const section = pathname.split('/')[1]
  if (setting || section === 'settings') return 'settings'
  if (chapter) return 'editor'
  if (section === 'studio' || section === 'community' || section === 'account') return section
  return section === 'novel' ? 'reading' : 'other'
}

const reference = (id?: string) => id && /^[\w-]{1,64}$/u.test(id) ? id : undefined
type Hooks = InkSessionState['binding']['current']

// The workspace publishes committed changes in its layout effect, including
// task switches and settings dialogs that never change the route.
export function inkVisits() {
  let previous: Page | undefined
  let recent: InkSituation['recent']
  let visitedAt: number | undefined
  let entry: InkSituation['entry'] | undefined
  return {
    fromPet() { entry = 'pet' },
    route(pathname: string, full: boolean) {
      const novelId = reference(/^\/studio\/novel\/([^/]+)/u.exec(pathname)?.[1])
      let hooks: Hooks = null
      function surface() {
        const setting = hooks?.setting && /^[a-z0-9-]{1,50}$/u.test(hooks.setting) ? hooks.setting : undefined
        const saved = novelId && !setting ? hooks?.chapter : undefined
        const chapter = saved && reference(saved.id) && saved.savedAt !== undefined && Number.isSafeInteger(saved.savedAt) && saved.savedAt >= 0
          ? { id: saved.id, savedAt: saved.savedAt,
            ...(saved.start !== undefined && saved.end !== undefined && Number.isSafeInteger(saved.start) &&
              Number.isSafeInteger(saved.end) && saved.start >= 0 && saved.end > saved.start &&
              { start: saved.start, end: saved.end }) } : undefined
        return { setting, chapter }
      }
      function visit() {
        if (full) return
        const { setting, chapter } = surface()
        entry = undefined
        previous = inkPage(pathname, setting, chapter)
        visitedAt = Date.now()
        if (novelId && hooks) recent = { novelId, at: visitedAt, sessionId: reference(hooks.sessionId) }
      }
      const binding = {
        get current() { return hooks },
        set current(value: Hooks) {
          hooks = value
          if (hooks) visit()
        },
      }
      function situation(mini: boolean): InkSituation {
        const { setting, chapter } = surface()
        const now = Date.now()
        const fresh = (at?: number) => at !== undefined && now >= at && now - at < 30 * 60_000
        return {
          page: full && !setting ? 'assistant' : inkPage(pathname, setting, chapter),
          entry: mini ? 'pet' : full ? entry ?? (novelId ? 'studio' : 'sidebar') : 'chat',
          previous: fresh(visitedAt) ? previous : undefined, setting, chapter,
          recent: fresh(recent?.at) ? recent : undefined,
        }
      }
      return { binding, novelId, visit, situation }
    },
  }
}
