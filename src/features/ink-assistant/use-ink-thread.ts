import { admission, admissionMs, backgroundWork, threadWork, userTurn } from './thread/timeline'
import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { ToastContext } from '@/components/ui/toast-context'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { InkAction, InkReply, InkTurn, InkView } from '../../../shared/contracts/ink-assistant'
import { useShellStore } from '@/store/useShellStore'
import { coverQuestionForDraft, useMessageSequence } from './thread/use-message-sequence'
import { useReactions } from './thread/use-reactions'
import { useInkHistory } from './thread/use-ink-history'
import { accessLost } from './thread/history-checks'
import { bindDrawing, createInkOutbox, ordinaryChat, projectOutbox, type Submission } from './thread/ink-outbox'
import { pendingChatSave } from './thread/ink-retry-cache'
import { useOriginals } from './thread/ink-originals'
import { useInk } from './ink-context'
import { sendContext } from './ink-situation'
import { useDeliveryReceipts } from './use-ink-receipts'
import { command, inkApi } from './ink-client'
import { cancelInkSettings, prepareInkSettings, useRefreshInkSettings } from './ink-device-settings'
import { useInkCreditReceipts } from './ink-credit-receipts'
import { publishInkStudio } from './ink-studio-sync'

function sendError(error: unknown) {
  if (!navigator.onLine) return '网络已断开，请联网后重试。'
  const status = error && typeof error === 'object' && 'status' in error ? error.status : undefined
  const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined
  if (code === 'INK_UNAVAILABLE') return '暂时联系不上小墨，请稍后再试。'
  if (code === 'ACCOUNT_FEATURE_RESTRICTED') return '当前账号使用受限，请查看处置通知。'
  if (code === 'AUTH_PHONE_VERIFICATION_REQUIRED') return '请先完成账号验证。'
  if (code === 'AUTH_ACTIVITY_SESSION_CHANGED') return '登录账号已切换，请刷新页面。'
  if (code === 'AUTH_SESSION_UNAVAILABLE' || code === 'AUTH_REVOCATION_UNAVAILABLE') return '暂时无法验证登录状态，请稍后再试。'
  if (status === 408 || status === 504 || (error instanceof Error && error.name === 'TimeoutError'))
    return '请求超时，发送结果待确认。'
  if (status === 400) return '消息内容有误，请检查后再试。'
  if (status === 401) return '登录已过期，请重新登录。'
  if (status === 403) return '当前账号无权执行此操作。'
  if (status === 404) return '未找到原消息或服务。'
  if (status === 405) return '当前服务不支持此操作。'
  if (status === 409) return '消息状态已变化，请刷新后查看。'
  if (status === 413) return '消息或附件过大，请精简后再发。'
  if (status === 429) return '请求过于频繁，请稍后重试。'
  if (typeof status === 'number' && status >= 500) return '服务暂时不可用，请稍后重试。'
  if (error instanceof TypeError) return '连接失败，请检查网络后重试。'
  return '暂时无法确认发送结果，原消息已保留。'
}

function transientChat(record: Submission, error: unknown) {
  const { action, formId } = record.command
  if (record.deviceApplied || formId || action.kind !== 'chat' ||
      action.image || action.drawing || action.coverQuestionId || action.attachments || action.document ||
      action.deviceReceipt) return false
  // An authenticated text message carries a snapshot even before the server
  // has offered a device change. No claim or apply has run on this first POST.
  if ((record.prepare || action.device || action.deviceCheck) &&
      !(record.prepare && action.device && action.deviceCheck)) return false
  return transientTransport(error)
}

function transientTransport(error: unknown) {
  if (error instanceof TypeError || error instanceof Error && error.name === 'TimeoutError') return true
  // A business response with a specific code remains the recorded failure.
  return !!error && typeof error === 'object' && 'status' in error &&
    [408, 502, 504].includes(Number(error.status)) && !('code' in error && error.code)
}

// A disconnected POST remains in its own outbox. Wait once for connectivity,
// or give an online transport a short settling interval. No background polling.
function networkReady(signal: AbortSignal) {
  return new Promise<boolean>(resolve => {
    let timer: number | undefined
    const finish = (ready: boolean) => {
      window.clearTimeout(timer)
      window.removeEventListener('online', online)
      signal.removeEventListener('abort', abort)
      resolve(ready)
    }
    const online = () => { if (navigator.onLine) finish(true) }
    const abort = () => finish(false)
    if (signal.aborted) { abort(); return }
    signal.addEventListener('abort', abort, { once: true })
    window.addEventListener('online', online)
    const expired = () => finish(false)
    timer = navigator.onLine ? window.setTimeout(() => {
      if (navigator.onLine) finish(true)
      else timer = window.setTimeout(expired, 12_000)
    }, 350) : window.setTimeout(expired, 12_000)
  })
}

