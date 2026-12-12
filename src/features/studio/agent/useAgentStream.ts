import { useCallback, useEffect, useRef, useState } from 'react'

import { isNativeApp } from '@/lib/native-app'
import { subscribeNativeAppActivity } from '../platform-capabilities'
import type { AgentStreamEvent } from '../../../../shared/contracts/index.js'
import { buildAgentStreamUrl, stopDisconnectedAgentRun } from './agentApi'
import { AGENT_RECONNECT_INTERVAL_MS, AGENT_RECONNECT_LIMIT } from '../../../../shared/agent-reconnect.js'
import { isRunActive, useAgentStore } from './agentStore'
import { connectionObservation } from './connection-owner'
import { isDeltaEvent, openAgentEventSource, type AgentStreamMessage } from './agent-stream-event-source'

/**
 * SSE 客户端（plan/13 §5.4 + plan/20 §3.1）：
 * - 断线后每 10 秒用同一 run 和已接收的 seq 重新订阅
 * - 终态事件（run.finished / run.paused / 不可恢复 error）后手动关闭，避免无谓重连
 * - 高频 delta 事件帧级批处理：同一帧内的多条 delta 合并后一次性进 store，
 *   把全局状态更新频率从「每秒几十上百次」压到渲染帧级别，避免手机端主线程被长任务占满
 */

export type AgentReconnectStatus = 'retrying' | 'stop_pending' | 'observer' | 'changed'


function isTerminalEvent(event: AgentStreamEvent): boolean {
  return (
    event.type === 'run.finished' ||
    event.type === 'run.paused' ||
    (event.type === 'error' && !event.recoverable)
  )
}

/** 合并同一帧内相邻的同源 delta：text/reasoning 拼接文本，tool.delta 取最新进度；跨源保持原顺序 */
function mergePendingEvents(pending: Array<{ event: AgentStreamEvent }>, runId: string | null, sequence: number): AgentStreamEvent[] {
  const merged: AgentStreamEvent[] = []
  for (const { event } of pending) {
    // A stale delta must not hitchhike on a newer cumulative update.
    if (event.runId !== runId || !Number.isSafeInteger(event.seq) || event.seq <= sequence) continue
    sequence = event.seq
    const last = merged[merged.length - 1]
    if (event.durableTiming !== undefined || last?.durableTiming !== undefined) {
      merged.push(event)
      continue
    }

    if (
      last &&
      (event.type === 'text.delta' || event.type === 'reasoning.delta') &&
      last.type === event.type &&
      last.messageId === event.messageId
    ) {
      // 用后一条的 seq/ts，保证 store 的 lastSeq 正确推进
      merged[merged.length - 1] = { ...event, delta: last.delta + event.delta,
        ...(event.type === 'reasoning.delta' && last.type === 'reasoning.delta' && (event.activity || last.activity) ? { activity: true as const } : {}) }
      continue
    }

    if (
      last &&
      event.type === 'tool.delta' &&
      last.type === 'tool.delta' &&
      last.messageId === event.messageId &&
      last.callId === event.callId &&
      (!last.draft || event.draft) &&
      (!last.toolName || event.toolName === last.toolName)
    ) {
      // argsChars 是累计值，只保留最新一条
      merged[merged.length - 1] = event
      continue
    }

    merged.push(event)
  }

  return merged
}

function openStream(url: string, announce: (message: AgentStreamMessage) => void): { close(): void } {
  if (typeof Worker !== 'function') return openAgentEventSource(url, announce)

  let worker: Worker
  try {
    worker = new Worker(new URL('./agent-stream.worker.ts', import.meta.url), { type: 'module' })
  } catch {
    return openAgentEventSource(url, announce)
  }

  let fallback: EventSource | undefined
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
    setReconnectAttempt(0)
    setReconnectStatus('retrying')
  }, [clearRetry, flushPending])

  const connect = useCallback(
    (runId: string, sinceSeq = 0, connectionStopToken?: string, observerIndependent?: true) => {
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

      function open(afterSeq: number) {
        const source = openStream(buildAgentStreamUrl(runId, afterSeq), message => {
          if (sourceRef.current !== source) return
          if (message.type === 'connected') {
            connected()
          } else if (message.type === 'events') {
            for (const event of message.events) handleEvent(event)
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

        function handleEvent(event: AgentStreamEvent) {
          if (sourceRef.current !== source || event.runId !== runId) return
          if (retryTimer.current !== null) connected()

          if (isDeltaEvent(event)) {
            pendingRef.current.push({ event, onEvent: onConnectionEvent })
            scheduleFlush()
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
      }
      if (!canConnect()) { suspend(); return }
      if (stopping) { exhausted(); return }
      open(sinceSeq)
      scheduleRetry()
    },
    [clearRetry, disconnect, flushPending, scheduleFlush, deliver],
  )

  useEffect(() => disconnect, [disconnect])

  useEffect(() => {
    // A frame scheduled in the foreground can be suspended when the window is
    // hidden. Release that batch at the transition so later background deltas
    // can use the timer path, and flush a throttled timer immediately on return.
    document.addEventListener('visibilitychange', flushPending)
    return () => document.removeEventListener('visibilitychange', flushPending)
  }, [flushPending])

  return { connect, disconnect, reconnectingRunId, reconnectAttempt, reconnectStatus }
}
