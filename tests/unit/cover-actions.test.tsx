// @vitest-environment jsdom
import { webcrypto } from 'node:crypto'
import { File as NodeFile } from 'node:buffer'
import type { ReactNode } from 'react'
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ToastContext } from '../../src/components/ui/toast-context'
import { buildCoverForm, buildProjectNotes } from '../../src/features/studio/lib/form-state'
import { ApiClientError } from '../../src/app/api-client'
import { useCoverActions } from '../../src/features/studio/components/use-cover-actions'
import type { CoverAsset, Novel, StudioPayload } from '../../shared/contracts/index'

const api = vi.hoisted(() => ({ status: vi.fn(), recover: vi.fn(), prompt: vi.fn(), images: vi.fn(), upload: vi.fn(), update: vi.fn(), attach: vi.fn() }))
const image = vi.hoisted(() => ({ crop: vi.fn(), shelf: vi.fn(), read: vi.fn() }))
vi.mock('../../src/features/studio/cover-image', () => ({ buildFixedNovelCoverDataUrl: image.crop, readFileAsDataUrl: image.read }))
vi.mock('../../src/features/studio/agent/agentApi', () => ({ uploadAgentAttachment: api.attach }))
const compress = vi.hoisted(() => vi.fn())
vi.mock('../../src/features/studio/agent/agent-attachments', () => ({ compressAgentImage: compress }))
vi.mock('../../src/features/home/local-shelf', () => ({ updateShelfCover: image.shelf }))
vi.mock('../../src/features/studio/api', () => ({ readCoverImageStatus: api.status, recoverCoverImages: api.recover, generateCoverPrompt: api.prompt, generateCoverImages: api.images, uploadNovelCover: api.upload, updateNovelMeta: api.update }))
beforeEach(() => { vi.stubGlobal('crypto', webcrypto); vi.stubGlobal('File', NodeFile); sessionStorage.clear(); api.status.mockResolvedValue({ state: "pending" }); api.prompt.mockResolvedValue({ prompt: '专用设计稿' }) })
afterEach(() => { cleanup(); vi.clearAllMocks(); vi.unstubAllGlobals() })

function fixture(overrides: Partial<Parameters<typeof useCoverActions>[0]> = {}) {
  const state: Parameters<typeof useCoverActions>[0] = {
    activeNovelId: 'novel', modelSelection: { modelTier: 'lite' }, currentNovel: null, isActiveNovel: (id) => id === 'novel',
    coverForm: { novelTitle: ' Title ', summary: ' Summary ', genre: 'fantasy', protagonist: '', stylePreference: '', prompt: 'Cover', negativePrompt: '', size: '768x1024', count: 1 },
    setCoverForm: vi.fn(), setCoverMessage: vi.fn(), setCoverAssets: vi.fn(), setSelectedCoverId: vi.fn(),
    setCurrentNovel: vi.fn(), syncStudioPayload: vi.fn(), ...overrides,
  }
  const client = new QueryClient({ defaultOptions: { mutations: { retry: false, gcTime: 0 } } })
  const toast = { toast: vi.fn(), success: vi.fn(), error: vi.fn(), info: vi.fn() }
  function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={client}><ToastContext.Provider value={toast}>{children}</ToastContext.Provider></QueryClientProvider>
  }
  return { ...renderHook(() => useCoverActions(state), { wrapper: Wrapper }), state, toast, client }
}

const novel: Novel = {
  id: 'novel', title: 'Title', displayTitle: null, slug: 'title', summary: '', categoryId: null, categoryName: null,
  tags: [], status: 'draft', visibility: 'private', coverUrl: null, coverAssetId: null, coverPrompt: null,
  wordCount: 0, chapterCount: 0, commentCount: 0, favoriteCount: 0, likeCount: 0, viewCount: 0,
  lastChapterTitle: null, lastPublishedAt: null, publishedAt: null, pinnedAt: null,
  author: { id: 'author', nickname: 'Author', avatarUrl: null, followerCount: 0, novelCount: 1, isFollowed: false },
  createdAt: '', updatedAt: '',
}
const asset: CoverAsset = {
  id: 'cover', novelId: 'novel', ownerUserId: 'author', sourceType: 'upload', imageUrl: '/cover.jpg', prompt: 'Asset prompt',
  negativePrompt: null, modelName: null, width: 768, height: 1024, createdAt: '',
}
const payload: StudioPayload = { novel, chapters: [], volumes: [], draftChapter: null, coverAssets: [] }

