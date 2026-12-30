import { useLayoutEffect, useState } from 'react'
import { useShellStore } from '@/store/useShellStore'
import type { InkRepeat } from '../../../../shared/contracts/ink-assistant'
import type { InkSessionState } from '../ink-context'
import type { DraftScope } from './use-ink-draft'

export const tabs = ['活动', '文件', '自定义'] as const
export const repeatLabels: Record<InkRepeat, string> = { daily: '每天提醒', weekdays: '周一至周五提醒', weekly: '每周提醒' }
type Selection = { tab: typeof tabs[number]; expanded?: string; memory?: boolean }
type Preference = Selection & { open: boolean; full: boolean }
const prefix = 'chevoink:ink:inspector:'
const key = (owner: string, epoch: number) => prefix + owner + ':' + epoch
type Host = Pick<InkSessionState, 'owner' | 'draft' | 'identity' | 'full' | 'mini'>

// Drop only our navigation preferences. Session bootstrap starts without
// an owner, so wait for authentication before treating that as a sign-out.
export function useInspectorSession(owner: string | null, epoch?: number) {
  const guest = useShellStore(state => state.authStatus === 'guest')
  useLayoutEffect(() => {
    if (!owner && !guest) return
    const active = owner && epoch !== undefined ? key(owner, epoch) : undefined
    try {
      for (let index = sessionStorage.length - 1; index >= 0; index--) {
        const name = sessionStorage.key(index)
        if (!name?.startsWith(prefix) || name === active) continue
        if (owner && epoch === undefined && name.startsWith(prefix + owner + ':')) continue
        sessionStorage.removeItem(name)
      }
    } catch { /* Storage is optional in private browsing. */ }
  }, [owner, epoch, guest])
}

function restore(storageKey: string): Preference | undefined {
  try {
    const saved = JSON.parse(sessionStorage.getItem(storageKey) ?? 'null')
    const tab = saved?.tab === '记忆' ? '自定义' : tabs.find(name => name === saved?.tab)
    if (tab && typeof saved.full === 'boolean') return { tab, open: saved.open === true, full: saved.full }
  } catch { /* Use the activity tab if the stored preference is unavailable. */ }
}
// Use only the shared session object's identity. A new host or appearance
// keeps this key, whereas switching accounts and resetting both retire it.
const selections = new WeakMap<DraftScope, Preference>()
export function useInspector({ owner, identity, draft: scope, full, mini }: Host, parked = false) {
  const storageKey = key(owner, identity!.epoch)
  const [previous] = useState(() => selections.get(scope) ?? restore(storageKey))
  const [drawer, show] = useState(previous?.full === full && previous.open)
  const [selection, select] = useState<Selection>(() => ({
    tab: previous?.tab ?? '活动', expanded: previous?.expanded,
  }))
  // Dismissing the popup leaves it mounted while its closing animation
  // finishes. Mark the drawer closed without cutting that animation short.
  const open = drawer && (full || mini)
  useLayoutEffect(() => { if (!parked) selections.set(scope, { ...selection, open, full }) }, [scope, selection, full, open, parked])
  useLayoutEffect(() => {
    if (parked) return
    // Never serialize expanded message IDs, pending actions or content.
    try { sessionStorage.setItem(storageKey, JSON.stringify({ tab: selection.tab, open, full })) }
    catch { /* In-memory navigation remains available. */ }
  }, [storageKey, selection.tab, open, full, parked])
  function setDrawer(on: boolean) {
    if (!on) select(current => ({ tab: current.tab }))
    show(on)
  }
  return { drawer, show: setDrawer, selection, select, carry: () => selections.set(scope, { ...selection, open: drawer, full: !full }) }
}

// The native back handler runs outside the chat's shadow root. Dispatch to
// the focused editor first, preserving its own Escape and modal handling.
export function dismissInkInspector() {
  const root = document.querySelector('#ink-dialog-layer:not([data-pocket-parked] *)')?.shadowRoot
  if (!root) return false
  const dialog = root.querySelector<HTMLDialogElement>('dialog[open]')
  if (dialog) {
    dialog.dispatchEvent(new Event('cancel', { cancelable: true }))
    return true
  }
  const drawer = root.querySelector<HTMLElement>('[data-ink-phone] .drawer:not([hidden])')
  if (!drawer) return false
  if (!drawer.inert && !drawer.hasAttribute('data-composing')) {
    const target = root.activeElement && drawer.contains(root.activeElement) ? root.activeElement : drawer
    target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  }
  return true
}
