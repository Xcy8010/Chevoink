import { afterEach, expect, it, vi } from 'vitest'
import { checkAppUpdate, getAndroidDownload } from '../../src/lib/app-update'

const native = vi.hoisted(() => ({ version: '1.0.6' }))
vi.mock('../../src/lib/native-app', () => ({ isNativeApp: () => true, getNativeAppVersion: () => native.version }))
afterEach(() => vi.unstubAllGlobals())
it.each(['1.0.5.1', '1.0.6', '1.0.7'])('discovers the brand release correctly from %s', async (installed) => {
  native.version = installed
  const manifest = { latestVersionName: '1.0.7', url: 'https://chevoink.chevolink.com/download/chevoink-v1.0.7.apk' }
  const fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => manifest })
  vi.stubGlobal('fetch', fetch)
  const result = await checkAppUpdate()
  expect(result.status).toBe(installed === '1.0.7' ? 'latest' : 'update')
  if (result.status === 'update') expect(result.manifest.url).toBe(manifest.url)
  expect(fetch).toHaveBeenCalledWith('/download/version.json', { cache: 'no-store' })
})

it('uses the public Android manifest for the version and exact installer', async () => {
  const version = '1.0.18'
  const url = 'https://chevoink.chevolink.com/download/chevoink-v1.0.18.apk'
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => ({ latestVersionName: version, url }) }))
  await expect(getAndroidDownload()).resolves.toEqual({ version, url })
})

it.each([
  { latestVersionName: '1.0.18', url: 'https://chevoink.chevolink.com/download/chevoink-v1.0.17.apk' },
  { latestVersionName: '1.0.18', url: 'https://example.test/download/chevoink-v1.0.18.apk' },
  { latestVersionName: 'latest', url: 'https://chevoink.chevolink.com/download/chevoink-vlatest.apk' },
])('rejects an unverified version or Android package URL', async manifest => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => manifest }))
  await expect(getAndroidDownload()).rejects.toThrow('不匹配')
})

it.each([
  'https://chevoink.chevolink.com/download/chevoink-v1.0.19.apk',
  'https://example.test/download/chevoink-v1.0.20.apk',
])('rejects a newer Android offer with an unverified installer URL', async url => {
  native.version = '1.0.19'
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => ({
    latestVersionName: '1.0.20', url,
  }) }))
  await expect(checkAppUpdate()).rejects.toThrow('安卓版本与安装包地址不匹配')
})