const request = { novelId: 'novel', draftPrompt: 'Cover' }

it('leaves the visual style open for an unclassified work and keeps preferences without pre-filling an old design', async () => {
  const defaults = buildCoverForm(novel, buildProjectNotes(novel))
  expect(defaults).toMatchObject({ genre: '小说', stylePreference: '', prompt: '' })
  const existing = { ...novel, categoryName: '历史', coverPrompt: '保留手写的封面描述' }
  const preferred = buildCoverForm(existing, { ...buildProjectNotes(existing), stylePreference: '克制电影感' })
  expect(preferred).toMatchObject({ genre: '历史', stylePreference: '克制电影感', prompt: '', count: 2 })

  api.prompt.mockResolvedValue({ prompt: '按作品题材构思的提示词' })
  const { result } = fixture({ coverForm: defaults })
  await act(async () => { await result.current.coverPromptMutation.mutateAsync({ novelId: novel.id, draftPrompt: '' }) })
  expect(api.prompt).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ genre: '小说', stylePreference: undefined }))
  expect(api.images).not.toHaveBeenCalled()
})

it('normalizes prompt inputs and sends the composed prompt before clearing the unchanged draft', async () => {
  api.prompt.mockResolvedValue({ prompt: 'Generated', negativePrompt: 'Exclude', visualKeywords: ['blue'] })
  const { result, state } = fixture()
  api.images.mockResolvedValue({ images: [asset] })
  await act(async () => { await result.current.coverImageMutation.mutateAsync(request) })
  expect(api.images).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ prompt: 'Generated', negativePrompt: 'Exclude' }))
  expect(api.prompt).toHaveBeenCalledWith({ modelSelection: { modelTier: 'lite' }, novelId: 'novel', novelTitle: 'Title', summary: 'Summary', genre: 'fantasy', protagonist: undefined, stylePreference: 'Cover' })
  const update = vi.mocked(state.setCoverForm).mock.calls[0][0]
  expect(typeof update === 'function' ? update(state.coverForm) : update).toEqual({ ...state.coverForm, prompt: '' })
  const newer = { ...state.coverForm!, prompt: 'newer' }
  expect(typeof update === 'function' ? update(newer) : update).toBe(newer)
})

it('keeps the fixed image size and clears generation state after a failed request', async () => {
  api.images.mockRejectedValue(new Error('provider unavailable'))
  const { result, state } = fixture()
  await act(async () => { await expect(result.current.coverImageMutation.mutateAsync(request)).rejects.toThrow('provider unavailable') })
  expect(api.images).toHaveBeenCalledWith({ prompt: '专用设计稿', size: '768x1024', count: 1, novelId: 'novel', operationId: expect.any(String) })
  expect(result.current.coverImageMutation.isPending).toBe(false)
  expect(state.setCoverAssets).not.toHaveBeenCalled()
})

it('keeps the existing cover loading state and only shows the refusal after the request settles', async () => {
  const refusal = '无法生成这张封面。请求涉及《用户服务协议》禁止生成的内容。可以改用环境构图。'
  let rejectRequest!: (reason: Error) => void
  api.images.mockImplementation(() => new Promise((_resolve, reject) => { rejectRequest = reject }))
  const { result, state, toast } = fixture()
  let settled!: Promise<unknown>
  await act(async () => { settled = result.current.coverImageMutation.mutateAsync(request).catch(() => undefined) })
  expect(state.setCoverMessage).toHaveBeenCalledExactlyOnceWith('')
  expect(toast.error).not.toHaveBeenCalled()

  await waitFor(() => expect(api.images).toHaveBeenCalledOnce())
  await act(async () => {
    rejectRequest(new Error(refusal))
    await settled
  })
  expect(state.setCoverMessage).toHaveBeenLastCalledWith(refusal)
})

it('does not call the provider before the prompt form exists', async () => {
  const { result } = fixture({ coverForm: null })
  await act(async () => { await expect(result.current.coverPromptMutation.mutateAsync(request)).rejects.toThrow('封面参数尚未准备完成') })
  await act(async () => { await expect(result.current.coverImageMutation.mutateAsync(request)).rejects.toThrow('封面参数尚未准备完成') })
  expect(api.prompt).not.toHaveBeenCalled()
  expect(api.images).not.toHaveBeenCalled()
})

