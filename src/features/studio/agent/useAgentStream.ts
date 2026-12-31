import { mergePendingEvents } from '../../../../shared/agent-stream-batch.js'
import { useCallback, useEffect, useRef, useState } from 'react'

import { isNativeApp } from '@/lib/native-app'
import { useShellStore } from '@/store/useShellStore'
import { subscribeNativeAppActivity } from '../platform-capabilities'
import type { AgentStreamEvent } from '../../../../shared/contracts/index.js'
import { buildAgentStreamUrl, stopDisconnectedAgentRun } from './agentApi'
import { AGENT_RECONNECT_INTERVAL_MS, AGENT_RECONNECT_LIMIT } from '../../../../shared/agent-reconnect.js'
import { clearAgentAccountState, isRunActive, useAgentStore } from './agentStore'
import { clearConnectionObservations, connectionObservation } from './connection-owner'
import { isDeltaEvent, openAgentEventSource, type AgentStreamMessage } from './agent-stream-event-source'

/**
 * SSE 客户端（plan/13 §5.4 + plan/20 §3.1）：
 * - 断线后每 10 秒用同一 run 和已接收的 seq 重新订阅
 * - 终态事件（run.finished / run.paused / 不可恢复 error）后手动关闭，避免无谓重连
 * - 高频 delta 事件帧级批处理：同一帧内的多条 delta 合并后一次性进 store，
 *   把全局状态更新频率从「每秒几十上百次」压到渲染帧级别，避免手机端主线程被长任务占满
 */

export type AgentReconnectStatus = 'retrying' | 'stop_pending' | 'observer' | 'changed'

// The store survives panel unmounts. Clear it even if the account changes on
// another route and React batches a sign-out and a sign-in in one render.
useShellStore.subscribe((current, prior) => {
  if (prior.sessionUser && prior.sessionUser.id !== current.sessionUser?.id) {
    clearConnectionObservations()
    clearAgentAccountState()
  }
})

function isTerminalEvent(event: AgentStreamEvent): boolean {
  return (
    event.type === 'run.finished' ||
    event.type === 'run.paused' ||
    (event.type === 'error' && !event.recoverable)
  )
}

// A restored suffix has already happened. Keep its messages and side effects,
// but only events after this boundary may start new presentation queues.
function settleHistory(runId: string, through: number) {
  const state = useAgentStore.getState()
  if (state.runId !== runId || !isRunActive(state.phase)) return
  useAgentStore.setState({
    motionAfterSeq: Math.max(through, state.lastSeq, state.motionAfterSeq ?? 0),
    liveToolCallIds: new Set<string>(), liveToolReceiptIds: new Set<string>(),
    textRevealTargets: {},
  })
}

function openStream(url: string, announce: (message: AgentStreamMessage) => void): { close(): void } {
  if (typeof Worker !== 'function') return openAgentEventSource(url, announce)

  let worker: Worker
  try {
    worker = new Worker(new URL('./agent-stream.worker.ts', import.meta.url), { type: 'module' })
  } catch {
    return openAgentEventSource(url, announce)
  }

  let fallback: ReturnType<typeof openAgentEventSource> | undefined
  let received = false
  let closed = false
  const handleWorkerFailure = () => {
    if (closed || fallback) return
    worker.terminate()
    if (received) announce({ type: 'disconnected' })
    else fallback = openAgentEventSource(url, announce)
  }
  worker.onerror = handleWorkerFailure
  worker.onmessageerror = handleWorkerFailure
  worker.onmessage = ({ data }: MessageEvent<AgentStreamMessage>) => {
    if (closed || fallback) return
    if (data.type === 'unsupported') {
      handleWorkerFailure()
      return
    }
    received = true
    announce(data)
  }
  worker.postMessage(url)
  return {
    close() {
      closed = true
      if (fallback) fallback.close()
      else worker.terminate()
    },
  }
}

