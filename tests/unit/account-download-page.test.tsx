// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, expect, it, vi } from 'vitest'

import { ANDROID_APK_URL } from '../../src/app/routes/settings/client-os'
import AccountDownloadPage from '../../src/features/account/AccountDownloadPage'
import { getAndroidDownload } from '../../src/lib/app-update'
import { getWindowsDownload, WINDOWS_RELEASES_URL } from '../../src/lib/windows-download'

vi.mock('../../src/features/account/AccountLayout', () => ({
  default: ({ children }: { children: React.ReactNode }) => <main>{children}</main>,
}))
vi.mock('../../src/lib/windows-download', async original => ({
  ...await original<typeof import('../../src/lib/windows-download')>(), getWindowsDownload: vi.fn(),
}))
vi.mock('../../src/lib/app-update', () => ({ getAndroidDownload: vi.fn() }))

const asset = 'https://chevoink.chevolink.com/download/windows/1.2.3/Chevoink_1.2.3_x64-setup.exe'
const androidAsset = 'https://chevoink.chevolink.com/download/chevoink-v1.2.4.apk'
function openPage(agent = 'Windows NT') {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(agent)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })
  render(<MemoryRouter initialEntries={['/account/download']}><QueryClientProvider client={client}>
    <AccountDownloadPage />
  </QueryClientProvider></MemoryRouter>)
}

afterEach(() => { cleanup(); vi.restoreAllMocks() })

it('shows both platforms and discloses the unsigned Windows preview beside its verified download', async () => {
  vi.mocked(getAndroidDownload).mockResolvedValue({ version: '1.2.4', url: androidAsset })
  vi.mocked(getWindowsDownload).mockResolvedValue({ version: '1.2.3', channel: 'preview', signed: false, sha256: 'a'.repeat(64), url: asset })
  openPage()
  expect(screen.getAllByRole('region')[0].getAttribute('aria-labelledby')).toBe('windows')
  expect((await screen.findByRole('link', { name: '下载 Windows x64 版' })).getAttribute('href')).toBe(asset)
  expect(screen.getByText(/未签名预览版，暂不支持自动更新/)).toBeTruthy()
  expect(await screen.findByText('Android · v1.2.4 · APK')).toBeTruthy()
  expect(screen.getByRole('link', { name: '下载安卓安装包' }).getAttribute('href')).toBe(androidAsset)
})

it('leads with Android on Android and reserves the preview message for preview releases', async () => {
  vi.mocked(getAndroidDownload).mockResolvedValue({ version: '1.2.4', url: androidAsset })
  vi.mocked(getWindowsDownload).mockResolvedValue({ version: '1.2.3', channel: 'stable', signature: 'checked', url: asset })
  openPage('Mozilla/5.0 Android 14')
  expect(screen.getAllByRole('region')[0].getAttribute('aria-labelledby')).toBe('android')
  expect((await screen.findByRole('link', { name: '下载 Windows x64 版' })).getAttribute('href')).toBe(asset)
  expect(screen.queryByText(/未签名/)).toBeNull()
  expect(screen.getByRole('link', { name: 'Windows', exact: true }).getAttribute('href')).toBe('/account/download#windows')
})

it('offers the releases page after validation fails and keeps the Android link available', async () => {
  vi.mocked(getAndroidDownload).mockRejectedValue(new Error('不可用'))
  vi.mocked(getWindowsDownload).mockRejectedValue(new Error('Windows 下载地址未通过校验'))
  openPage()
  expect((await screen.findByRole('link', { name: '前往发布页下载' })).getAttribute('href')).toBe(WINDOWS_RELEASES_URL)
  expect(screen.queryByRole('link', { name: '下载 Windows x64 版' })).toBeNull()
  expect(screen.getByRole('link', { name: '下载安卓安装包' }).getAttribute('href')).toBe(ANDROID_APK_URL)
  expect(await screen.findByText(/暂时无法读取版本信息/)).toBeTruthy()
  expect(screen.queryByText(/v1\.2\.4/)).toBeNull()
})