it('presents the generated candidates in the workshop and updates its cache', async () => {
  api.images.mockResolvedValue({ images: [asset] })
  const { result, state } = fixture()
  await act(async () => { await result.current.coverImageMutation.mutateAsync(request) })
  const assets = vi.mocked(state.setCoverAssets).mock.calls[0][0]
  expect(typeof assets === 'function' ? assets([]) : assets).toEqual([asset])
  const sync = vi.mocked(state.syncStudioPayload).mock.calls[0][0]
  expect(sync(payload)?.coverAssets).toEqual([asset])
  expect(sync(undefined)).toBeUndefined()
  expect(state.setSelectedCoverId).toHaveBeenCalledWith(asset.id)
})

it('leaves no selected candidate when no image was returned', async () => {
  api.images.mockResolvedValue({ images: [] })
  const { result, state } = fixture()
  await act(async () => { await result.current.coverImageMutation.mutateAsync(request) })
  expect(state.setSelectedCoverId).toHaveBeenCalledWith(null)
})

it('uploads the cropped image, keeps the current panel, and preserves the rest of the novel metadata', async () => {
  image.crop.mockResolvedValue('data:image/png;base64,test')
  api.upload.mockResolvedValue({ novel, asset })
  const file = new File(['image'], 'cover.png', { type: 'image/png' })
  const { result, state, client } = fixture({ currentNovel: novel })
  const invalidate = vi.spyOn(client, 'invalidateQueries')
  const crop = { zoom: 1, offsetX: 0, offsetY: 0 }
  await act(async () => { await result.current.coverUploadMutation.mutateAsync({ novelId: novel.id, file, crop }) })
  expect(image.crop).toHaveBeenCalledWith(file, crop)
  expect(api.upload).toHaveBeenCalledWith('novel', { coverDataUrl: 'data:image/png;base64,test' })
  expect(image.shelf).toHaveBeenCalledWith('novel', asset.imageUrl)
  expect(invalidate).toHaveBeenCalledWith({ queryKey: ['novel-detail', 'novel'] })
  const assets = vi.mocked(state.setCoverAssets).mock.calls[0][0]
  expect(typeof assets === 'function' ? assets([asset]) : assets).toEqual([asset])
  const update = vi.mocked(state.setCurrentNovel).mock.calls[0][0]
  const edited = { ...novel, summary: '新简介' }
  expect(typeof update === 'function' ? update(edited) : update).toEqual({ ...edited, coverUrl: asset.imageUrl, coverAssetId: asset.id })
  expect(typeof update === 'function' ? update(null) : update).toBeNull()
  const sync = vi.mocked(state.syncStudioPayload).mock.calls[0][0]
  expect(sync({ ...payload, coverAssets: [asset] })?.coverAssets).toEqual([asset])
  expect(sync(undefined)).toBeUndefined()
})

it('shows crop failures without uploading an invalid image', async () => {
  image.crop.mockRejectedValue(new Error('无效图片'))
  const { result, state, toast } = fixture()
  const file = new File(['invalid'], 'cover.png', { type: 'image/png' })
  const crop = { zoom: 1, offsetX: 0, offsetY: 0 }
  await act(async () => { await expect(result.current.coverUploadMutation.mutateAsync({ novelId: novel.id, file, crop })).rejects.toThrow('无效图片') })
  expect(api.upload).not.toHaveBeenCalled()
  expect(state.setCoverMessage).toHaveBeenCalledWith('无效图片')
  expect(toast.error).toHaveBeenCalledWith('无效图片')
})

it('updates the original shelf without replacing the next novel after a switch during upload', async () => {
  let activeNovelId = novel.id
  const { result, state, client } = fixture({ isActiveNovel: (id) => id === activeNovelId })
  const invalidate = vi.spyOn(client, 'invalidateQueries')
  image.crop.mockResolvedValue('data:image/png;base64,test')
  api.upload.mockImplementation(async () => {
    activeNovelId = 'another-novel'
    return { novel, asset }
  })
  const file = new File(['image'], 'cover.png', { type: 'image/png' })
  const crop = { zoom: 1, offsetX: 0, offsetY: 0 }
  await act(async () => { await result.current.coverUploadMutation.mutateAsync({ novelId: novel.id, file, crop }) })
  expect(image.shelf).toHaveBeenCalledWith(novel.id, asset.imageUrl)
  expect(invalidate).toHaveBeenCalledWith({ queryKey: ['studio', novel.id] })
  expect(state.setCoverAssets).not.toHaveBeenCalled()
  expect(state.setCurrentNovel).not.toHaveBeenCalled()
  expect(state.syncStudioPayload).not.toHaveBeenCalled()
})

