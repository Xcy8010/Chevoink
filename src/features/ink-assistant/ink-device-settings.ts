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
import { deviceSettings, requiresDeviceCheck, type InkDeviceState, type InkDeviceOutcome, type InkModeAction, type InkWindowResult } from '../../../shared/ink-device-settings'
import { displayFields } from '../../../shared/ink-device-settings-undo'
import { addressedText } from '../../../shared/ink-work-intent'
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
export function withDeviceSettings(owner: string, action: InkAction, name = '小墨'): InkAction {
  if (action.kind !== 'chat' || action.image || action.document || action.attachments || action.replyTo || action.coverQuestionId || action.drawing ||
      action.device || action.deviceCheck) return action
  const shell = useShellStore.getState()
  if (shell.authStatus !== 'authenticated' || shell.sessionUser?.id !== owner) return action
  const device = deviceState()
  const text = addressedText(action.text, name)
  if (!deviceSettings(text, device)) return action
  return requiresDeviceCheck(text, device) ? { ...action, device, deviceCheck: true } : { ...action, device }
}

export function prepareInkSettings(ink: InkSessionState, action: InkAction, name = '小墨', requestId?: string) {
  const input = withDeviceSettings(ink.owner, action, name)
  if (input === action || input.kind !== 'chat' || !input.deviceCheck || !input.device || action.kind !== 'chat') return { input }
  const original = action
  const initial = input.device
  const task = deviceSettings(addressedText(input.text, name), initial)!
  const client = getSessionQueryScope().client
  const history = settingsHistory(ink)
  const previous = history.last
  const version = displayVersion()
  const undoOf = task.undo && previous?.id
  if (undoOf) initial.undoOf = undoOf
  const host = inkWindowHosts.get(ink.binding)
  function active() {
    const shell = useShellStore.getState()
    const live = client.getQueryData<{ epoch: number }>(['ink', ink.owner, 'identity'])
    return client === getSessionQueryScope().client && shell.authStatus === 'authenticated' &&
      shell.sessionUser?.id === ink.owner && historyActive(client, history) && shell.deviceSessionId === history.device &&
      history.epoch === ink.identity?.epoch && (!live || live.epoch === history.epoch)
  }
  function receipt(extra: Pick<InkDeviceState, 'window' | 'outcome' | 'modified'> = {}): InkAction {
    return { ...original, device: { ...deviceState(), ...(undoOf && { undoOf }), ...extra } }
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
  return { input, prepare: (reply: InkReply) => {
    if (reply.deviceReady !== true || reply.text || !active()) return Promise.resolve(undefined)
    return applied ??= apply()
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
