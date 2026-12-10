import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useRef, type Dispatch, type SetStateAction } from 'react'
import { useToast } from '@/components/ui/toast-context'
import { updateShelfCover } from '@/features/home/local-shelf'
import { FIXED_NOVEL_COVER_SIZE, type CoverAsset, type Novel, type StudioPayload } from '../../../../shared/contracts/index.js'
import { MAX_AGENT_IMAGE_BYTES } from '../../../../shared/contracts/agent-attachments.js'
import { uploadAgentAttachment } from '../agent/agentApi'
import { compressAgentImage } from '../agent/agent-attachments'
import { generateCoverImages, generateCoverPrompt, uploadNovelCover, updateNovelMeta } from '../api'
import { buildFixedNovelCoverDataUrl, readFileAsDataUrl, type NovelCoverCropState } from '../cover-image'
import type { CoverFormState } from '../types'

type CoverActions = {
  activeNovelId: string
  currentNovel: Novel | null
  coverForm: CoverFormState | null
  isActiveNovel: (novelId: string) => boolean
  setCoverForm: Dispatch<SetStateAction<CoverFormState | null>>
  setCoverMessage: Dispatch<SetStateAction<string>>
  setCoverAssets: Dispatch<SetStateAction<CoverAsset[]>>
  setSelectedCoverId: Dispatch<SetStateAction<string | null>>
  setCurrentNovel: Dispatch<SetStateAction<Novel | null>>
  syncStudioPayload: (updater: (current: StudioPayload | undefined) => StudioPayload | undefined) => void
}

type CoverRequest = { novelId: string; reference?: File; draftPrompt: string; prompt?: string }

function prependCovers(incoming: CoverAsset[], previous: CoverAsset[]) {
  const ids = new Set(incoming.map(asset => asset.id))
  return [...incoming, ...previous.filter(asset => !ids.has(asset.id))]
}

