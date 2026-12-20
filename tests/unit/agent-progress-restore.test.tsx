// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { AgentStreamEvent } from '../../shared/contracts/index.js'
import { planOrder } from '../../shared/membership.js'
import { chooseNewExecutionPlacement, hasIndependentObservation } from '../../api/lib/agent/execution-placement'
import { historyFrame } from '../../api/lib/agent/stream-sync'
import { useAgentStore, restoreActiveRunHistory } from '../../src/features/studio/agent/agentStore'
import { useAgentStream } from '../../src/features/studio/agent/useAgentStream'
import { connectionObservation } from '../../src/features/studio/agent/connection-owner'

vi.mock('../../api/lib/app-releases.js', () => ({
  hasAgentCloudObserverLifetimeCapability: async () => true,
  hasAgentDeviceRuntimeCapability: async () => true,
}))
vi.mock('../../api/lib/model-plan.js', () => ({
  readCurrentPlan: async (_id: string, _at: Date, tx: { plan: string }) => tx.plan,
}))
vi.mock('../../api/lib/prisma.js', () => ({ prisma: {} }))

class LocalSource extends EventTarget {
  static latest: LocalSource
  constructor(readonly url: string) {
    super()
    LocalSource.latest = this
  }
  close = vi.fn()
  history(events: AgentStreamEvent[], done = true) {
    const data = historyFrame('r', events, done).split('data: ')[1]
    this.dispatchEvent(new MessageEvent('stream.sync', { data }))
  }
  live(event: AgentStreamEvent) {
    this.dispatchEvent(new MessageEvent(event.type, { data: JSON.stringify(event) }))
  }
}
afterEach(() => {
  cleanup()
  useAgentStore.getState().resetRun()
  connectionObservation('r', null)
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})
const base = { runId: 'r', messageId: 'reply', ts: '2026-11-04T00:00:00.000Z' }
const start: AgentStreamEvent = { ...base, type: 'message.start', seq: 1 }
const saved: AgentStreamEvent = { ...base, type: 'text.final', text: '离开前的进度。', seq: 2 }
const current: AgentStreamEvent = { ...base, type: 'text.final', text: '已经校对完全部章节。', seq: 4 }
const tool: AgentStreamEvent = {
  ...base,
  type: 'tool.delta',
  seq: 5,
  callId: 'save',
  toolName: 'plan_save',
  argsChars: 567,
}

for (const plan of planOrder) {
  const cloud = plan !== 'free' && plan !== 'plus'
  const actions = cloud
    ? ['route', 'foreground', 'reload', 'new device', 'cold restart']
    : ['route', 'foreground', 'reload']
  it.each(actions)(plan + ' shows current progress after %s without an old animation', async (action) => {
    const placement = await chooseNewExecutionPlacement(
      { plan } as unknown as Parameters<typeof chooseNewExecutionPlacement>[0],
      'user',
    )
    expect(placement?.executionLocation).toBe(cloud ? 'cloud' : 'device')
    expect(hasIndependentObservation(placement)).toBe(true)
    vi.stubGlobal('EventSource', LocalSource)
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
    const store = useAgentStore.getState()
    store.beginRun('r', '校对章节', 's')
    store.applyEvent(start)
    store.applyEvent(saved)
    const first = renderHook(() => useAgentStream())
    act(() => first.result.current.connect('r', 0, undefined, true))
    const warm = action === 'route' || action === 'foreground'
    if (action === 'foreground') {
      act(() => {
        hidden.mockReturnValue(true)
        document.dispatchEvent(new Event('visibilitychange'))
      })
      act(() => {
        hidden.mockReturnValue(false)
        document.dispatchEvent(new Event('visibilitychange'))
      })
    } else {
      first.unmount()
      if (!warm) {
        const journal = useAgentStore.getState().messages
        store.resetRun()
        if (action !== 'reload') connectionObservation('r', null)
        restoreActiveRunHistory(journal, 'r', 's', undefined, null, 5, 2)
      }
      const second = renderHook(() => useAgentStream())
      act(() => second.result.current.connect('r', warm ? 2 : 0, undefined, true))
    }
    const source = LocalSource.latest
    const params = new URL(source.url, 'http://localhost').searchParams
    expect(Number(params.get('since'))).toBe(warm ? 2 : 0)
    expect(params.get('sync')).toBe('1')
    act(() => source.history(warm ? [] : [start, saved], false))
    act(() => source.history([current, tool]))
    const now = useAgentStore.getState()
    expect(now.lastSeq).toBe(5)
    expect(now.messages.find((m) => m.id === 'reply')?.parts).toMatchObject([
      { text: '已经校对完全部章节。' },
      { progressChars: 567 },
    ])
    expect(now.textRevealTargets).toEqual({})
    expect(now.liveToolCallIds.size).toBe(0)
    act(() => source.live({ ...base, type: 'text.final', seq: 6, text: '新的报告。' }))
    expect(useAgentStore.getState().textRevealTargets.reply).toContain('新的报告。')
  })
}
