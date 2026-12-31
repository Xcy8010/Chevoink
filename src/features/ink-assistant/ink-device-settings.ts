import { useQueryClient, type QueryClient } from '@tanstack/react-query'
import { useCallback, useLayoutEffect, useRef } from 'react'
import { requestJson } from '@/app/api-client'
import { getSessionQueryScope, meQueryKey } from '@/app/session-query-cache'
import { modelPreferenceKey } from './ink-studio-sync'
import { useUpdateAccountSession } from '@/features/account/use-account-session'
import { useAgentStore } from '@/features/studio/agent/agentStore'
import { personalizationMemoriesQueryKey, personalizationSettingsQueryKey } from '@/features/studio/personalization-api'
import { isWindowsDesktopApp } from '@/lib/desktop-app'
import { isNativeApp } from '@/lib/native-app'
import { useShellStore } from '@/store/useShellStore'
import type { UserMePayload } from '../../../shared/contracts'
import type { InkAction, InkReply } from '../../../shared/contracts/ink-assistant'
import { type InkDeviceState, type InkDeviceOutcome, type InkModeAction, type InkWindowResult } from '../../../shared/ink-device-settings'
import { displayFields } from '../../../shared/ink-device-settings-undo'
import { deviceGrant, deviceGrantLifetime, deviceOffer, type DevicePlan } from '../../../shared/ink-device-plan'
import { inkApi } from './ink-client'
import type { InkSessionState } from './ink-context'
import { changedDisplay, displayVersion, historyActive, inkWindowHosts, settingsHistory, updateDisplay, type ModeChange } from './ink-device-settings-history'

function deviceState(): InkDeviceState {
  const { theme, studioAppearance, fullscreenEnabled } = useShellStore.getState()
  const { bodyFont, fontSize, lineHeight, contentWidth, reducedMotion } = studioAppearance
  return {
    theme, bodyFont, fontSize, lineHeight, contentWidth, reducedMotion,
    autoFollow: useAgentStore.getState().autoFollow,
    ...(!isNativeApp() && !isWindowsDesktopApp() && { fullscreenEnabled }),
  }
}

// Only propose a device action. A plain sentence may still be the answer to
// a server-side question, even when it resembles a fully formed instruction.
export function withDeviceSettings(owner: string, action: InkAction, _name = '小墨'): InkAction {
  if (action.kind !== 'chat' || action.image || action.document || action.attachments || action.localOriginals || action.replyTo || action.coverQuestionId ||
      action.device || action.deviceCheck || action.deviceReceipt) return action
  const shell = useShellStore.getState()
  if (shell.authStatus !== 'authenticated' || shell.sessionUser?.id !== owner) return action
  return { ...action, device: deviceState(), deviceCheck: true }
}

// One local stop applies only to this login's original request. Keep it
// through a popup remount and a lost cancellation receipt, until the server
// lease must have expired. The server still arbitrates in-flight claims.
const stopped = new WeakMap<object, Set<string>>()
export function cancelInkSettings(ink: InkSessionState, request: string, epoch: number) {
  const history = settingsHistory(ink)
  const requests = stopped.get(history) ?? new Set<string>()
  if (!requests.has(request)) {
    stopped.set(history, requests)
    requests.add(request)
    window.setTimeout(() => requests.delete(request), deviceGrantLifetime)
  }
  return inkApi.device({ kind: 'cancel', request, epoch })
}

