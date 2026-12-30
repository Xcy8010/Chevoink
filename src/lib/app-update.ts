// APP 壳版本更新检测：拉取线上 version.json 与 UA 中的壳版本比对。
// 供启动更新弹窗与设置页「检测更新」共用。
import { getNativeAppVersion, isNativeApp } from '@/lib/native-app'

export type VersionManifest = {
  latestVersionName?: string
  url?: string
  notes?: string
  mandatory?: boolean
}

async function readAndroidManifest(signal?: AbortSignal): Promise<VersionManifest> {
  const response = await fetch('/download/version.json', { cache: 'no-store', ...(signal && { signal }) })
  if (!response.ok) throw new Error(`version.json ${response.status}`)
  return response.json()
}

/** Only label an APK with a version when the official versioned URL agrees. */
export function verifiedAndroidDownload(manifest: VersionManifest): { version: string; url: string } {
  const version = manifest?.latestVersionName
  if (typeof version !== 'string' || !/^\d+(?:\.\d+){2,3}$/.test(version)
    || manifest.url !== `https://chevoink.chevolink.com/download/chevoink-v${version}.apk`) {
    throw new Error('安卓版本与安装包地址不匹配')
  }
  return { version, url: manifest.url }
}

export async function getAndroidDownload(signal?: AbortSignal): Promise<{ version: string; url: string }> {
  return verifiedAndroidDownload(await readAndroidManifest(signal))
}

// 比较形如 1.0.0 的版本号：a>b 返回正数，a<b 返回负数，相等返回 0
export function compareVersion(a: string, b: string): number {
  const pa = a.split('.').map((n) => parseInt(n, 10) || 0)
  const pb = b.split('.').map((n) => parseInt(n, 10) || 0)
  const len = Math.max(pa.length, pb.length)
  for (let i = 0; i < len; i += 1) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0)
    if (diff !== 0) return diff
  }
  return 0
}

/** A mandatory flag is meaningful only for an installed, older native Android
 * package and the exact verified official installer. Never lock on unknown or
 * malformed manifest data (including string-valued mandatory flags). */
export function requiresAndroidUpdate(manifest: VersionManifest): boolean {
  if (manifest?.mandatory !== true || !isNativeApp() || !/Android/i.test(navigator.userAgent)) return false
  const installed = getNativeAppVersion()
  if (!installed) return false
  try {
    return compareVersion(verifiedAndroidDownload(manifest).version, installed) > 0
  } catch { return false }
}

export type UpdateCheckResult =
  /** 非 APP 壳或壳版本不可读，无更新概念 */
  | { status: 'not-app' }
  /** 已是最新版本 */
  | { status: 'latest'; installed: string }
  /** 有新版本可用 */
  | { status: 'update'; installed: string; manifest: VersionManifest }

/**
 * 检测 APP 是否有新版本。网络失败时抛错，由调用方决定提示或静默。
 */
export async function checkAppUpdate(): Promise<UpdateCheckResult> {
  if (!isNativeApp()) return { status: 'not-app' }
  const installed = getNativeAppVersion()
  if (!installed) return { status: 'not-app' }

  const manifest = await readAndroidManifest()
  if (!manifest.latestVersionName || !manifest.url || compareVersion(manifest.latestVersionName, installed) <= 0) {
    return { status: 'latest', installed }
  }
  verifiedAndroidDownload(manifest)
  return { status: 'update', installed, manifest }
}
