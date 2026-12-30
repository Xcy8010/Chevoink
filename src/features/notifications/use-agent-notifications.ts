import { useEffect } from 'react'
import { requestJson } from '@/app/api-client'
import { notify, visibleTaskSession } from './delivery'
import { advanceAgentNoticeCursor, agentNoticeCursor, agentNoticeFloor, markAgentSessionRead, rememberAgentNotice } from './agent-unread'

export type AgentNoticeEvent = {
  id: string; sessionId: string; novelId: string; runId: string; seq: number
  kind: 'message' | 'done' | 'failed' | 'question' | 'approval'; at: string
  messageId?: string; title?: string; body?: string
}
type Feed = { serverAt: string; items: AgentNoticeEvent[]; nextCursor?: string }
const words = {
  message: ['新消息', '墨域写作助手为你发送了一条新消息。'],
  done: ['任务完成', '墨域写作助手已完成任务，点击查看。'],
  failed: ['任务异常结束', '这项任务需要你查看当前处理结果。'],
  question: ['需要你的回复', '墨域写作助手有一个问题需要你回答。'],
  approval: ['需要你的授权', '墨域写作助手正在等待你的确认。'],
} as const
export const agentNoticeWake = 'chevoink:agent-notification-wake'
export type AgentNoticeHint = { sessionId: string; runId: string; throughSeq: number }
export function wakeAgentNotice(hint?: AgentNoticeHint) { window.dispatchEvent(new CustomEvent(agentNoticeWake, { detail: hint })) }
const fresh = (at: number, server: number) => Number.isFinite(at) && Number.isFinite(server) && at <= server && server - at <= 15_000

export function useAgentNotifications(owner: string | null, device: string | null) {
  useEffect(() => {
    if (!owner) return
    const account = owner
    const controller = new AbortController()
    const active = () => !controller.signal.aborted
    let since = agentNoticeCursor(account)
    let floor = agentNoticeFloor(account)
    let running = false, queued = false, initial = true, catchup = true
    const exact = new Map<string, AgentNoticeHint>()
    let timer: number | undefined
    const viewed = () => {
      const session = visibleTaskSession()
      if (session && active()) void markAgentSessionRead(account, session, active)
    }
    async function accept(page: Feed, requestedAt: number, hint?: AgentNoticeHint) {
      for (const item of page.items) {
        if (!active()) return
        const at = Date.parse(item.at)
        const exactNew = !initial && hint && item.runId === hint.runId && item.sessionId === hint.sessionId &&
          item.seq === hint.throughSeq && fresh(at, Date.parse(page.serverAt))
        if (!Number.isFinite(at) || floor && at < Date.parse(floor) && !exactNew) continue
        const watched = visibleTaskSession() === item.sessionId
        await rememberAgentNotice(account, { id: item.id, session: item.sessionId, at }, watched, active)
        if (!active()) return
        if (!initial && Date.now() - requestedAt <= 15_000 && fresh(at, Date.parse(page.serverAt))) {
          const [title, body] = words[item.kind]
          notify(account, { id: 'agent:' + item.id, session: item.sessionId, kind: item.kind === 'message' ? 'done' : item.kind,
            foreground: { id: 'agent:' + item.id, kind: item.kind, avatar: 'agent',
              source: item.title || '墨域写作助手', title, body: item.body ?? body, at,
              route: '/studio/novel/' + encodeURIComponent(item.novelId) + '?session=' + encodeURIComponent(item.sessionId) } })
        }
      }
    }
    async function refresh() {
      if (!active() || !navigator.onLine) return
      if (running) { queued = true; return }
      running = true
      try {
        if (catchup || initial) {
          catchup = false
          let after: string | undefined, serverAt: string | undefined
          do {
            const query = new URLSearchParams()
            if (since) query.set('since', since)
            if (after) query.set('after', after)
            const requestedAt = Date.now()
            const page = await requestJson<Feed>('/api/agent/notifications?' + query.toString(), { signal: controller.signal }, { retryRead: false })
            if (!active()) return
            serverAt ??= page.serverAt
            await accept(page, requestedAt)
            after = page.nextCursor
          } while (after && active())
          if (serverAt && active()) {
            since = serverAt
            floor ??= serverAt
            await advanceAgentNoticeCursor(account, serverAt, active)
            initial = false
          }
        }
        for (const [run, hint] of exact) {
          const query = new URLSearchParams({ runId: hint.runId, sessionId: hint.sessionId, throughSeq: String(hint.throughSeq) })
          if (since) query.set('since', since)
          let next: string | undefined
          do {
            if (next) query.set('after', next)
            const requestedAt = Date.now()
            const page = await requestJson<Feed>('/api/agent/notifications?' + query.toString(), { signal: controller.signal }, { retryRead: false })
            if (!active()) return
            await accept(page, requestedAt, hint)
            next = page.nextCursor
          } while (next && active())
          if (exact.get(run) === hint) exact.delete(run)
        }
        viewed()
      } catch { catchup = true /* The next hint/interval resumes the same cursor; never invent a message. */ }
      finally {
        running = false
        if (queued && active()) { queued = false; schedule() }
      }
    }
    function onHint(event: Event) {
      const hint = (event as CustomEvent<AgentNoticeHint | undefined>).detail
      if (hint && (!exact.has(hint.runId) || exact.get(hint.runId)!.throughSeq < hint.throughSeq)) exact.set(hint.runId, hint)
      if (!hint) catchup = true
      schedule()
    }
    function wake() { catchup = true; schedule() }
    function schedule() {
      window.clearTimeout(timer)
      timer = window.setTimeout(() => void refresh(), 60)
    }
    const interval = window.setInterval(wake, 20_000)
    window.addEventListener(agentNoticeWake, onHint)
    window.addEventListener('online', wake)
    window.addEventListener('focus', wake)
    window.addEventListener('focus', viewed)
    window.addEventListener('chevoink:task-view', viewed)
    document.addEventListener('visibilitychange', wake)
    document.addEventListener('visibilitychange', viewed)
    wake()
    return () => {
      controller.abort()
      window.clearTimeout(timer)
      window.clearInterval(interval)
      window.removeEventListener(agentNoticeWake, onHint)
      window.removeEventListener('online', wake)
      window.removeEventListener('focus', wake)
      window.removeEventListener('focus', viewed)
      window.removeEventListener('chevoink:task-view', viewed)
      document.removeEventListener('visibilitychange', wake)
      document.removeEventListener('visibilitychange', viewed)
    }
  }, [owner, device])
}
