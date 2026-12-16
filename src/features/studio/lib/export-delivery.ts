import { buildApiUrl } from '@/app/api-base'
import { buildAuthHeader } from '@/lib/auth-token'
import { isWindowsDesktopApp } from '@/lib/desktop-app'
import { isNativeApp } from '@/lib/native-app'
import { triggerBlobDownload } from './export-download'

export type SavedExport = {
  name: string
  blob: Blob
  path?: string
  openNative?: () => Promise<void>
  saveFailed?: boolean
  browserDownload?: string
}

type NativeReceipt = { path: string; token: string }
type AndroidExports = {
  begin: (options: { name: string; size: number }) => Promise<{ id: string }>
  append: (options: { id: string; offset: number; chunk: string }) => Promise<void>
  finish: (options: { id: string }) => Promise<NativeReceipt>
  cancel: (options: { id: string }) => Promise<void>
  open: (options: { token: string }) => Promise<void>
}

export function androidExports() {
  const bridge = (window as Window & { Capacitor?: { Plugins?: { ChevoinkExports?: AndroidExports } } }).Capacitor
  return isNativeApp() ? bridge?.Plugins?.ChevoinkExports : undefined
}

function requireOwner(owned: () => boolean) {
  if (!owned()) throw new Error('账号已切换')
}

async function saveAndroid(api: AndroidExports, file: SavedExport, owned: () => boolean) {
  const { blob, name } = file
  const { id } = await api.begin({ name, size: blob.size })
  try {
    // Keep large books out of a single WebView JSON transaction.
    for (let offset = 0; offset < blob.size; offset += 192 * 1024) {
      const bytes = new Uint8Array(await blob.slice(offset, offset + 192 * 1024).arrayBuffer())
      let binary = ''
      for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192))
      requireOwner(owned)
      await api.append({ id, offset, chunk: btoa(binary) })
    }
    requireOwner(owned)
    const { path, token } = await api.finish({ id })
    return { ...file, path, openNative: () => api.open({ token }) }
  } catch (error) {
    await api.cancel({ id }).catch(() => {})
    throw error
  }
}

/** Only client-owned receipts can open a native file. Never interpret assistant prose as a path. */
export async function saveExport(blob: Blob, name: string, owned: () => boolean): Promise<SavedExport> {
  const signature = new Uint8Array(await blob.slice(0, 4).arrayBuffer())
  if (signature[0] !== 80 || signature[1] !== 75 || signature[2] !== 3 || signature[3] !== 4)
    throw new Error('导出文件无效，请重新下载。')
  requireOwner(owned)
  const file = { name, blob }
  try {
    const android = androidExports()
    if (android) return await saveAndroid(android, file, owned)
    if (isNativeApp()) return { ...file, saveFailed: true }
    if (isWindowsDesktopApp()) {
      const { getDesktopInfo } = await import('@/lib/desktop-update')
      if ((await getDesktopInfo()).exportFiles === 1) {
        const { invoke } = await import('@tauri-apps/api/core')
        const bytes = await blob.arrayBuffer()
        requireOwner(owned)
        const { path, token } = await invoke<NativeReceipt>('desktop_save_export', bytes,
          { headers: { 'x-export-name': encodeURIComponent(name) } })
        return { ...file, path, openNative: () => invoke<void>('desktop_open_export', { token }) }
      }
    }
    requireOwner(owned)
    triggerBlobDownload(blob, name)
    return file
  } catch {
    requireOwner(owned)
    // Keep the exact ZIP available for preview/save, without rebuilding it or charging for advice again.
    return { ...file, saveFailed: true }
  }
}

export function validExportUrl(url: string) {
  return /^\/api\/agent\/exports\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(url)
}

export async function fetchAgentExport(url: string, name: string, stillOwned: () => boolean) {
  requireOwner(stillOwned)
  if (!validExportUrl(url)) throw new Error('导出地址无效')
  const response = await fetch(buildApiUrl(url), { credentials: 'include', headers: buildAuthHeader(), redirect: 'error' })
  if (!response.ok) throw new Error(response.status === 404 || response.status === 410 ? '导出文件已过期' : '文件暂时无法下载')
  const blob = await response.blob()
  if (!stillOwned()) throw new Error('账号已切换')
  const file = await saveExport(blob, name, stillOwned)
  if (file.saveFailed && isNativeApp()) {
    // Old WebViews cannot save blobs. Allow explicit HTTPS copy, never a downgrade or automatic token handoff.
    const destination = new URL(buildApiUrl(url.replace('/agent/', '/novels/')), window.location.href)
    if (destination.protocol === 'https:' && destination.origin === window.location.origin)
      return { ...file, browserDownload: destination.href }
  }
  return file
}