function awaitingResult(reply: InkReply) {
  return reply.failure === 'unknown' || !reply.failure &&
    (reply.delivery === 'unanswered' || reply.component?.kind === 'recheck')
}

function waitForCheck(delay: number, signal: AbortSignal) {
  return new Promise<boolean>(resolve => {
    if (signal.aborted) { resolve(false); return }
    const finish = (active: boolean) => {
      window.clearTimeout(timer)
      signal.removeEventListener('abort', stop)
      resolve(active)
    }
    const stop = () => finish(false)
    signal.addEventListener('abort', stop, { once: true })
    const timer = window.setTimeout(() => finish(true), delay)
  })
}

function retryAttempt(reply: InkReply) {
  if (reply.delivery === 'not-sent' && reply.component?.kind !== 'recheck' &&
    reply.failure !== 'unknown' && reply.failure !== 'stale') return reply.retryAttempt
}

function deliveryError(reply: InkReply) {
  switch (reply.failure) {
    case 'unavailable': return '暂时联系不上小墨，请稍后再试。'
    case 'refused': return '小墨未能处理这条消息，请稍后再试。'
    case 'unknown': return '发送结果待确认，请稍后查看。'
    case 'stale': return '消息状态已变化，请查看最新结果。'
    case 'quota': return '小墨的可用额度不足，请查看用量。'
  }
  if (reply.delivery === 'not-sent') return '发送失败，请稍后重试。'
  if (reply.delivery === 'unanswered' || reply.component?.kind === 'recheck') return '发送结果待确认，请稍后查看。'
}

// A single push can include both server acceptance and dispatch. Give an
// outgoing bubble one short delivered frame, without delaying a real reply,
// replaying history or inferring a read from elapsed time.
function useAdmissionFrame(composing: string | undefined, live?: InkTurn) {
  const [outgoing, setOutgoing] = useState<string>()
  const pending = live?.pending && live.id === outgoing ? live.id : undefined
  useLayoutEffect(() => {
    if (composing) { setOutgoing(composing); return }
    if (!pending) { setOutgoing(undefined); return }
    const timer = window.setTimeout(() => setOutgoing(undefined), admissionMs)
    return () => clearTimeout(timer)
  }, [composing, pending])
  return live?.modelHandedAt ? pending : undefined
}

