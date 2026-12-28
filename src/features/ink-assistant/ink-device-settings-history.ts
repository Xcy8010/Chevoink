import { getSessionQueryScope } from '@/app/session-query-cache'
import { useAgentStore } from '@/features/studio/agent/agentStore'
import { useShellStore } from '@/store/useShellStore'
import type { InkAction } from '../../../shared/contracts/ink-assistant'
import type { DisplayField, DisplayPatch, InkDeviceState, InkModeAction, InkWindowResult } from '../../../shared/ink-device-settings'
import { displayFields } from '../../../shared/ink-device-settings-undo'
import type { InkSessionState } from './ink-context'

export type ModeChange = {
  [K in InkModeAction['field']]: {
    field: K
    before: NonNullable<Extract<InkModeAction, { field: K }>['value']>
    after: NonNullable<Extract<InkModeAction, { field: K }>['value']>
    revision: number
  }
}[InkModeAction['field']]
export type ModeGuard = { undo?: ModeChange; active: () => boolean; saved: (change: ModeChange) => void }
type WindowAction = (owner: string, action: Extract<InkAction, { kind: 'chat' }>,
  task: InkModeAction, guard?: ModeGuard) => Promise<InkWindowResult>
export const inkWindowHosts = new WeakMap<InkSessionState['binding'], WindowAction>()

type Change = { id: string } & (
  | { kind: 'display'; before: DisplayPatch; after: DisplayPatch; version: number }
  | { kind: 'mode'; host: WindowAction; mode: ModeChange }
)
type History = { owner: string; device: string | null; epoch?: number; last?: Change; busy?: boolean }
const sessions = new WeakMap<object, History>()
export function historyActive(client: object, history: History) { return sessions.get(client) === history }

// Just the last successful change for this live login. No preference
// history is persisted or shared with another user, tab or device.
export function settingsHistory(ink: InkSessionState) {
  const { client } = getSessionQueryScope()
  const epoch = ink.identity?.epoch
  const device = useShellStore.getState().deviceSessionId
  let history = sessions.get(client)
  if (!history || history.owner !== ink.owner || history.device !== device || history.epoch !== epoch) {
    history = { owner: ink.owner, device, epoch }
    sessions.set(client, history)
  }
  return history
}

let version = 0
const revisions = new Map<DisplayField, number>()
function changed(name: DisplayField) { revisions.set(name, ++version) }
useShellStore.subscribe((now, before) => {
  if (now.deviceSessionId !== before.deviceSessionId || now.sessionUser?.id !== before.sessionUser?.id) {
    sessions.delete(getSessionQueryScope().client)
  }
  if (now.theme !== before.theme) changed('theme')
  if (now.fullscreenEnabled !== before.fullscreenEnabled) changed('fullscreenEnabled')
  if (now.studioAppearance !== before.studioAppearance) {
    for (const key of Object.keys(now.studioAppearance) as (keyof typeof now.studioAppearance)[]) {
      if (now.studioAppearance[key] !== before.studioAppearance[key]) changed(key)
    }
  }
})
useAgentStore.subscribe((now, before) => { if (now.autoFollow !== before.autoFollow) changed('autoFollow') })

export function displayVersion() { return version }
export function changedDisplay(keys: DisplayField[], state: InkDeviceState, expected: DisplayPatch, at: number) {
  return keys.some(key => state[key] !== expected[key] || (revisions.get(key) ?? 0) > at)
}

function write(patch: DisplayPatch) {
  const shell = useShellStore.getState()
  const { theme, fullscreenEnabled, autoFollow, ...appearance } = patch
  if (theme !== undefined && theme !== shell.theme) shell.setTheme(theme)
  if (Object.keys(appearance).length) shell.setStudioAppearance(appearance)
  if (autoFollow !== undefined && autoFollow !== useAgentStore.getState().autoFollow) useAgentStore.getState().setAutoFollow(autoFollow)
  if (fullscreenEnabled !== undefined && fullscreenEnabled !== shell.fullscreenEnabled) shell.setFullscreenEnabled(fullscreenEnabled)
}

export function updateDisplay(patch: DisplayPatch, read: () => InkDeviceState) {
  const state = read()
  const fields = displayFields.filter(key => patch[key] !== undefined && state[key] !== patch[key])
  const before = Object.fromEntries(fields.map(key => [key, state[key]])) as DisplayPatch
  const after = Object.fromEntries(fields.map(key => [key, patch[key]])) as DisplayPatch
  if (fields.length) {
    try {
      write(after)
      const actual = read()
      if (fields.some(key => after[key] !== actual[key])) throw new Error('设置未能全部保存。')
    } catch {
      // A persistence error must not leave the other controls changed.
      for (const key of fields) {
        if (read()[key] !== after[key]) continue
        try { write({ [key]: before[key] }) } catch { /* Report the failed write, never promise a rollback. */ }
      }
      return
    }
  }
  return { fields, before, after, version }
}