it('selects a saved cover using its prompt when the form is absent', async () => {
  api.update.mockResolvedValue(novel)
  const { result, state, client } = fixture({ currentNovel: novel, coverForm: null })
  const invalidate = vi.spyOn(client, 'invalidateQueries')
  await act(async () => { await result.current.coverSelectMutation.mutateAsync(asset) })
  expect(api.update).toHaveBeenCalledWith('novel', { coverAssetId: asset.id, coverPrompt: asset.prompt })
  expect(image.shelf).toHaveBeenCalledWith(novel.id, asset.imageUrl)
  expect(invalidate).toHaveBeenCalledWith({ queryKey: ['home'] })
  const update = vi.mocked(state.setCurrentNovel).mock.calls[0][0]
  expect(typeof update === 'function' ? update(novel) : update).toEqual({ ...novel, coverUrl: asset.imageUrl, coverAssetId: asset.id })
  expect(typeof update === 'function' ? update(null) : update).toBeNull()
  const sync = vi.mocked(state.syncStudioPayload).mock.calls[0][0]
  expect(sync(payload)?.novel.coverAssetId).toBe(asset.id)
  expect(sync(undefined)).toBeUndefined()
})

it('uses the same uploaded reference for prompt assistance and original-image generation', async () => {
  const reference = new File(['ref'], 'reference.png', { type:'image/png' })
  image.read.mockResolvedValue('data:image/png;base64,fixture')
  const referenceImageUrl = '/api/uploads/agent-attachments/owner/reference.png'
  api.attach.mockResolvedValue({ url: referenceImageUrl })
  api.prompt.mockResolvedValue({ prompt: 'New prompt informed by the reference' })
  api.images.mockResolvedValue({ images: [asset] })
  const { result } = fixture()

  await act(async () => {
    await result.current.coverImageMutation.mutateAsync({ ...request, reference, draftPrompt: 'Use the blue palette' })
  })

  expect(api.attach).toHaveBeenCalledExactlyOnceWith({ kind: 'image', name: 'reference.png', dataUrl: 'data:image/png;base64,fixture' })
  expect(api.prompt).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ referenceImageUrl }))
  expect(api.images).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ prompt: 'New prompt informed by the reference', referenceImageUrl }))
  expect(api.upload).not.toHaveBeenCalled()
})

it('generates with a large reference and an empty composer with automatic prompt preparation', async () => {
  const reference = new File([new Uint8Array(6 * 1024 * 1024)], 'reference.png', { type: 'image/png' })
  const referenceImageUrl = '/api/uploads/agent-attachments/owner/reference.webp'
  compress.mockResolvedValue('data:image/jpeg;base64,fixture')
  api.attach.mockResolvedValue({ url: referenceImageUrl })
  api.images.mockResolvedValue({ images: [asset] })
  const { result } = fixture()

  await act(async () => { await result.current.coverImageMutation.mutateAsync({ ...request, reference, draftPrompt: '' }) })

  expect(compress).toHaveBeenCalledExactlyOnceWith(reference)
  expect(api.prompt).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ referenceImageUrl }))
  expect(api.images).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ prompt: '专用设计稿', referenceImageUrl }))
  expect(api.upload).not.toHaveBeenCalled()
})

it('leaves the selected cover unchanged when no novel is loaded', async () => {
  const { result, state } = fixture()
  await act(async () => { await expect(result.current.coverSelectMutation.mutateAsync(asset)).rejects.toThrow('作品信息尚未加载完成') })
  expect(api.update).not.toHaveBeenCalled()
  expect(state.setSelectedCoverId).not.toHaveBeenCalled()
})

