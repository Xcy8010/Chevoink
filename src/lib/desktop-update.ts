import { invoke } from '@tauri-apps/api/core'

export type DesktopInfo = {
  version: string
  exportFiles?: number
  settingsActions?: number
  updateDialogs?: number
}

export type DesktopUpdate = { version: string; notes?: string }
type DesktopUpdateCheck = { status: 'unavailable' | 'latest' | 'skipped' } | { status: 'update'; update: DesktopUpdate }

export function getDesktopInfo() {
  return invoke<DesktopInfo>('desktop_get_info')
}

export function checkDesktopUpdate(manual = false) {
  return invoke<DesktopUpdateCheck>('desktop_update_check', { manual })
}

export function downloadDesktopUpdate(version: string) {
  return invoke<void>('desktop_update_download', { version })
}

export function installDesktopUpdate(version: string) {
  return invoke<void>('desktop_update_install', { version })
}
