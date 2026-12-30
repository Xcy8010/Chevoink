// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAgentStore } from '@/features/studio/agent/agentStore'
import { reconcileTaskNotifications, taskNotices } from '@/features/studio/agent/task-notifications'
import { newInkNotice } from '@/features/ink-assistant/use-ink-notifications'
import type { InkIdentity } from '@/features/ink-assistant/ink-client'
import { audible, defaults, kinds, parseSettings, readSettings, saveSettings, toneIds } from '@/features/notifications/preferences'
import { notify, watching } from '@/features/notifications/delivery'

vi.mock('@/features/notifications/delivery', async importOriginal => ({
  ...await importOriginal<typeof import('@/features/notifications/delivery')>(), notify: vi.fn(),
}))

describe('studio sound choices', () => {
  it('retains the approved default pairs and ignores invalid or obsolete values', () => {
    const settings = defaults()
    expect(kinds.map(k => settings.sounds[k])).toEqual(['kouzhu', 'modi', 'modi', 'chenyan', 'kouzhu'])
    expect(toneIds).toHaveLength(9)
    expect(parseSettings('{')).toEqual(settings)
    expect(parseSettings('{"sounds":{"done":"modi"},"volume":null}')).toEqual(settings)
    expect(parseSettings('{"mode":"自定义","sounds":{"ink":"invalid","done":"mute"},"volume":170}'))
      .toMatchObject({ sounds: { ink: 'kouzhu', done: 'mute' }, volume: 100 })
  })
  it('separates accounts and suppresses master, event, tone, and zero-volume mutes', () => {
    const settings = defaults()
    settings.mode = '自定义'
    settings.alerts.question = false
    settings.sounds.ink = 'mute'
    saveSettings('a', settings)
    expect(readSettings('a')).toEqual(settings)
    expect(readSettings('b')).toEqual(defaults())
    expect(kinds.filter(k => audible(settings, k))).toEqual(['done', 'approval', 'failed'])
    expect(audible({ ...settings, mode: '静音' }, 'failed')).toBe(false)
    expect(audible({ ...settings, volume: 0 }, 'done')).toBe(false)
  })
  it('keeps inbox and currently selected task independent', () => {
    const view = { session: 'a', ink: false, settings: false }
    const event = { kind: 'done' as const, id: 'r', session: 'a' }
    expect(watching(view, event)).toBe(true)
    expect(watching({ ...view, settings: true }, event)).toBe(false)
    expect(watching(view, { ...event, session: 'b' })).toBe(false)
    expect(watching(view, { kind: 'ink', id: 'i' })).toBe(false)
    expect(watching({ ...view, ink: true }, { kind: 'ink', id: 'i' })).toBe(true)
  })
})

