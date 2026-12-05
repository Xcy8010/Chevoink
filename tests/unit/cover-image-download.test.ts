// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest'
import { downloadCoverAssetImage } from '../../src/features/studio/cover-image'

const mocks = vi.hoisted(() => ({
  isNativeApp: vi.fn(),
  isMobileClientPlatform: vi.fn(),
  openExternalUrl: vi.fn(),
  triggerFileDownload: vi.fn(),
  triggerBlobDownload: vi.fn(),
}))
vi.mock('../../src/lib/native-app', () => mocks)
vi.mock('../../src/lib/desktop-app', () => mocks)
vi.mock('../../src/features/studio/lib/export-download', () => mocks)

const imageName = 'b08b1f01-94cc-4252-9ec4-ad8c2172ce61.webp'
const source = `/api/uploads/novel-covers/${imageName}`
const attachment = `/api/novels/cover-download/${imageName}`

beforeEach(() => {
  vi.resetAllMocks()
  vi.unstubAllGlobals()
})

it('hands a managed cover to the system browser when running in the Android app', async () => {
  mocks.isNativeApp.mockReturnValue(true)
  await downloadCoverAssetImage(source, '旧文件名.jpg')
  expect(mocks.openExternalUrl).toHaveBeenCalledExactlyOnceWith(attachment)
  expect(mocks.triggerFileDownload).not.toHaveBeenCalled()
  expect(mocks.triggerBlobDownload).not.toHaveBeenCalled()
})

it('uses the attachment URL on mobile browsers and preserves the image extension', async () => {
  mocks.isMobileClientPlatform.mockReturnValue(true)
  await downloadCoverAssetImage(source, '旧文件名.jpg')
  expect(mocks.triggerFileDownload).toHaveBeenCalledExactlyOnceWith(attachment, '旧文件名.webp')
})

it('downloads a managed desktop image directly from its stable URL', async () => {
  await downloadCoverAssetImage(source, '旧文件名.jpg')
  expect(mocks.triggerFileDownload).toHaveBeenCalledExactlyOnceWith(new URL(source, window.location.href).href, '旧文件名.webp')
})

it('preserves the true content type of an existing data or remote image', async () => {
  const blob = new Blob(['image bytes'], { type: 'image/png' })
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, blob: async () => blob }))
  await downloadCoverAssetImage('https://example.test/legacy-cover', '原封面.jpg')
  expect(mocks.triggerBlobDownload).toHaveBeenCalledExactlyOnceWith(blob, '原封面.png')
})

it('does not save an error page as an image', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false }))
  await expect(downloadCoverAssetImage('/not-found', '封面.webp')).rejects.toThrow('图片下载失败')
  expect(mocks.triggerBlobDownload).not.toHaveBeenCalled()
})