export function prepareInkSettings(ink: InkSessionState, action: InkAction, name = '小墨', requestId?: string) {
  const input = withDeviceSettings(ink.owner, action, name)
  if (input === action || input.kind !== 'chat' || !input.deviceCheck || !input.device || action.kind !== 'chat') return { input }
  const original = action
  const initial = input.device
  // Count from before the request, not when a delayed response arrives.
  // Server and device need not share a wall clock. Sleep can pause the
  // monotonic clock; a clock change must never extend the server lease.
  const wall = Date.now()
  const monotonic = globalThis.performance?.now?.() ?? NaN
  let lifetime = 0
  let task: DevicePlan
  let ticket: string
  const client = getSessionQueryScope().client
  const history = settingsHistory(ink)
  const cancelled = () => !!requestId && !!stopped.get(history)?.has(requestId)
  const previous = history.last
  const version = displayVersion()
  const globalInk = ink.full || action.situation?.mode === 'full'
  const undoOf = globalInk && previous?.kind === 'mode' ? undefined : previous?.id
  if (undoOf) initial.undoOf = undoOf
  const host = globalInk ? undefined : inkWindowHosts.get(ink.binding)
  function sameSession() {
    const shell = useShellStore.getState()
    const live = client.getQueryData<{ epoch: number }>(['ink', ink.owner, 'identity'])
    return client === getSessionQueryScope().client && shell.authStatus === 'authenticated' &&
      shell.sessionUser?.id === ink.owner && historyActive(client, history) && shell.deviceSessionId === history.device &&
      history.epoch === ink.identity?.epoch && (!live || live.epoch === history.epoch)
  }
  function active() {
    const age = Date.now() - wall
    const elapsed = (globalThis.performance?.now?.() ?? NaN) - monotonic
    return !cancelled() && age >= 0 && elapsed >= 0 && Math.max(age, elapsed) < lifetime && sameSession()
  }
  function receipt(extra: Pick<InkDeviceState, 'window' | 'outcome' | 'modified'> = {}): InkAction {
    return { ...original, deviceReceipt: ticket, device: { ...deviceState(), ...(undoOf && { undoOf }), ...extra } }
  }
  const issue = (status: Exclude<InkDeviceOutcome['status'], 'undone'>) => receipt({ outcome: { status } })

  async function undo() {
    if (previous !== history.last) return issue('conflict')
    if (!previous || !undoOf) return issue('missing')
    const field = task.undo?.field
    if (previous.kind === 'display') {
      const keys = displayFields.filter(key => key in previous.after && (!field || field === key))
      if (!keys.length) return issue('missing')
      if (changedDisplay(keys, deviceState(), previous.after, previous.version)) return issue('conflict')
      const patch = Object.fromEntries(keys.map(key => [key, previous.before[key]]))
      if (!active()) return
      const result = updateDisplay(patch, deviceState)
      if (!result || result.fields.length !== keys.length) return issue('failed')
      delete history.last
      return receipt({ outcome: { status: 'undone', fields: keys } })
    }
    const { mode } = previous
    if (field && field !== mode.field) return issue('missing')
    if (!host || host !== previous.host || host !== inkWindowHosts.get(ink.binding)) return issue('window')
    const restore: InkModeAction = mode.field === 'perspective' ? { field: mode.field, value: mode.before }
      : { field: mode.field, value: mode.before }
    let restored = false
    const result = await host(ink.owner, original, restore, { active, undo: mode, saved: () => { restored = true } })
    if (!active()) return
    if ('issue' in result) {
      if (result.issue === 'unverified') return receipt({ window: result })
      if (result.issue === 'changed') return issue('conflict')
      if (result.issue === 'busy') return issue('busy')
      return issue(result.issue === 'missing' || result.issue === 'disabled' ? 'window' : 'failed')
    }
    if (!restored) return issue('failed')
    delete history.last
    return receipt({ window: result, outcome: { status: 'undone', fields: [mode.field] } })
  }

  async function apply(): Promise<InkAction | undefined> {
    if (!active()) return
    if (history.busy) return issue('busy')
    history.busy = true
    try {
      if (task.undo) return await undo()
      if (task.patch) {
        const keys = displayFields.filter(key => task.patch![key] !== undefined)
        if (changedDisplay(keys, deviceState(), initial, version)) return issue('conflict')
        if (!active()) return
        const result = updateDisplay(task.patch, deviceState)
        if (!result) return issue('failed')
        if (!requestId || !result.fields.length) return receipt()
        history.last = { kind: 'display', id: requestId, before: result.before, after: result.after, version: result.version }
        return receipt({ modified: true })
      }
      if (!host) return receipt({ window: { issue: 'missing' } })
      let window: InkWindowResult | undefined
      let saved: ModeChange | undefined
      for (const mode of task.modes ?? []) {
        if (mode.value && history.last !== previous) return issue('conflict')
        if (host !== inkWindowHosts.get(ink.binding)) return receipt({ window: { issue: 'changed' } })
        const result = await host(ink.owner, original, mode, { active, saved: change => { saved = change } })
        if (!active()) return
        if ('issue' in result) return receipt({ window: result })
        window = { ...window, ...result }
      }
      if (!requestId || !saved) return receipt({ window })
      history.last = { kind: 'mode', id: requestId, mode: saved, host }
      return receipt({ window, modified: true })
    } catch {
      if (active()) return issue('failed')
    } finally { history.busy = false }
  }
  // A lost response can cause either phase to be retried. Reuse the result,
  // including for relative adjustments, but never replay the local write.
  let applied: Promise<InkAction | undefined> | undefined
  function accept(reply: InkReply) {
    const grant = deviceGrant.safeParse(reply.devicePlan)
    if (reply.deviceReady !== true || reply.failure || reply.text || !sameSession() || !grant.success ||
      grant.data.request !== requestId || grant.data.epoch !== history.epoch ||
      (grant.data.plan.patch?.fullscreenEnabled !== undefined && initial.fullscreenEnabled === undefined)) return Promise.resolve(undefined)
    if (applied) return grant.data.ticket === ticket ? applied : Promise.resolve(undefined)
    lifetime = grant.data.deadline - grant.data.issuedAt
    task = grant.data.plan
    ticket = grant.data.ticket
    return applied = apply()
  }
  let exchange: { nonce: string; task: Promise<InkAction | undefined> } | undefined
  return { input, prepare: (reply: InkReply) => {
    if (cancelled()) return Promise.resolve(undefined)
    // A legacy server already delivered a grant. It cannot be revoked.
    if (!reply.deviceOffer) return exchange ? Promise.resolve(undefined) : accept(reply)
    const offer = deviceOffer.safeParse(reply.deviceOffer)
    if (!offer.success || !sameSession() || reply.text || reply.devicePlan || reply.deviceReady ||
        reply.delivery || reply.failure || offer.data.request !== requestId || offer.data.epoch !== history.epoch) return Promise.resolve(undefined)
    if (exchange) return exchange.nonce === offer.data.nonce ? exchange.task : Promise.resolve(undefined)
    if (applied) return Promise.resolve(undefined)
    const task = inkApi.device({ kind: 'claim', ...offer.data }).then(result =>
      result.state === 'granted' ? accept({ text: '', deviceReady: true, devicePlan: result.grant }) : undefined)
    exchange = { nonce: offer.data.nonce, task }
    return task
  } }
}

