import { useCallback, useEffect, useRef, useState } from 'react'

import type { AgentStreamEvent } from '../../../../shared/contracts/index.js'
import { buildAgentStreamUrl, stopDisconnectedAgentRun } from './agentApi'
import { AGENT_RECONNECT_INTERVAL_MS, AGENT_RECONNECT_LIMIT } from '../../../../shared/agent-reconnect.js'
import { isRunActive, useAgentStore } from './agentStore'
import { connectionOwner } from './connection-owner'

/**
 * SSE 客户端（plan/13 §5.4 + plan/20 §3.1）：
 * - 断线后每 10 秒用同一 run 和已接收的 seq 重新订阅
 * - 终态事件（run.finished / run.paused / 不可恢复 error）后手动关闭，避免无谓重连
 * - 高频 delta 事件帧级批处理：同一帧内的多条 delta 合并后一次性进 store，
 *   把全局状态更新频率从「每秒几十上百次」压到渲染帧级别，避免手机端主线程被长任务占满
 */

const EVENT_TYPES = [
  'goal.snapshot',
  'run.started',
  'run.configuration',
  'message.start',
  'execution.progress',
  'activity.title',
  'context.compaction',
  'context.usage',
  'text.delta',
  'text.final',
  'reasoning.delta',
  'tool.call',
  'tool.delta',
  'tool.preparation.end',
  'tool.result',
  'permission.ask',
  'permission.resolved',
  'step.finish',
  'run.paused',
  'run.question_wait',
  'run.finished',
  // 跨任务编排新增窗口：侧栏据此当帧登记任务窗并点亮运行中标记，漏订会导致派生窗口刷新后才可见
  'task.spawned',
  'error',
] as const

export type AgentReconnectStatus = 'retrying' | 'stop_pending' | 'observer' | 'changed'


function isTerminalEvent(event: AgentStreamEvent): boolean {
  return (
    event.type === 'run.finished' ||
    event.type === 'run.paused' ||
    (event.type === 'error' && !event.recoverable)
  )
}

/** 高频流式事件：先进队列，按渲染帧合并后再进 store */
function isDeltaEvent(event: AgentStreamEvent): boolean {
  return event.type === 'text.delta' || event.type === 'reasoning.delta' || event.type === 'tool.delta'
}

/** 合并同一帧内相邻的同源 delta：text/reasoning 拼接文本，tool.delta 取最新进度；跨源保持原顺序 */
function mergePendingEvents(pending: AgentStreamEvent[]): AgentStreamEvent[] {
  const merged: AgentStreamEvent[] = []

  for (const event of pending) {
    const last = merged[merged.length - 1]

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
      last.callId === event.callId
    ) {
      // argsChars 是累计值，只保留最新一条
      merged[merged.length - 1] = event
      continue
    }

    merged.push(event)
  }

  return merged
}