it.each(['继续生成', '重新生成'])('uses current book data and the previous design for %s', async draftPrompt => {
  api.images.mockResolvedValue({ images: [asset] })
  const currentNovel = { ...novel, summary: '旧渡口失踪案', categoryName: '悬疑', tags: ['推理'], displayTitle: '渡口' }
  const { result } = fixture({ currentNovel, coverForm: buildCoverForm(currentNovel, buildProjectNotes(currentNovel)) })
  await act(async () => { await result.current.coverImageMutation.mutateAsync({ ...request, draftPrompt, previousDesign: '红色船票' }) })
  expect(api.prompt).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    novelTitle: '渡口', genre: '悬疑', summary: '旧渡口失踪案', stylePreference: expect.stringContaining('红色船票'),
  }))
  expect(api.prompt.mock.calls[0][0].stylePreference).not.toContain(draftPrompt)
  expect(api.images).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ prompt: '专用设计稿', count: 2 }))
})

it('stops before image generation on a prompt refusal or a work switch', async () => {
  let active = true
  const { result } = fixture({ isActiveNovel: () => active })
  api.prompt.mockRejectedValueOnce(new Error('refused'))
  await act(async () => { await expect(result.current.coverImageMutation.mutateAsync(request)).rejects.toThrow('refused') })
  api.prompt.mockImplementationOnce(async () => { active = false; return { prompt: 'new' } })
  await act(async () => { await expect(result.current.coverImageMutation.mutateAsync(request)).rejects.toThrow('作品已切换') })
  expect(api.images).not.toHaveBeenCalled()
})

it('uploads a managed cover once, binding both edit stages to that exact source', async () => {
  const url = '/api/uploads/novel-covers/123.png'
  const fetchImage = vi.fn(async () => ({ ok: true, blob: async () => new Blob(['png'], { type: 'image/png' }) }))
  vi.stubGlobal('fetch', fetchImage)
  image.read.mockResolvedValue('data:image/png;base64,fixture')
  api.attach.mockResolvedValue({ url: '/attachment.png' })
  api.images.mockResolvedValue({ images: [asset] })
  const { result } = fixture()
  await act(async () => { await result.current.coverImageMutation.mutateAsync({ ...request, reference: url, editOriginal: true }) })
  expect(fetchImage).toHaveBeenCalledExactlyOnceWith(url, { redirect: 'error' })
  expect(api.attach).toHaveBeenCalledOnce()
  for (const call of [api.prompt, api.images]) expect(call).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ editOriginal: true, referenceImageUrl: '/attachment.png' }))
  expect(api.update).not.toHaveBeenCalled()
})

it('keeps the same ordered reference list for prompt and image generation', async () => {
  const { result } = fixture()
  api.attach.mockResolvedValueOnce({ url: '/a.png' }).mockResolvedValueOnce({ url: '/b.png' })
  api.images.mockResolvedValue({ images: [asset] })
  const reference = ['a', 'b'].map(name => new File([name], name + '.png', { type: 'image/png' }))
  const draftPrompt = '图一参考取景，图二只参考字形'
  await act(async () => { await result.current.coverImageMutation.mutateAsync({ ...request, reference, draftPrompt }) })
  for (const call of [api.prompt, api.images]) expect(call).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    referenceImageUrl: '/a.png', additionalReferenceImageUrls: ['/b.png'],
  }))
  expect(api.prompt.mock.calls[0][0].stylePreference).toContain(draftPrompt)
  expect(api.attach).toHaveBeenCalledTimes(2)
})

it('retains the exact submitted composition after prompt preparation', async () => {
  const { result } = fixture()
  const draftPrompt = '竖版封面构图，上方留白。画面左侧一辆蓝车，右侧一座塔，背景为港口，冷色调，水彩质感。'
  api.prompt.mockResolvedValueOnce({ prompt: '改变了车辆和灯塔的位置' })
  api.images.mockResolvedValueOnce({ images: [asset] })
  await act(async () => { await result.current.coverImageMutation.mutateAsync({ ...request, draftPrompt }) })
  expect(api.images).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ prompt: draftPrompt }))
})

it.each([{ modelTier: 'custom' as const, customModelId: 'author-api' }, { modelTier: 'lite' as const }])('passes the active text selection only to the writer: %o', async modelSelection => {
  api.prompt.mockResolvedValue({ prompt: '海风中的渡口' })
  api.images.mockResolvedValue({ images: [] })
  const { result } = fixture({ modelSelection })
  await act(async () => { await result.current.coverImageMutation.mutateAsync(request) })
  expect(api.prompt).toHaveBeenCalledWith(expect.objectContaining({ modelSelection }))
  expect(api.images).toHaveBeenCalledWith(expect.not.objectContaining({ modelSelection: expect.anything() }))
})