export function useAgentStream(
  onEvent?: (event: AgentStreamEvent) => void,
  onActiveConnectionError?: (runId: string) => void,
) {
  const sourceRef = useRef<ReturnType<typeof openStream> | null>(null)
  const retryTimer = useRef<number | null>(null)
  const [reconnectingRunId, setReconnectingRunId] = useState<string | null>(null)
  const [wait, setWait] = useState<Extract<AgentStreamMessage, { type: 'agent_wait' }> | null>(null)
  const [reconnectAttempt, setReconnectAttempt] = useState(0)
  const [reconnectStatus, setReconnectStatus] = useState<AgentReconnectStatus>('retrying')
  const stopControl = useRef<AbortController | null>(null)
  const generation = useRef(0)
  const removeLifecycleListeners = useRef<() => void>()
  const onEventRef = useRef(onEvent)
  onEventRef.current = onEvent
  const onActiveConnectionErrorRef = useRef(onActiveConnectionError)
  onActiveConnectionErrorRef.current = onActiveConnectionError

  // delta 批处理队列：每帧（页面后台时降级 100ms 定时器）冲刷一次
  const pendingRef = useRef<Array<{ event: AgentStreamEvent; onEvent: typeof onEvent }>>([])
  const flushHandleRef = useRef<number | null>(null)
  const flushViaRafRef = useRef(false)

  const deliver = useCallback((event: AgentStreamEvent, onConnectionEvent: typeof onEvent) => {
    const before = useAgentStore.getState()
    if (event.runId !== before.runId || !Number.isSafeInteger(event.seq) || event.seq <= before.lastSeq) return false
    before.applyEvent(event)
    const after = useAgentStore.getState()
    // A rejected store event must not take a second path into chapter/plan state.
    if (after.runId !== event.runId || after.lastSeq !== event.seq) return false
    onConnectionEvent?.(event)
    return true
  }, [])

  const flushPending = useCallback(() => {
    if (flushHandleRef.current !== null) {
      if (flushViaRafRef.current) {
        cancelAnimationFrame(flushHandleRef.current)
      } else {
        window.clearTimeout(flushHandleRef.current)
      }
      flushHandleRef.current = null
    }

    if (pendingRef.current.length === 0) {
      return
    }
    const pending = pendingRef.current
    pendingRef.current = []

    const current = useAgentStore.getState()
    for (const event of mergePendingEvents(pending, current.runId, current.lastSeq)) {
      deliver(event, pending[0].onEvent)
    }
  }, [deliver])

  const scheduleFlush = useCallback(() => {
    if (flushHandleRef.current !== null) {
      return
    }
    if (typeof document !== 'undefined' && document.hidden) {
      flushViaRafRef.current = false
      flushHandleRef.current = window.setTimeout(() => {
        flushHandleRef.current = null
        flushPending()
      }, 100)
    } else {
      flushViaRafRef.current = true
      flushHandleRef.current = requestAnimationFrame(() => {
        flushHandleRef.current = null
        flushPending()
      })
    }
  }, [flushPending])

  const clearRetry = useCallback(() => {
    if (retryTimer.current !== null) window.clearTimeout(retryTimer.current)
    retryTimer.current = null
  }, [])

  const disconnect = useCallback(() => {
    generation.current++
    removeLifecycleListeners.current?.()
    removeLifecycleListeners.current = undefined
    stopControl.current?.abort()
    stopControl.current = null
    // 关连接前先冲刷残留 delta，避免丢尾部文本
    clearRetry()
    flushPending()
    sourceRef.current?.close()
    sourceRef.current = null
    setReconnectingRunId(null)
    setWait(null)
    setReconnectAttempt(0)
    setReconnectStatus('retrying')
  }, [clearRetry, flushPending])

  const connect = useCallback(
    (runId: string, sinceSeq = 0, connectionStopToken?: string, observerIndependent?: true, reattach = false) => {
      disconnect()
      const epoch = generation.current
      const observation = connectionObservation(runId, observerIndependent
        ? { observerIndependent }
        : connectionStopToken ? { token: connectionStopToken, pending: false } : undefined)
      const owner = observation && 'token' in observation ? observation : undefined
      const keepsObserving = observation && 'observerIndependent' in observation
      // Keep the host's original workspace epoch even if React renders a new
      // novel/task callback before this connection's cleanup runs.
      const onConnectionEvent = onEventRef.current
      const onTransportError = onActiveConnectionErrorRef.current
      let retrying = false
      let attempts = 0
      let repairCursor: number | undefined
      const native = isNativeApp()
      let nativeActive = true
      const canConnect = () => !native || (nativeActive && !document.hidden && navigator.onLine !== false)
      let suspended = false
      let stopping = owner?.pending ?? false
      const stopOriginal = async () => {
        if (!owner || epoch !== generation.current || stopControl.current || !canConnect()) return
        const current = useAgentStore.getState()
        if (current.runId !== runId || !isRunActive(current.phase)) {
          if (current.runId === runId) connectionObservation(runId, null)
          disconnect()
          return
        }
        const control = new AbortController()
        stopControl.current = control
        const deadline = window.setTimeout(() => control.abort(), AGENT_RECONNECT_INTERVAL_MS)
        try {
          const result = await stopDisconnectedAgentRun(runId, owner.token, control.signal)
          if (epoch !== generation.current) return
          if (result.status === 'changed') {
            connectionObservation(runId, null)
            setReconnectStatus('changed')
            onTransportError?.(runId)
            return
          }
        } catch { /* A lost response cannot confirm the task stopped. */ }
        finally {
          window.clearTimeout(deadline)
          if (stopControl.current === control) stopControl.current = null
        }
        if (epoch !== generation.current) return
        onTransportError?.(runId)
        if (epoch === generation.current && canConnect()) retryTimer.current = window.setTimeout(() => { retryTimer.current = null; void stopOriginal() }, AGENT_RECONNECT_INTERVAL_MS)
      }
      const exhausted = () => {
        if (!canConnect()) { suspend(); return }
        clearRetry()
        sourceRef.current?.close()
        sourceRef.current = null
        setReconnectingRunId(runId)
        setReconnectAttempt(AGENT_RECONNECT_LIMIT)
        setReconnectStatus(owner ? 'stop_pending' : 'observer')
        if (owner) {
          stopping = true
          connectionObservation(runId, { ...owner, pending: true })
          void stopOriginal()
        }
      }

      const scheduleRetry = () => {
        if (retryTimer.current !== null) return
        retryTimer.current = window.setTimeout(() => {
          retryTimer.current = null
          if (!canConnect()) { suspend(); return }
          const current = useAgentStore.getState()
          if (current.runId !== runId || !isRunActive(current.phase)) {
            disconnect()
            return
          }
          if (!keepsObserving && attempts === AGENT_RECONNECT_LIMIT) { exhausted(); return }
          const firstTimeout = !retrying
          retrying = true
          setReconnectingRunId(runId)
          attempts = Math.min(attempts + 1, AGENT_RECONNECT_LIMIT)
          setReconnectAttempt(attempts)
          sourceRef.current?.close()
          open(Math.max(sinceSeq, current.lastSeq))
          // A stalled handshake may produce neither 'open' nor 'error'.
          scheduleRetry()
          if (firstTimeout) onTransportError?.(runId)
        }, AGENT_RECONNECT_INTERVAL_MS)
      }

      function open(afterSeq: number, sync = true) {
        // Worker batches can contain several deltas before the store flushes.
        // Only the live tail is contiguous. A trusted replay may omit transient
        // preparations or the pause of an already resumed attempt.
        let receivedThrough = Math.max(afterSeq, useAgentStore.getState().lastSeq)
        let checkTail = keepsObserving
        if (sync && useAgentStore.getState().motionAfterSeq !== null) settleHistory(runId, afterSeq)
        const source = openStream(buildAgentStreamUrl(runId, afterSeq, sync), message => {
          if (sourceRef.current !== source) return
          if (message.type === 'connected') {
            connected()
          } else if (message.type === 'chapter.preview') {
            // Presentation only. Never advance lastSeq, touch the message
            // journal, or present preparation as an authorized tool call.
            flushPending()
            const state = useAgentStore.getState()
            if (sourceRef.current === source && message.event.runId === runId && state.runId === runId && isRunActive(state.phase)) {
              onConnectionEvent?.(message.event)
            }
          } else if (message.type === 'agent_wait') {
            if (message.runId !== runId || useAgentStore.getState().runId !== runId) return
            flushPending()
            if (sourceRef.current === source) setWait(message.reason ? message : null)
          } else if (message.type === 'history') {
            if (message.runId !== runId) return
            const state = useAgentStore.getState()
            if (state.runId !== runId) return
            const events = message.events.filter(event => event.runId === runId && Number.isSafeInteger(event.seq) && event.seq > receivedThrough)
              .sort((a, b) => a.seq - b.seq)
            checkTail = true
            settleHistory(runId, events.at(-1)?.seq ?? afterSeq)
            // Keep the final text delta in the same turn as its tools and receipts.
            for (const event of events) handleEvent(event, true)
            flushPending()
          } else if (message.type === 'events') {
            for (const event of message.events) handleEvent(event)
          } else if (message.type === 'stalled') {
            // Refresh the observation only. Silence is not a cancellation
            // request and must not charge the author for another run.
            flushPending()
            const current = useAgentStore.getState()
            if (sourceRef.current !== source || current.runId !== runId || !isRunActive(current.phase)) return
            if (!canConnect()) { suspend(); return }
            source.close()
            open(Math.max(sinceSeq, current.lastSeq))
            scheduleRetry()
          } else if (message.type === 'disconnected') {
            interrupted()
          }
        })
        sourceRef.current = source

        function connected() {
          if (sourceRef.current !== source) return
          retrying = false
          attempts = 0
          clearRetry()
          setReconnectingRunId(null)
          setReconnectAttempt(0)
        }

        function handleEvent(event: AgentStreamEvent, historical = false) {
          if (sourceRef.current !== source || event.runId !== runId || !Number.isSafeInteger(event.seq) || event.seq <= receivedThrough) return
          if (retryTimer.current !== null) connected()
          if (checkTail && !historical && event.seq > receivedThrough + 1) {
            flushPending()
            const current = useAgentStore.getState()
            if (sourceRef.current !== source || current.runId !== runId || !isRunActive(current.phase)) return
            if (!canConnect()) { suspend(); return }
            source.close()
            sourceRef.current = null
            setWait(null)
            const cursor = Math.max(sinceSeq, current.lastSeq)
            // One immediate replay per missing prefix. A repeatedly incomplete
            // transport uses the existing retry clock instead of spinning.
            if (repairCursor !== cursor) {
              repairCursor = cursor
              open(cursor)
            }
            scheduleRetry()
            return
          }
          receivedThrough = event.seq

          if (isDeltaEvent(event)) {
            pendingRef.current.push({ event, onEvent: onConnectionEvent })
            if (!historical) scheduleFlush()
            return
          }

          // Deliver accepted deltas before any following lifecycle or receipt event.
          flushPending()
          if (sourceRef.current !== source) return
          const accepted = deliver(event, onConnectionEvent)
          if (accepted && sourceRef.current === source && isTerminalEvent(event)) {
            connectionObservation(runId, null)
            disconnect()
          }
        }

        function interrupted() {
          if (sourceRef.current !== source) return
          setWait(null)
          const { phase, runId: currentRunId } = useAgentStore.getState()
          if (!isRunActive(phase) || currentRunId !== runId) {
            disconnect()
            return
          }
          flushPending()
          if (sourceRef.current !== source) return
          source.close()
          sourceRef.current = null
          if (!canConnect()) { suspend(); return }
          if (!keepsObserving && attempts === AGENT_RECONNECT_LIMIT) { exhausted(); return }
          if (!retrying) clearRetry()
          retrying = true
          setReconnectingRunId(runId)
          setReconnectAttempt(Math.min(attempts + 1, AGENT_RECONNECT_LIMIT))
          scheduleRetry()
          onTransportError?.(runId)
        }
      }
      function suspend() {
        suspended = true
        clearRetry()
        flushPending()
        sourceRef.current?.close()
        sourceRef.current = null
        setReconnectingRunId(null)
        setReconnectAttempt(0)
      }

      function resumeObservation() {
        if (epoch !== generation.current) return
        if (!canConnect()) { suspend(); return }
        if (!suspended) return
        suspended = false
        const current = useAgentStore.getState()
        if (current.runId !== runId || !isRunActive(current.phase)) { disconnect(); return }
        onTransportError?.(runId)
        if (epoch !== generation.current) return
        // Keep reconciling a stop already submitted before the app went away.
        if (stopping) { exhausted(); return }
        attempts = 0
        retrying = false
        setReconnectStatus('retrying')
        open(Math.max(sinceSeq, current.lastSeq))
        scheduleRetry()
      }

      if (native) {
        const unsubscribeNative = subscribeNativeAppActivity(active => {
          nativeActive = active
          resumeObservation()
        })
        document.addEventListener('visibilitychange', resumeObservation)
        window.addEventListener('pagehide', suspend)
        window.addEventListener('pageshow', resumeObservation)
        window.addEventListener('offline', resumeObservation)
        window.addEventListener('online', resumeObservation)
        removeLifecycleListeners.current = () => {
          unsubscribeNative()
          document.removeEventListener('visibilitychange', resumeObservation)
          window.removeEventListener('pagehide', suspend)
          window.removeEventListener('pageshow', resumeObservation)
          window.removeEventListener('offline', resumeObservation)
          window.removeEventListener('online', resumeObservation)
        }
      } else {
        // Web connections stay open while hidden. On return, replace the
        // potentially frozen transport from the last fully applied event.
        let hidden = document.hidden
        const wake = (event: Event) => {
          if (document.hidden) { hidden = true; return }
          if (!hidden && !(event.type === 'pageshow' && (event as PageTransitionEvent).persisted) && !(event.type === 'online' && retrying)) return
          hidden = false
          if (epoch !== generation.current || stopping || navigator.onLine === false) return
          flushPending()
          const state = useAgentStore.getState()
          if (epoch !== generation.current || state.runId !== runId || !isRunActive(state.phase)) return
          clearRetry()
          sourceRef.current?.close()
          open(Math.max(sinceSeq, state.lastSeq))
          scheduleRetry()
        }
        document.addEventListener('visibilitychange', wake)
        window.addEventListener('pageshow', wake)
        window.addEventListener('online', wake)
        removeLifecycleListeners.current = () => {
          document.removeEventListener('visibilitychange', wake)
          window.removeEventListener('pageshow', wake)
          window.removeEventListener('online', wake)
        }
      }
      if (!canConnect()) { suspend(); return }
      if (stopping) { exhausted(); return }
      const initial = useAgentStore.getState()
      open(sinceSeq, reattach || !initial.trackLocalRequestTiming || sinceSeq > 0 && !initial.resumeAwaitingOutput)
      scheduleRetry()
    },
    [clearRetry, disconnect, flushPending, scheduleFlush, deliver],
  )

  useEffect(() => disconnect, [disconnect])

  useEffect(() => useShellStore.subscribe((current, prior) => {
    if (current.sessionUser?.id === prior.sessionUser?.id) return
    pendingRef.current = []
    disconnect()
  }), [disconnect])

  useEffect(() => {
    // A frame scheduled in the foreground can be suspended when the window is
    // hidden. Release that batch at the transition so later background deltas
    // can use the timer path, and flush a throttled timer immediately on return.
    document.addEventListener('visibilitychange', flushPending)
    return () => document.removeEventListener('visibilitychange', flushPending)
  }, [flushPending])

  return { connect, disconnect, reconnectingRunId, reconnectAttempt, reconnectStatus, wait }
}