describe('notification edges from the actual task store', () => {
  const state = useAgentStore.getState
  const initial = state()
  beforeEach(() => {
    vi.mocked(notify).mockClear()
    useAgentStore.setState({ ...initial, activeSessionId: 's', viewedSessionId: 's', runId: 'r', phase: 'running',
      runningSessionIds: new Set(['s']), sessionSignals: {}, sessionTerminals: {}, lastSeq: 0 })
  })
  afterEach(() => useAgentStore.setState(initial, true))
  it.each([['succeeded', 'done'], ['failed', 'failed'], ['cancelled', 'failed']] as const)('observes %s once across stream and poll', (status, kind) => {
    const before = state()
    const ts = new Date().toISOString()
    before.applyEvent({ type: 'run.finished', runId: 'r', seq: 1, status, ts,
      usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 }, artifacts: [], outputSummary: '' })
    const next = state()
    expect(taskNotices(next, before).results).toEqual([{ id: kind + ':r', kind, session: 's' }])
    reconcileTaskNotifications('owner', { s: { runId: 'r', runGoalId: null, status: status === 'succeeded' ? 'completed' : status, finishedAt: ts } })
    expect(taskNotices(state(), next).results).toEqual([])
    expect(notify).not.toHaveBeenCalled()
  })
  it('does not announce intentional stops or old history', () => {
    const before = state()
    expect(taskNotices({ ...before, phase: 'paused' }, before).results).toEqual([])
    expect(taskNotices({ ...before, phase: 'cancelled', authorEnded: { fulfilled: false } }, before).results).toEqual([])
    expect(taskNotices({ ...before, phase: 'succeeded', runId: 'prior' }, before).results).toEqual([])
    expect(taskNotices({ ...before, sessionSignals: { old: { runId: 'prior', kind: 'failed', at: 0 } } }, before).results).toEqual([])
  })
  it('distinguishes repeated questions in one run from authorization and replay', () => {
    const before = state()
    const waiting = { ...before, phase: 'awaiting_input' as const, pendingQuestion: { callId: 'q', question: '选择', options: [] } }
    expect(taskNotices(waiting, before).results[0].kind).toBe('question')
    expect(taskNotices(waiting, waiting).results).toEqual([])
    expect(taskNotices({ ...waiting, pendingQuestion: { ...waiting.pendingQuestion, callId: 'q2' } }, waiting).results[0].id).toBe('ask:r:q2')
    expect(taskNotices({ ...before, phase: 'awaiting_approval' }, before).results[0].kind).toBe('approval')
    expect(taskNotices({ ...before, sessionSignals: { s: { runId: 'r', kind: 'attention', at: 5 } } }, before).attention)
      .toEqual([{ runId: 'r', session: 's' }])
  })
  it('reports completion even when the selected remote run has no green dot', () => {
    useAgentStore.setState({ activeSessionId: null, runId: null, phase: 'idle' })
    const result = { runId: 'other', runGoalId: null, status: 'completed' as const, finishedAt: new Date().toISOString() }
    reconcileTaskNotifications('owner', { s: result })
    reconcileTaskNotifications('owner', { s: result })
    expect(notify).not.toHaveBeenCalled() // Only the authenticated journal may deliver a notice.
    expect(state().sessionSignals.s).toBeUndefined()
  })
})

it('only sounds on newly received unread ink replies outside quiet periods', () => {
  const now = Date.parse('2026-12-28T23:00:00Z')
  const old: InkIdentity = { version: 1, epoch: 1, profile: { name: '小墨', look: 'ink' }, inbox: { epoch: 1, received: 5, seen: 4 } }
  const next = { ...old, inbox: { ...old.inbox, received: 6 }, lastDelivery: { sequence: 6, at: new Date(now).toISOString(), kind: 'message' as const } }
  expect(newInkNotice(undefined, next, now)).toBe(false)
  expect(newInkNotice(old, next, now)).toBe(true)
  // The delivery arrived just after a hidden-page poll and before its next
  // 20s check. Device clocks may be either side of the server's time.
  const checked = { ...next, serverNow: new Date(now + 19_000).toISOString() }
  expect(newInkNotice(old, checked, now + 19_000)).toBe(true)
  expect(newInkNotice(old, checked, now - 60_000)).toBe(true)
  expect(newInkNotice(old, checked, now + 60_000)).toBe(true)
  expect(newInkNotice(next, checked, now)).toBe(false)
  const stale = { ...next, serverNow: new Date(now + 60_000).toISOString() }
  expect(newInkNotice(old, stale, now)).toBe(false)
  expect(newInkNotice(old, { ...next, lastDelivery: undefined }, now)).toBe(false)
  expect(newInkNotice(old, { ...next, lastDelivery: { ...next.lastDelivery, at: new Date(now - 60_000).toISOString() } }, now)).toBe(false)
  expect(newInkNotice(next, next, now)).toBe(false)
  expect(newInkNotice(old, { ...next, epoch: 2 }, now)).toBe(false)
  expect(newInkNotice(old, { ...next, inbox: { ...next.inbox, seen: 6 } }, now)).toBe(false)
  expect(newInkNotice(old, { ...next, quietOnce: { start: now - 1, end: now + 1 } }, now)).toBe(false)
  expect(newInkNotice(old, { ...next, silence: { start: 1320, end: 480, zone: 'UTC' } }, now)).toBe(false)
})