export function useInkThread(parked = false) {
  const toast = useContext(ToastContext)
  const ink = useInk()!
  const { owner, updated, refresh } = ink
  const epoch = ink.identity!.epoch
  const nickname = useShellStore(s => s.sessionUser?.id === owner ? s.sessionUser.nickname?.trim() : '')
  const client = useQueryClient()
  const refreshSettings = useRefreshInkSettings(owner)
  const queryKey = ['ink', owner, 'thread', epoch] as const
  const shared = ink.draft?.outbox
  const outbox = useMemo(() => shared?.owner === owner && shared.epoch === epoch
    ? shared : createInkOutbox(owner, epoch), [shared, owner, epoch])
  const local = useSyncExternalStore(outbox.subscribe, outbox.read, outbox.read)
  const awaitingEcho = [...local.slots.values()].some(item => item?.awaitingEcho)
  const unseen = local.sending && [...local.slots.values()].some(item => item?.turn.pending)
  const active = useRef<typeof outbox>()
  const recovery = useRef<AbortController>()
  const historyRefresh = useRef(new Map<string, number>())
  useLayoutEffect(() => {
    if (parked) return
    active.current = outbox
    const connection = new AbortController()
    recovery.current = connection
    const queued = historyRefresh.current
    return () => { connection.abort(); active.current = undefined; queued.clear() }
  }, [outbox, parked])
  const query = useQuery({
    queryKey,
    enabled: !parked || !client.getQueryData(queryKey),
    queryFn: async ({ signal }) => {
      const page = await inkApi.view(signal)
      const prior = client.getQueryData<InkView>(queryKey)
      // An earlier refresh may finish after an event or a command receipt.
      if (prior && (prior.epoch > page.epoch || prior.epoch === page.epoch &&
        (prior.version > page.version || prior.inbox.received > page.inbox.received))) return prior
      return page
    },
    retry: false,
    refetchOnWindowFocus: !parked,
    refetchOnReconnect: !parked,
    refetchInterval: q => {
      if (parked) return false
      const turns = q.state.data?.turns
      // Back up the event feed during the short admission/handoff gap.
      if (unseen && !turns?.some(t => t.id === local.arrival?.id) ||
          turns?.some(t => t.pending && userTurn(t) && !t.modelHandedAt && !t.modelReadAt && !t.drawing)) return 1800
      // Recover a missed completion wake-up without adding a second timer.
      return awaitingEcho && q.state.status === 'error' || unseen || turns?.some(t => t.pending) ||
        backgroundWork(q.state.data?.working) ? 6000 : false
    },
    gcTime: 120_000,
  })
  const top = accessLost(query.error) ? undefined : query.data
  useLayoutEffect(() => { if (!parked && top) updated(top) }, [top, updated, parked])
  const view = top?.epoch === epoch ? top : undefined
  useDeliveryReceipts(owner, !parked && !query.isError && view?.version === ink.identity?.version ? view : undefined)
  const { isFetching, refetch } = query
  // Older servers can publish a quick acknowledgement before the command
  // returns, without an event. Share one early check across the whole burst.
  useEffect(() => {
    if (parked || !unseen) return
    const timer = window.setTimeout(() => {
      if (navigator.onLine && !document.hidden) void refetch({ cancelRefetch: false })
    }, 500)
    return () => window.clearTimeout(timer)
  }, [outbox, unseen, refetch, parked])
  const attempted = useRef('')
  const identity = ink.identity!
  useEffect(() => {
    // Identity has its own low-frequency refresh. Catch up once if it saw a
    // delivery that the event stream missed, without polling the transcript.
    if (parked || !view || isFetching || !navigator.onLine || document.hidden) return
    const { received, seen } = identity.inbox
    if (identity.version <= view.version && received <= view.inbox.received && seen <= view.inbox.seen) {
      attempted.current = ''
      return
    }
    const key = [owner, epoch, identity.version, received, seen].join(':')
    if (attempted.current === key) return
    attempted.current = key
    void refetch({ cancelRefetch: false })
  }, [owner, epoch, identity, view, isFetching, refetch, parked])
  const [notice, setNotice] = useState('')
  const [offline, setOffline] = useState(!navigator.onLine)
  const { persisted, unread, older, loadingOlder, olderFailed, recheck, watchHistory } =
    useInkHistory(owner, view, refresh, ink.draft, query.dataUpdatedAt, !parked)
  // A retry can advance the live version. Wait for that version's history
  // scanner before checking a saved turn outside the newest page.
  useLayoutEffect(() => {
    if (parked || !view) return
    for (const [id, version] of historyRefresh.current) {
      if (view.version < version) continue
      historyRefresh.current.delete(id)
      void recheck(id, view)
    }
  }, [view, recheck, parked])
  const receive = useCallback((id: string, reply: InkReply) => {
    const notified = publishInkStudio(client, owner, id, reply)
    if (reply.settingsChanged && (!notified || reply.settingsChanged !== 'library') && outbox.receiveSettings(id)) {
      void refreshSettings(reply.settingsChanged)
    }
  }, [client, owner, outbox, refreshSettings])
  useLayoutEffect(() => {
    if (parked) return
    if (accessLost(query.error)) outbox.clear()
    else if (view) {
      // An interrupted POST can still have committed. Only reconcile receipts
      // belonging to this outbox, never a historical change on a new login.
      outbox.reconcile(persisted, receive)
    }
  }, [outbox, local.restored, view, persisted, query.error, receive, parked])
  const credits = useInkCreditReceipts(owner, epoch, persisted, !parked)
  const { react, considering, interrupt, history } = useReactions(owner, epoch, persisted, refresh, toast?.error ?? setNotice)
  useEffect(() => {
    if (parked) { interrupt(); return }
    setOffline(!navigator.onLine)
    const online = () => { setOffline(false); refresh() }
    const lost = () => { setOffline(true); interrupt() }
    window.addEventListener('online', online)
    window.addEventListener('offline', lost)
    return () => {
      window.removeEventListener('online', online)
      window.removeEventListener('offline', lost)
    }
  }, [refresh, interrupt, parked])
  const { rows, retries, ephemeral } = projectOutbox(history, persisted, local)
  const { turns, displayed, composing, opening, typing } = useMessageSequence(outbox, local, view ? rows : [], view)
  const admitted = useAdmissionFrame(composing, view?.turns.find(turn => turn.id === local.arrival?.id))
  const last = rows.at(-1)
  const coverQuestionId = coverQuestionForDraft(view?.coverQuestionId, last && ephemeral.has(last.id) ? last : undefined)
  const profileChoice = view && {
    nickname: nickname ?? '', version: view.version,
    ...admission(view), admitted, sending: local.sending,
    coverQuestionId: view.coverQuestionId, pendingReplacement: view.pendingReplacement,
  }
  const pending = [...turns].reverse().find(t => t.pending)
  const working = !parked && !offline && !query.isError && view?.profile && view.version >= identity.version ? view.working : undefined
  const { work, workTitle } = pending && ephemeral.has(pending.id) ? { work: '', workTitle: undefined }
    : threadWork(view?.turns ?? [], pending, considering || !!typing, working)
  const cancellingDevice = useRef<string>()
  const [deviceBusy, setDeviceBusy] = useState<string>()
  const cancelDevice = view?.cancellableDevice ? async () => {
    const request = view.cancellableDevice
    if (!request || active.current !== outbox || cancellingDevice.current || !navigator.onLine) return
    cancellingDevice.current = request
    setDeviceBusy(request)
    try {
      const response = await cancelInkSettings(ink, request, epoch)
      if (active.current !== outbox) return
      setNotice(response.state === 'cancelled' ? '已取消，这项设置没有改动。'
        : response.state === 'delivered' ? '设置已发到设备，还没收到结果。' : '暂时无法确定这项设置有没有改动。')
    } catch {
      if (active.current === outbox) setNotice('还没收到取消结果，请稍后查看这项设置。')
    } finally {
      cancellingDevice.current = undefined
      if (active.current === outbox) { setDeviceBusy(undefined); refresh() }
    }
  } : undefined

  function report(reply: InkReply) {
    const message = deliveryError(reply)
    if (message && active.current === outbox) toast?.error(message)
  }
  const serverPending = (id: string) => client.getQueryData<InkView>(queryKey)?.turns.some(row => row.id === id && row.pending)
  function liveRecovery(id: string, signal?: AbortSignal) {
    return active.current === outbox && outbox.active(id) && !!signal && !signal.aborted
  }

  // A manual retry owns one finite status check sequence; it never starts
  // a new command while the original has a running or unknown receipt.
  async function originalStatus(id: string, first?: InkReply) {
    const signal = recovery.current?.signal
    if (!signal) return
    let status = first
    let error: unknown
    for (const delay of [0, 350, 1000, 2500]) {
      if (!liveRecovery(id, signal) || delay && !await waitForCheck(delay, signal)) return
      if (!liveRecovery(id, signal)) return
      if (!status || delay) {
        try { status = await inkApi.status(id, epoch); error = undefined }
        catch (failure) {
          if (!transientTransport(failure)) throw failure
          error = failure
          continue
        }
      }
      if (!awaitingResult(status)) return status
      if (serverPending(id)) return status
      // If the original is already running, ordinary transcript refresh
      // handles its progress without repeated status checks or a new send.
      if (!delay) {
        await client.refetchQueries({ queryKey, exact: true, type: 'active' })
        if (!liveRecovery(id, signal)) return
        if (serverPending(id)) return status
      }
    }
    if (status) return status
    if (error) throw error
  }

  async function retryRequest(id: string, post: () => Promise<InkReply>) {
    let reply: InkReply
    try {
      reply = await post()
    } catch (error) {
      if (!transientTransport(error)) throw error
      // An HTTP response can be lost again. Recheck, never repeat the POST.
      const status = await originalStatus(id)
      if (!status || status.absent || status.deviceReady) throw error
      return status
    }
    return awaitingResult(reply) ? await originalStatus(id, reply) : reply
  }

  function reportRetry(id: string, reply: InkReply) {
    if (active.current !== outbox) return
    if (awaitingResult(reply)) {
      if (!serverPending(id)) toast?.error('这次还没能核实原消息，没有重复发送。你可以再次重试。')
    } else if (reply.absent) toast?.error('未找到原消息，无法安全恢复。')
    else report(reply)
  }

  async function dispatch(record: Submission, retry: boolean) {
    const { id } = record.command
    let result: InkReply | 'uncertain' | undefined = 'uncertain'
    try {
      // A lost response can hide a committed change. Only the same session's
      // missing command or an already-applied device receipt can be posted.
      const writing = !retry && record.command.action.kind === 'chat' && pendingChatSave(outbox)
      if (writing) {
        await writing
        if (!outbox.active(id)) return
      }
      let known: InkReply | undefined
      if (retry) {
        const status = await originalStatus(id)
        if (!status || !outbox.active(id) || active.current !== outbox || !outbox.read().slots.get(id)) return
        if (status.absent || status.deviceReady) {
          if (status.absent && status.deviceReady || status.failure || status.delivery || status.component || (record.deviceApplied ? !status.deviceReady : !status.absent)) {
            result = { text: '', delivery: 'unanswered', failure: 'stale' }
            report(result)
            refresh()
            return
          }
          if (status.absent && !record.prepare && !record.deviceApplied && record.command.action.kind === 'chat') {
            const { input, prepare } = prepareInkSettings(ink, record.command.action, view?.profile?.name, id)
            if (prepare) record = { command: { ...record.command, action: input }, prepare }
          }
        } else {
          const attempt = retryAttempt(status)
          if (attempt && record.command.action.kind === 'chat' && !record.prepare && !record.deviceApplied)
            known = await retryRequest(id, () => inkApi.retryOne(epoch, id, attempt))
          else known = status
          if (!known) return
        }
      }
      let reply = known
      let reconciled = false
      if (!reply) {
        try {
          reply = retry && !record.prepare && !record.deviceApplied
            ? await retryRequest(id, () => inkApi.execute(record.command))
            : await inkApi.execute(record.command)
          if (!reply) return
        } catch (error) {
          const scope = recovery.current
          const live = () => active.current === outbox && outbox.active(id) && !!scope && !scope.signal.aborted
          if (retry || !scope || !transientChat(record, error) || !live() ||
              !await networkReady(scope.signal) || !live()) throw error
          // The reconnect refresh can already have recovered the original row.
          if (!outbox.read().slots.get(id)) { result = undefined; return }
          const status = await inkApi.status(id, epoch)
          if (!live()) throw error
          if (!outbox.read().slots.get(id)) { result = undefined; return }
          if (status.deviceOffer || status.devicePlan || status.deviceReady) throw error
          if (!status.absent) {
            reply = status
            reconciled = true
          } else if (!status.failure && !status.delivery && !status.component &&
              !status.text && outbox.read().arrival?.id === id) {
            // Only a proven absent, still-current original command may be sent
            // once more. A new user message supersedes an unstarted old send.
            reply = await inkApi.execute(record.command)
          } else throw error
        }
      }
      if (!outbox.active(id)) return
      if (record.prepare && (reply.deviceOffer || reply.deviceReady === true) && !known) {
        const applied = await record.prepare(reply)
        if (!applied || !outbox.active(id)) {
          if (outbox.active(id)) refresh()
          result = undefined
          return
        }
        record = { command: { ...record.command, action: applied }, deviceApplied: true }
        reply = await inkApi.execute(record.command)
        if (!outbox.active(id)) return
      }
      result = reply
      if (retry) reportRetry(id, reply)
      else if (!reconciled || reply.failure || reply.component?.kind !== 'recheck') report(reply)
      if (record.command.action.kind === 'redeem') credits.receive(record.command.id, reply)
      receive(id, reply)
      // A late answer can already be stored under a separate follow-up id.
      // Let that page take precedence over a provisional, inline answer.
      refresh(true)
      await client.refetchQueries({ queryKey, exact: true, type: 'active' })
      const { action } = record.command
      if (outbox.active(id) && (action.kind === 'withdraw' || action.kind === 'choose-book')) {
        await recheck(action.kind === 'withdraw' ? action.deliveryId : action.imageId, client.getQueryData(queryKey))
      }
    } catch (error) {
      if (outbox.active(id)) {
        if (result === 'uncertain' && active.current === outbox)
          toast?.error(retry && transientTransport(error) ? '暂时没能核实原消息，点重试可以继续。' : sendError(error))
        refresh()
      }
    } finally {
      outbox.finish(record, result)
    }
  }
  async function retryOne(id: string) {
    if (!view || active.current !== outbox || outbox.active(id)) return
    if (!navigator.onLine) { toast?.error(sendError(null)); return }
    const original = retries.find(row => row.command.id === id)
    if (original) {
      if (!submit(original, true)) toast?.error('暂时无法重试，请稍后再试。')
      return
    }
    const row = persisted.get(id) ?? local.slots.get(id)?.turn
    if (!row || !userTurn(row) || row.pending || !row.reply.delivery && row.reply.component?.kind !== 'recheck') return
    if (!outbox.check(id)) return
    const attempt = retryAttempt(row.reply)
    let receipt: InkReply | undefined
    setNotice('')
    try {
      const status = await originalStatus(id)
      if (!status || active.current !== outbox || !outbox.active(id)) return
      const verifiedAttempt = retryAttempt(status)
      if (verifiedAttempt && (attempt ? verifiedAttempt === attempt : awaitingResult(row.reply))) {
        receipt = await retryRequest(id, () => inkApi.retryOne(epoch, id, verifiedAttempt))
        if (receipt && active.current === outbox && outbox.active(id)) receive(id, receipt)
      } else receipt = status
      if (!receipt || active.current !== outbox || !outbox.active(id)) return
      reportRetry(id, receipt)
      refresh(true)
      await client.refetchQueries({ queryKey, exact: true, type: 'active' })
      const latest = client.getQueryData<InkView>(queryKey)
      if (active.current === outbox && latest?.epoch === epoch && !latest.turns.some(turn => turn.id === id)) {
        historyRefresh.current.set(id, latest.version)
      }
    } catch (error) {
      if (active.current === outbox) {
        toast?.error(transientTransport(error) ? '暂时没能核实原消息，点重试可以继续。' : sendError(error))
        refresh()
      }
    } finally { outbox.checked(id, receipt) }
  }
  function submit(record: Submission, retry = false) {
    const action = record.command.action
    // Cancellation belongs to a specific live offer, even while another
    // picture is in flight. It must never reopen its consumed approval.
    const cancelling = action.kind === 'actionCancel' && view?.turns.some(turn =>
      turn.id === action.offerId && (turn.reply.component?.kind === 'action' ||
        turn.id === view.coverQuestionId && turn.reply.component?.kind === 'books') ||
      turn.pending && turn.id === view.pendingReplacement?.turnId && view.pendingReplacement.offerId === action.offerId)
    if (!retry && action.kind === 'actionCancel' && !cancelling) return false
    if (active.current !== outbox || !view || record.command.epoch !== epoch || !navigator.onLine ||
      !retry && pending && !cancelling && !ordinaryChat(action) || !outbox.start(record, retry)) return false
    interrupt()
    setNotice('')
    if (record.command.action.kind === 'redeem') credits.track(record.command.id)
    void dispatch(record, retry)
    return true
  }
  const sendCommand = useOriginals(ink, turns, parked || !view || !!pending || local.sending || !!retries.length, next => {
    if (!view) return false
    bindDrawing(next, rows)
    const { input, prepare } = prepareInkSettings(ink, next.action, view.profile?.name, next.id)
    next.action = input
    return submit({ command: next, prepare })
  })
  function send(action: InkAction) {
    // Snapshot once for both typed and quick replies. Reconciliation and
    // retries submit the stored command without consulting a later route.
    if (action.kind === 'chat' && ink.situation && !action.situation) action = { ...action, ...sendContext(ink, !!action.replyTo) }
    return sendCommand(command(epoch, action))
  }
  const unlisted = retries.filter(({command}) => {
    const row = local.slots.get(command.id)?.turn
    return !row || !row.message && !row.attachmentNames?.length && !(command.action.kind === 'chat' && command.action.image)
  })
  return {
    snapshotAt: query.dataUpdatedAt, refreshing: isFetching,
    view, ...(unread?.length && { unread }), turns, displayed, composing, opening, profileChoice, coverQuestionId, notice, setNotice, react, considering: considering || !!typing, pending, work, workTitle, send, ephemeral,
    older, loadingOlder, olderFailed, sending: local.sending, watchHistory,
    retryOne, cancelDevice, deviceBusy: !!deviceBusy && deviceBusy === view?.cancellableDevice,
    retry: view && retries.length ? () => { submit(unlisted[0] ?? retries[0], true) } : undefined,
    retryNotice: unlisted.length,
    uncertainCount: retries.length,
    reconnect: offline || query.isError || olderFailed,
    reload: () => olderFailed && older ? void older() : void query.refetch(),
  }
}
export type InkThread = ReturnType<typeof useInkThread>
