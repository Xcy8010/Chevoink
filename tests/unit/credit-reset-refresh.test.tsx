// @vitest-environment jsdom
import { QueryClient, QueryObserver } from '@tanstack/react-query'
import { act, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { BILLING_CHANGE_STORAGE_KEY, useCreditResetRefresh, useLiveConfiguration } from '../../src/app/live-configuration'

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('refreshes enrolled credit views at the server reset boundary and on a committed reset event', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-12-03T07:00:00Z'))
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const visible = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
  const source = new EventTarget()
  vi.stubGlobal('EventSource', vi.fn(function () { return Object.assign(source, { close: vi.fn() }) }))
  const server = Date.parse('2026-12-03T06:59:00Z')
  const before = { publicBetaEnabled: true, dailyRemaining: 35, resetsAt: new Date(server + 1000).toISOString(), modelPricesAsOf: new Date(server).toISOString() }
  const renewed = { ...before, dailyRemaining: 450, resetsAt: new Date(server + 86_401_000).toISOString(), modelPricesAsOf: before.resetsAt }
  const summary = vi.fn(async () => renewed)
  const usage = vi.fn(async () => ({ account: renewed }))
  const summaryKey = ['credits', 'summary']
  const usageKey = ['credits', 'usage']
  client.setQueryData(summaryKey, before)
  client.setQueryData(usageKey, { account: before })
  const observers = [new QueryObserver(client, { queryKey: summaryKey, queryFn: summary, staleTime: 20_000 }),
    new QueryObserver(client, { queryKey: usageKey, queryFn: usage, staleTime: 20_000 })]
  const dispose = observers.map(observer => observer.subscribe(() => {}))
  const { unmount } = renderHook(() => {
    useCreditResetRefresh(client, 'author')
    useLiveConfiguration(client, 'authenticated', 'author')
  })
  try {
    await act(async () => { await vi.advanceTimersByTimeAsync(900) })
    expect(summary).not.toHaveBeenCalled()
    await act(async () => { await vi.advanceTimersByTimeAsync(250) })
    expect(summary).toHaveBeenCalledTimes(1)
    expect(usage).toHaveBeenCalledTimes(1)
    expect(client.getQueryData(summaryKey)).toMatchObject({ dailyRemaining: 450 })

    summary.mockResolvedValueOnce({ ...renewed, dailyRemaining: 360 })
    await act(async () => {
      source.dispatchEvent(new Event('credit-reset'))
      source.dispatchEvent(new Event('credit-reset'))
      await vi.advanceTimersByTimeAsync(100)
    })
    expect(summary).toHaveBeenCalledTimes(2)
    expect(usage).toHaveBeenCalledTimes(2)
    expect(client.getQueryData(summaryKey)).toMatchObject({ dailyRemaining: 360 })
  } finally {
    unmount()
    dispose.forEach(stop => stop())
    client.clear()
    visible.mockRestore()
  }
})

it('refreshes a range-specific activity query at the formal boundary without using a legacy daily window', async () => {
  vi.useFakeTimers()
  const start = Date.parse('2026-12-03T07:00:00Z')
  vi.setSystemTime(start)
  const client = new QueryClient()
  const visible = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
  const activityKey = ['credits', 'activity', 30]
  const before = { account: { publicBetaEnabled: false, modelPricesAsOf: new Date(start).toISOString(),
    formalMembership: { resetsAt: new Date(start + 1_000).toISOString() } } }
  const after = { account: { ...before.account, formalMembership: { resetsAt: null } } }
  const activity = vi.fn(async () => after)
  client.setQueryData(activityKey, before)
  const observer = new QueryObserver(client, { queryKey: activityKey, queryFn: activity, staleTime: 20_000 })
  const dispose = observer.subscribe(() => {})
  const { unmount } = renderHook(() => useCreditResetRefresh(client, 'author'))
  try {
    await act(async () => { await vi.advanceTimersByTimeAsync(900) })
    expect(activity).not.toHaveBeenCalled()
    await act(async () => { await vi.advanceTimersByTimeAsync(250) })
    expect(activity).toHaveBeenCalledTimes(1)
    expect(client.getQueryData(activityKey)).toEqual(after)
  } finally {
    unmount()
    dispose()
    client.clear()
    visible.mockRestore()
  }
})

it.each(['confirmed server event', 'purchase in another tab'])('refreshes members’ model access and prices after a %s', async via => {
  vi.useFakeTimers()
  const visible = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
  const source = Object.assign(new EventTarget(), { close: vi.fn() })
  vi.stubGlobal('EventSource', vi.fn(function () { return source }))
  const client = new QueryClient()
  const summaryKey = ['credits', 'summary']
  const imageKey = ['ai', 'public-config']
  const before = { plan: 'plus', models: [{ planRestricted: true, multiplier: 2 }] }
  const after = { plan: 'pro69', models: [{ planRestricted: false, multiplier: 1 }] }
  const cover = { imageModel: { planRestricted: false, multiplier: 0.75 } }
  client.setQueryData(summaryKey, before)
  client.setQueryData(imageKey, { imageModel: { planRestricted: true, multiplier: 1 } })
  const observers = [new QueryObserver(client, { queryKey: summaryKey, queryFn: async () => after, staleTime: 60_000 }),
    new QueryObserver(client, { queryKey: imageKey, queryFn: async () => cover, staleTime: 60_000 })]
  const dispose = observers.map(observer => observer.subscribe(() => {}))
  const { unmount } = renderHook(() => useLiveConfiguration(client, 'authenticated', 'author'))
  try {
    await act(async () => {
      if (via === 'confirmed server event') source.dispatchEvent(new Event('membership'))
      else window.dispatchEvent(new StorageEvent('storage', { key: BILLING_CHANGE_STORAGE_KEY, newValue: 'changed' }))
      await vi.advanceTimersByTimeAsync(100)
    })
    expect(client.getQueryData(summaryKey)).toEqual(after)
    expect(client.getQueryData(imageKey)).toEqual(cover)
  } finally {
    unmount()
    dispose.forEach(stop => stop())
    client.clear()
    visible.mockRestore()
  }
})