/** Cover API mutations and cache propagation, independent from editor/layout orchestration. */
export function useCoverActions({
  activeNovelId, currentNovel, coverForm, isActiveNovel, setCoverForm, setCoverMessage,
  setCoverAssets, setSelectedCoverId, setCurrentNovel, syncStudioPayload,
}: CoverActions) {
  const queryClient = useQueryClient()
  const toast = useToast()
  const uploadedReferences = useRef(new WeakMap<File, string>())

  async function uploadReference(file: File) {
    const existing = uploadedReferences.current.get(file)
    if (existing) return existing
    const dataUrl = await (file.size > MAX_AGENT_IMAGE_BYTES ? compressAgentImage(file) : readFileAsDataUrl(file))
    const attachment = await uploadAgentAttachment({ kind: 'image', name: file.name, dataUrl })
    uploadedReferences.current.set(file, attachment.url)
    return attachment.url
  }

  async function prepareCoverPrompt({ novelId, reference, draftPrompt }: CoverRequest) {
    if (!coverForm) throw new Error('封面参数尚未准备完成')
    const form = coverForm
    const referenceImageUrl = reference ? await uploadReference(reference) : undefined
    return generateCoverPrompt({
      novelId,
      novelTitle: form.novelTitle.trim(),
      summary: form.summary.trim() || '暂无简介',
      genre: form.genre.trim() || '小说',
      protagonist: form.protagonist.trim() || undefined,
      stylePreference: [form.stylePreference.trim(), draftPrompt.trim()].filter(Boolean).join('\n') || undefined,
      ...(referenceImageUrl ? { referenceImageUrl } : {}),
    })
  }

  function onUpdatedCover(novel: Novel, asset: CoverAsset) {
    updateShelfCover(novel.id, asset.imageUrl)
    void queryClient.invalidateQueries({ queryKey: ['novel-detail', novel.id] })
    void queryClient.invalidateQueries({ queryKey: ['studio', 'my-novels'] })
    void queryClient.invalidateQueries({ queryKey: ['community', 'me'] })
    void queryClient.invalidateQueries({ queryKey: ['home'] })
    if (!isActiveNovel(novel.id)) {
      void queryClient.invalidateQueries({ queryKey: ['studio', novel.id] })
      return
    }
    const fields = { coverUrl: asset.imageUrl, coverAssetId: asset.id, coverPrompt: novel.coverPrompt }
    setCoverAssets(previous => prependCovers([asset], previous))
    setSelectedCoverId(asset.id)
    setCurrentNovel(previous => previous?.id === novel.id ? { ...previous, ...fields } : previous)
    syncStudioPayload(previous => previous?.novel.id === novel.id ? {
      ...previous, novel: { ...previous.novel, ...fields }, coverAssets: prependCovers([asset], previous.coverAssets),
    } : previous)
  }

  const coverPromptMutation = useMutation({
    mutationKey: ['studio', 'cover-prompt', activeNovelId],
    mutationFn: prepareCoverPrompt,
    onMutate: () => setCoverMessage(''),
    onSuccess: (result, request) => {
      if (!isActiveNovel(request.novelId)) return
      setCoverForm(previous => previous && previous.prompt === request.draftPrompt
        ? { ...previous, prompt: result.prompt, negativePrompt: result.negativePrompt ?? previous.negativePrompt }
        : previous)
      setCoverMessage('提示词已生成，可继续调整。')
    },
    onError: (error, request) => {
      if (isActiveNovel(request.novelId)) setCoverMessage(error.message)
    },
  })

  const coverImageMutation = useMutation({
    mutationKey: ['studio', 'cover-image', activeNovelId],
    mutationFn: async (request: CoverRequest) => {
      const form = coverForm
      const draft = (request.prompt ?? request.draftPrompt).trim()
      if (!form || (!draft && !request.reference)) throw new Error('请先生成或补充封面提示词。')
      const referenceImageUrl = request.reference ? await uploadReference(request.reference) : undefined
      const prompt = draft || [
        `借鉴参考图设计《${form.novelTitle.trim()}》的 3:4 竖版小说封面，画面中使用当前作品的书名。`,
        form.genre.trim(),
        form.summary.trim(),
      ].filter(Boolean).join('\n')
      return generateCoverImages({
        prompt,
        size: FIXED_NOVEL_COVER_SIZE,
        count: form.count,
        novelId: request.novelId,
        ...(referenceImageUrl ? { referenceImageUrl } : {}),
        ...(form.negativePrompt.trim() ? { negativePrompt: form.negativePrompt.trim() } : {}),
      })
    },
    onMutate: () => setCoverMessage(''),
    onSuccess: ({ images }, request) => {
      if (!isActiveNovel(request.novelId)) {
        void queryClient.invalidateQueries({ queryKey: ['studio', request.novelId] })
        return
      }
      setCoverAssets(previous => prependCovers(images, previous))
      setSelectedCoverId(images[0]?.id ?? null)
      syncStudioPayload(previous => previous?.novel.id === request.novelId
        ? { ...previous, coverAssets: prependCovers(images, previous.coverAssets) }
        : previous)
    },
    onError: (error, request) => {
      if (isActiveNovel(request.novelId)) setCoverMessage(error.message)
    },
  })

  const coverUploadMutation = useMutation({
    mutationKey: ['studio', 'cover-upload', activeNovelId],
    mutationFn: async ({ novelId, file, crop }: { novelId: string; file: File; crop?: NovelCoverCropState }) => {
      const coverDataUrl = await buildFixedNovelCoverDataUrl(file, crop)
      return uploadNovelCover(novelId, { coverDataUrl })
    },
    onMutate: () => setCoverMessage(''),
    onSuccess: ({ novel, asset }) => {
      onUpdatedCover(novel, asset)
      if (isActiveNovel(novel.id)) setCoverMessage('这张图片已应用为作品封面。')
    },
    onError: (error, { novelId }) => {
      if (!isActiveNovel(novelId)) return
      setCoverMessage(error.message)
      toast.error(error.message)
    },
  })

  const coverSelectMutation = useMutation({
    mutationKey: ['studio', 'cover-apply', activeNovelId],
    mutationFn: async (asset: CoverAsset) => {
      if (!currentNovel || currentNovel.id !== activeNovelId) throw new Error('作品信息尚未加载完成')
      return updateNovelMeta(activeNovelId, {
        coverAssetId: asset.id,
        coverPrompt: asset.prompt ?? currentNovel.coverPrompt,
      })
    },
    onMutate: () => setCoverMessage(''),
    onSuccess: (novel, asset) => {
      onUpdatedCover(novel, asset)
      if (isActiveNovel(novel.id)) setCoverMessage('作品封面已更新。')
    },
    onError: error => setCoverMessage(error.message),
  })

  return { coverPromptMutation, coverImageMutation, coverUploadMutation, coverSelectMutation }
}