export function useAgentStream(
  onEvent?: (event: AgentStreamEvent) => void,
  onActiveConnectionError?: (runId: string) => void,
) {
  const sourceRef = useRef<EventSource | null>(null)
  const retryTimer = useRef<number | null>(null)
  const [reconnectingRunId, setReconnectingRunId] = useState<string | null>(null)
  const [reconnectAttempt, setReconnectAttempt] = useState(0)
  const [reconnectStatus, setReconnectStatus] = useState<AgentReconnectStatus>('retrying')
  const stopControl = useRef<AbortController | null>(null)
  const generation = useRef(0)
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

    // Filter before concatenation: an old/duplicate delta must not hitchhike
    // inside the text of a newer merged event.
    const current = useAgentStore.getState()
    let sequence = current.lastSeq
    const accepted = pending.filter(({ event }) => {
      if (event.runId !== current.runId || !Number.isSafeInteger(event.seq) || event.seq <= sequence) return false
      sequence = event.seq
      return true
    })
    for (const event of mergePendingEvents(accepted.map(item => item.event))) {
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
    (runId: string, sinceSeq = 0, connectionStopToken?: string) => {
      disconnect()
      const epoch = generation.current
      const owner = connectionStopToken ? connectionOwner(runId, { token: connectionStopToken, pending: false }) : connectionOwner(runId)
      // Keep the host's original workspace epoch even if React renders a new
      // novel/task callback before this connection's cleanup runs.
      const onConnectionEvent = onEventRef.current
      const onTransportError = onActiveConnectionErrorRef.current
      let retrying = false
      let attempts = 0
      const stopOriginal = async () => {
        if (!owner || epoch !== generation.current || stopControl.current) return
        const current = useAgentStore.getState()
        if (current.runId !== runId || !isRunActive(current.phase)) {
          if (current.runId === runId) connectionOwner(runId, null)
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
            connectionOwner(runId, null)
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
        if (epoch === generation.current) retryTimer.current = window.setTimeout(() => { retryTimer.current = null; void stopOriginal() }, AGENT_RECONNECT_INTERVAL_MS)
      }
      const exhausted = () => {
        clearRetry()
        sourceRef.current?.close()
        sourceRef.current = null
        setReconnectingRunId(runId)
        setReconnectAttempt(AGENT_RECONNECT_LIMIT)
        setReconnectStatus(owner ? 'stop_pending' : 'observer')
        if (owner) {
          connectionOwner(runId, { ...owner, pending: true })
          void stopOriginal()
        }
      }

      const scheduleRetry = () => {
        if (retryTimer.current !== null) return
        retryTimer.current = window.setTimeout(() => {
          retryTimer.current = null
          const current = useAgentStore.getState()
          if (current.runId !== runId || !isRunActive(current.phase)) {
            disconnect()
            return
          }
          if (attempts === AGENT_RECONNECT_LIMIT) { exhausted(); return }
          const firstTimeout = !retrying
          retrying = true
          setReconnectingRunId(runId)
          setReconnectAttempt(++attempts)
          sourceRef.current?.close()
          open(Math.max(sinceSeq, current.lastSeq))
          // A stalled handshake may produce neither 'open' nor 'error'.
          scheduleRetry()
          if (firstTimeout) onTransportError?.(runId)
        }, AGENT_RECONNECT_INTERVAL_MS)
      }

      function open(afterSeq: number) {
        const source = new EventSource(buildAgentStreamUrl(runId, afterSeq), { withCredentials: true })
        sourceRef.current = source
        const connected = () => {
          if (sourceRef.current !== source) return
          retrying = false
          attempts = 0
          clearRetry()
          setReconnectingRunId(null)
          setReconnectAttempt(0)
        }
        source.onopen = connected

        const handleEvent = (raw: MessageEvent) => {
          if (sourceRef.current !== source || !raw.data) {
            return
          }

          let event: AgentStreamEvent
          try {
            event = JSON.parse(raw.data) as AgentStreamEvent
          } catch {
            return
          }
          if (event.runId !== runId) return
          if (retryTimer.current !== null) connected()

          // 高频 delta：只入队 + 预约下一帧冲刷，不直接触发全局状态更新
          if (isDeltaEvent(event)) {
            pendingRef.current.push({ event, onEvent: onConnectionEvent })
            scheduleFlush()
            return
          }

          // 低频事件：先冲刷队列再同步应用，保证事件顺序语义不变
          flushPending()
          if (sourceRef.current !== source) return
          const accepted = deliver(event, onConnectionEvent)

          if (accepted && sourceRef.current === source && isTerminalEvent(event)) {
            connectionOwner(runId, null)
            disconnect()
          }
        }

        for (const type of EVENT_TYPES) {
          source.addEventListener(type, handleEvent)
        }

        source.onerror = (error) => {
          // SSE also has a named business 'error' event, handled above.
          if (sourceRef.current !== source || (error && 'data' in error)) return
          const { phase, runId: currentRunId } = useAgentStore.getState()
          if (!isRunActive(phase) || currentRunId !== runId) {
            disconnect()
            return
          }
          flushPending()
          if (sourceRef.current !== source) return
          source.close()
          sourceRef.current = null
          if (attempts === AGENT_RECONNECT_LIMIT) { exhausted(); return }
          if (!retrying) clearRetry()
          retrying = true
          setReconnectingRunId(runId)
          setReconnectAttempt(attempts + 1)
          scheduleRetry()
          onTransportError?.(runId)
        }
      }
      if (owner?.pending) { exhausted(); return }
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