const latestProfileRead = new WeakMap<QueryClient, symbol>()
export function useRefreshInkSettings(owner: string) {
  const client = useQueryClient()
  const session = useUpdateAccountSession()
  const updateAccount = useRef(session)
  useLayoutEffect(() => { updateAccount.current = session }, [session])
  return useCallback(async (changed: NonNullable<InkReply['settingsChanged']>) => {
    const shell = useShellStore.getState()
    function active() {
      const live = useShellStore.getState()
      return getSessionQueryScope().client === client && live.authStatus === 'authenticated' &&
        live.sessionUser?.id === owner && live.deviceSessionId === shell.deviceSessionId && live.authTokens === shell.authTokens
    }
    if (!active()) return
    if (changed === 'library') {
      // Studio's cache belongs to this login. Never re-fetch manuscripts,
      // open tasks, or cross into a replacement user's QueryClient.
      // my-novels reads the shared me cache with a 30-second stale time.
      void client.invalidateQueries({ queryKey: meQueryKey, exact: true, refetchType: 'none' })
      if (!active()) return
      void client.invalidateQueries({ predicate: ({ queryKey: [family, key, area] }) =>
        modelPreferenceKey(family, key, area) ||
        family === 'agent' && (key === 'sessions' || key === 'skill-share-invites') ||
        family === 'studio' && (key === 'my-novels' || area === 'skills' || area === 'style-learning' ||
          area === 'research-workbench' || area === 'memory-graph'),
      })
      return
    }
    if (changed === 'preferences' || changed === 'both') {
      void client.invalidateQueries({ queryKey: personalizationSettingsQueryKey(owner), exact: true })
      void client.invalidateQueries({ queryKey: personalizationMemoriesQueryKey(owner), exact: true })
    }
    if (changed !== 'profile' && changed !== 'both') return
    // A fresh read avoids a cached profile from before this command. Never
    // replace a new session or a concurrent profile edit with a late response.
    const read = Symbol()
    latestProfileRead.set(client, read)
    let me: UserMePayload
    try {
      me = await requestJson<UserMePayload>('/api/users/me')
    } catch {
      if (latestProfileRead.get(client) === read && active()) void client.invalidateQueries({ queryKey: meQueryKey, exact: true })
      return
    }
    if (latestProfileRead.get(client) === read && active() && me.user?.id === owner && useShellStore.getState().sessionUser === shell.sessionUser &&
      (!me.deviceSessionId || !shell.deviceSessionId || me.deviceSessionId === shell.deviceSessionId) && updateAccount.current(me.user)) {
      void client.invalidateQueries({ queryKey: ['community', 'author', owner], exact: true })
    }
  }, [client, owner])
}