it('does not submit a guessed model while the current selection is unresolved', async () => {
  const { result } = fixture({ modelSelection: undefined })
  await expect(result.current.coverImageMutation.mutateAsync(request)).rejects.toThrow('请先选择模型')
  expect(api.prompt).not.toHaveBeenCalled()
  expect(api.images).not.toHaveBeenCalled()
})


it('retries storage with the exact frozen image request without re-generating the design or buying another image', async () => {
  api.images.mockRejectedValueOnce(new ApiClientError('pending', 503, undefined, 'COVER_STORAGE_PENDING')).mockResolvedValue({ images: [asset] })
  const { result } = fixture()
  await act(async () => { await expect(result.current.coverImageMutation.mutateAsync(request)).rejects.toMatchObject({ code: 'COVER_STORAGE_PENDING' }) })
  await act(async () => { await result.current.coverImageMutation.mutateAsync(request) })
  expect(api.images.mock.calls[1][0]).toEqual(api.images.mock.calls[0][0])
  expect(api.prompt).toHaveBeenCalledOnce()
  await act(async () => { await result.current.coverImageMutation.mutateAsync(request) })
  expect(api.images.mock.calls[2][0].operationId).not.toBe(api.images.mock.calls[0][0].operationId)
})

it('rejoins a pending image after remount with a fresh file object and coalesces concurrent clicks', async () => {
  const first = fixture({ currentNovel: novel })
  const input = () => ({ ...request, reference: new File(['ref'], 'same.png', { type: 'image/png' }) })
  image.read.mockResolvedValue('data:image/png;base64,fixture')
  api.attach.mockResolvedValue({ url: '/frozen.png' })
  api.images.mockRejectedValueOnce(new TypeError('lost response')).mockResolvedValue({ images: [asset] })
  await act(async () => { await expect(first.result.current.coverImageMutation.mutateAsync(input())).rejects.toThrow('lost response') })
  first.unmount()
  const second = fixture({ currentNovel: novel })
  await act(async () => { await second.result.current.coverImageMutation.mutateAsync(input()) })
  expect(api.images.mock.calls[1][0]).toEqual(api.images.mock.calls[0][0])
  expect(api.prompt).toHaveBeenCalledOnce()
  expect(api.attach).toHaveBeenCalledOnce()
  const next = () => second.result.current.coverImageMutation.mutateAsync(request)
  await act(async () => { await Promise.all([next(), next()]) })
  expect(api.images).toHaveBeenCalledTimes(3)
  expect(api.images.mock.calls[2][0].operationId).not.toBe(api.images.mock.calls[0][0].operationId)
})

it('keeps separate designs across A/B/A, changing only the ID after a verified refund', async () => {
  const { result } = fixture({ currentNovel: novel })
  const send = (draftPrompt: string) => result.current.coverImageMutation.mutateAsync({ ...request, draftPrompt })
  api.images.mockRejectedValueOnce(new Error('429')).mockResolvedValue({ images: [asset] })
  await act(async () => { await expect(send('夜桥')).rejects.toThrow('429') })
  await act(async () => { await send('群山') })
  api.status.mockResolvedValueOnce({ state: 'retryable' })
  await act(async () => { await send('夜桥') })
  const [first, second, retry] = api.images.mock.calls.map(call => call[0])
  expect(new Set([first.operationId, second.operationId, retry.operationId]).size).toBe(3)
  expect(retry).toEqual({ ...first, operationId: retry.operationId })
  expect(api.status).toHaveBeenCalledWith('novel', first.operationId)
  expect(api.prompt).toHaveBeenCalledTimes(2)
})

it('looks up a lost response without sending on mount and never reuses another owner’s work', async () => {
  const first = fixture({ currentNovel: novel })
  api.images.mockRejectedValueOnce(new Error('断流')).mockResolvedValue({ images: [asset] })
  await act(async () => { await expect(first.result.current.coverImageMutation.mutateAsync(request)).rejects.toThrow('断流') })
  first.unmount()
  const foreign = fixture({ currentNovel: { ...novel, author: { ...novel.author, id: 'another' } } })
  expect(foreign.result.current.recovery).toBeUndefined()
  expect(api.status).not.toHaveBeenCalled()
  foreign.unmount()
  const restored = fixture({ currentNovel: novel })
  await waitFor(() => expect(restored.result.current.recovery?.id).toBe(api.images.mock.calls[0][0].operationId))
  expect(api.images).toHaveBeenCalledOnce()
  api.recover.mockResolvedValueOnce({ images: [asset] })
  await act(async () => { await restored.result.current.coverImageMutation.mutateAsync({ novelId: novel.id, draftPrompt: '', recovery: restored.result.current.recovery }) })
  expect(api.recover).toHaveBeenCalledWith(novel.id, api.images.mock.calls[0][0].operationId)
  expect(api.images).toHaveBeenCalledOnce()
  expect(api.prompt).toHaveBeenCalledOnce()
})

it('advances beyond refused work and retains the replacement ID if a refunded retry loses its response', async () => {
  const first = fixture({ currentNovel: novel })
  api.images.mockRejectedValue(new Error('lost'))
  for (const draftPrompt of ['方案 A', '方案 B']) {
    await act(async () => { await expect(first.result.current.coverImageMutation.mutateAsync({ novelId: novel.id, draftPrompt })).rejects.toThrow('lost') })
  }
  first.unmount()
  const [a, b] = api.images.mock.calls.map(call => call[0].operationId)
  api.status.mockImplementation(async (_novel, id) => ({ state: id === a ? 'retryable' : id === b ? 'refused' : 'pending' }))
  const restored = fixture({ currentNovel: novel })
  const resume = () => restored.result.current.coverImageMutation.mutateAsync({ novelId: novel.id, draftPrompt: '', recovery: restored.result.current.recovery })
  await waitFor(() => expect(restored.result.current.recovery?.id).toBe(a))
  expect(restored.result.current.recoveryLabel).toBe('按原方案重新生成')
  await act(async () => { await expect(resume()).rejects.toThrow('lost') })
  const retry = api.images.mock.calls[2][0].operationId
  expect(retry).not.toBe(a)
  await waitFor(() => expect(restored.result.current.recovery?.id).toBe(retry))
  api.recover.mockResolvedValueOnce({ images: [asset] })
  await act(async () => { await resume() })
  expect(api.recover).toHaveBeenCalledWith(novel.id, retry)
  expect(api.images).toHaveBeenCalledTimes(3)
  expect(api.prompt).toHaveBeenCalledTimes(2)
})

it.each([
  [{ state: 'prepared', amountMilli: 6000 }, '继续生成（6 Credits）'],
  [{ state: 'prepared', amountMilli: 125 }, '继续生成（0.125 Credits）'],
  [{ state: 'fallback' }, '继续生成（不重复扣费）'],
  [{ state: 'missing' }, '按原方案重新生成'],
] as const)('never upgrades a stale lookup click to generation when the status becomes %o', async (status, label) => {
  const first = fixture({ currentNovel: novel })
  api.images.mockRejectedValueOnce(new Error('lost')).mockResolvedValue({ images: [asset] })
  await act(async () => { await expect(first.result.current.coverImageMutation.mutateAsync(request)).rejects.toThrow('lost') })
  first.unmount()
  const original = api.images.mock.calls[0][0]
  api.status.mockResolvedValueOnce({ state: 'succeeded' }).mockResolvedValue(status)
  const restored = fixture({ currentNovel: novel })
  await waitFor(() => expect(restored.result.current.recoveryLabel).toBe('找回上次候选'))
  const lookup = restored.result.current.recovery
  api.recover.mockRejectedValueOnce(new Error('changed'))
  await act(async () => { await expect(restored.result.current.coverImageMutation.mutateAsync({ ...request, recovery: lookup })).rejects.toThrow('changed') })
  await waitFor(() => expect(restored.result.current.recoveryLabel).toBe(label))
  expect(api.recover).toHaveBeenCalledWith(novel.id, original.operationId)
  expect(api.images).toHaveBeenCalledOnce()
  await act(async () => { await restored.result.current.coverImageMutation.mutateAsync({ ...request, recovery: restored.result.current.recovery }) })
  expect(api.images.mock.calls[1][0]).toEqual(original)
  expect(api.prompt).toHaveBeenCalledOnce()
})
