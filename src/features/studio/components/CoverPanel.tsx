import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowUp, Check, ChevronDown, ChevronLeft, Clock3, Download, Ellipsis, FileText, LoaderCircle, LockKeyhole, Pencil, Plus, RefreshCw, Settings2, Upload, X } from 'lucide-react'
import { useEffect, useId, useLayoutEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react'

import { requestJson } from '@/app/api-client'
import { nextModelPriceRefreshAt, useModelPriceRefresh } from '@/app/live-configuration'
import { messageEnter } from '@/lib/message-enter'
import { useNativeSystemSurface } from '@/lib/useNativeSystemSurface'
import { cn } from '@/lib/utils'
import type { GetAiConfigResponse } from '../../../../shared/contracts/api'
import { FIXED_NOVEL_COVER_HEIGHT, FIXED_NOVEL_COVER_WIDTH, type CoverAsset } from '../../../../shared/contracts/index.js'
import { formatModelPrice } from '../../../../shared/model-price-format'
import { validateNovelCoverFile } from '../cover-image'
import type { CoverFormState } from '../types'
import { isCoverApplicationRequest, isCoverFollowUp, suggestsCoverEdit, workshopTarget } from '../lib/cover-workshop'
import ImageLightbox from './ImageLightbox'
import { useDialogFocusTrap } from './use-dialog-focus-trap'
import './cover-workshop.css'

type CoverPanelProps = {
  coverForm: CoverFormState
  coverAssets: CoverAsset[]
  selectedCover: CoverAsset | null
  currentCoverId?: string | null
  currentCoverUrl?: string | null
  currentCoverPrompt?: string | null
  promptHistoryKey: string
  lastGeneratedPrompt?: string
  onRecoverImage?: () => void
  recoveryLabel?: string
  coverMessage: string
  generatingPrompt: boolean
  generatingImage: boolean
  recoveringImage?: boolean
  generationStartedAt?: number
  selectingCover: boolean
  uploadingCover: boolean
  formatDateTime: (value?: string | null) => string
  onChange: Dispatch<SetStateAction<CoverFormState | null>>
  onClearStatus: () => void
  onApplyLocal: (file: File) => Promise<boolean>
  onGenerateImages: (reference?: File | string | (File | string)[], previousDesign?: string, editOriginal?: boolean) => Promise<boolean>
  onSelectAsset: (assetId: string) => void
  onApplyAsset: (asset: CoverAsset) => void
  onDownloadAsset: (asset: Pick<CoverAsset, 'imageUrl' | 'createdAt'>) => void
  onClose: () => void
  modal?: boolean
}

type DetailView = 'covers' | 'prompts' | 'settings'
const imageConfigKey = ['ai', 'public-config'] as const
const detailTitles = { covers: '历史封面', prompts: '历史提示词', settings: '图片生成设置' }

function useLocalImageUrl(file: File | null) {
  const [preview, setPreview] = useState<{ file: File; url: string } | null>(null)
  useEffect(() => {
    if (!file) {
      setPreview(null)
      return
    }
    const url = URL.createObjectURL(file)
    setPreview({ file, url })
    return () => URL.revokeObjectURL(url)
  }, [file])
  return preview?.file === file ? preview.url : ''
}

function ReferenceThumb({ source, index, multiple, onOpen }: {
  source: File | string; index: number; multiple: boolean; onOpen: (url: string) => void
}) {
  const local = useLocalImageUrl(typeof source === 'string' ? null : source)
  const url = typeof source === 'string' ? source : local
  const label = typeof source === 'string' ? '查看封面原图' : '查看参考图片 ' + source.name
  return url ? <button type="button" className="cover-workshop-attachment-preview" aria-label={multiple ? '查看图' + (index + 1) : label}
    onClick={() => onOpen(url)}>
    <img src={url} alt="封面参考图" />
    {multiple && <span>图{index + 1}</span>}
  </button> : null
}

function usePromptHistory(key: string, generatedPrompt?: string) {
  const [entries, setEntries] = useState<string[]>(() => {
    try {
      const saved: unknown = JSON.parse(localStorage.getItem(key) ?? '[]')
      return Array.isArray(saved) ? saved.filter((value): value is string => typeof value === 'string') : []
    } catch {
      return []
    }
  })
  useEffect(() => {
    if (!generatedPrompt) return
    const saved = [generatedPrompt, ...entries.filter(prompt => prompt !== generatedPrompt)]
    if (entries[0] === generatedPrompt) return
    setEntries(saved)
    try { localStorage.setItem(key, JSON.stringify(saved)) } catch { /* History remains available in this session. */ }
  }, [entries, generatedPrompt, key])
  return entries
}

function CoverGeneration({ startedAt }: { startedAt: number }) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 850)
    return () => window.clearInterval(timer)
  }, [])
  const elapsed = Math.max(0, now - startedAt)
  const progress = Math.round(4 + 93 * (1 - Math.exp(-elapsed / 35_000)))

  return (
    <section className="cover-workshop-progress" aria-label="正在生成封面">
      <h3>正在生成封面</h3>
      <div className="cover-workshop-dots" role="progressbar" aria-label="封面生成进度" aria-valuenow={progress} aria-valuemin={0} aria-valuemax={100}>
        <div className="cover-workshop-lit-dots" aria-hidden="true">
          <div className="cover-workshop-dot-wave" />
          <div className="cover-workshop-dot-wave cover-workshop-dot-wave-late" />
        </div>
        <output aria-hidden="true">{progress}%</output>
      </div>
    </section>
  )
}

export default function CoverPanel({
  coverForm, coverAssets, selectedCover, currentCoverId, currentCoverUrl, currentCoverPrompt, promptHistoryKey, lastGeneratedPrompt, coverMessage, onRecoverImage, recoveryLabel,
  generatingPrompt, generatingImage, recoveringImage, generationStartedAt, selectingCover, uploadingCover, formatDateTime,
  onChange, onClearStatus, onApplyLocal, onGenerateImages, onSelectAsset, onApplyAsset, onDownloadAsset, onClose, modal = false,
}: CoverPanelProps) {
  const client = useQueryClient()
  const imageConfig = useQuery({
    queryKey: imageConfigKey,
    queryFn: ({ signal }) => requestJson<GetAiConfigResponse['data']>('/api/ai/config', { signal }),
    staleTime: 20_000,
    refetchOnWindowFocus: true,
    refetchInterval: 60_000,
  })
  const imageModel = imageConfig.data?.imageModel
  useModelPriceRefresh(client, imageConfigKey, imageModel ? nextModelPriceRefreshAt([imageModel], imageConfig.dataUpdatedAt) : undefined)

  const panelRef = useRef<HTMLElement>(null)
  const systemSurfaceRef = useNativeSystemSurface<HTMLElement>()
  const localInput = useRef<HTMLInputElement>(null)
  const referenceInput = useRef<HTMLInputElement>(null)
  const promptInput = useRef<HTMLTextAreaElement>(null)
  const enter = messageEnter()
  const titleId = useId()
  const menuTrigger = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const detailsBack = useRef<HTMLButtonElement>(null)
  const detailsTrigger = useRef<HTMLButtonElement | null>(null)
  const localPreview = useRef<HTMLButtonElement>(null)
  const [menu, setMenu] = useState(false)
  const [details, setDetails] = useState<DetailView | null>(null)
  const [expandedImage, setExpandedImage] = useState<{ url: string; alt: string; filename?: string } | null>(null)
  const [localImage, setLocalImage] = useState<File | null>(null)
  const [sources, setSources] = useState<(File | string)[]>([])
  const [sourceMode, setSourceMode] = useState<'edit' | 'reference' | 'new' | null>(null)
  const [countsOpen, setCountsOpen] = useState(false)
  const countTrigger = useRef<HTMLButtonElement>(null)
  const sending = useRef(false)
  const [localError, setLocalError] = useState('')
  const localUrl = useLocalImageUrl(localImage)
  const recentPrompts = usePromptHistory(promptHistoryKey, lastGeneratedPrompt)
  const prompts = [...new Set([...recentPrompts, ...coverAssets.map(asset => asset.prompt), currentCoverPrompt].filter((prompt): prompt is string => Boolean(prompt?.trim())))]

  const cover = selectedCover ?? coverAssets.find(asset => asset.id === currentCoverId) ?? coverAssets[0] ?? null
  const displayedUrl = cover?.imageUrl ?? currentCoverUrl
  const applied = cover ? cover.id === currentCoverId : Boolean(displayedUrl)
  const busy = generatingPrompt || generatingImage || recoveringImage || selectingCover || uploadingCover
  const draft = coverForm.prompt.trim()
  const applicationRequest = sourceMode === null && coverForm.prompt !== lastGeneratedPrompt && isCoverApplicationRequest(draft)
  const editOriginal = sourceMode === 'edit' || (sourceMode === null && Boolean(sources.length || displayedUrl) && suggestsCoverEdit(draft))
  const needsSource = editOriginal || sourceMode === 'reference'
  const savedSource = needsSource && !sources.length
    ? workshopTarget(draft, coverAssets, coverAssets.find(asset => asset.id === currentCoverId)?.imageUrl ?? currentCoverUrl) : undefined
  const sourceUrl = savedSource === undefined ? displayedUrl : savedSource
  const originals = sources.length ? sources : needsSource && sourceUrl ? [sourceUrl] : []
  const multiple = originals.length > 1
  const reference = originals[0] instanceof File ? originals[0] : null
  const canGenerate = !busy && !imageModel?.planRestricted && imageModel?.available !== false
  const canSend = applicationRequest ? !busy : canGenerate && (!editOriginal || Boolean(draft))
  const action = applicationRequest ? '应用封面' : '发送'
  const bookTitle = coverForm.novelTitle.trim() || '未命名作品'

  function closeMenu() {
    setMenu(false)
    menuTrigger.current?.focus({ preventScroll: true })
  }

  function cancelLocal() {
    setLocalImage(null)
    setLocalError('')
    onClearStatus()
    menuTrigger.current?.focus({ preventScroll: true })
  }

  const dismiss = () => {
    if (expandedImage) setExpandedImage(null)
    else if (countsOpen) {
      setCountsOpen(false)
      countTrigger.current?.focus()
    } else if (menu) closeMenu()
    else if (details) {
      setDetails(null)
      const trigger = detailsTrigger.current?.isConnected ? detailsTrigger.current : menuTrigger.current
      trigger?.focus({ preventScroll: true })
    } else if (localImage && !uploadingCover) cancelLocal()
    else onClose()
  }
  useDialogFocusTrap({ panel: panelRef, open: modal, onClose: dismiss })
  useLayoutEffect(() => {
    if (menu) menuRef.current?.querySelector('button')?.focus({ preventScroll: true })
  }, [menu])
  useLayoutEffect(() => {
    if (details) detailsBack.current?.focus()
  }, [details])
  useLayoutEffect(() => {
    if (localUrl) localPreview.current?.focus()
  }, [localUrl])

  function choose(files: File[], asReference: boolean) {
    if (!files.length || busy) return
    try {
      const previous = sources.length || sourceMode === 'edit' || sourceMode === 'reference' ? originals : []
      if (asReference && previous.length + files.length > 4) throw new Error('最多添加 4 张参考图，请减少图片后再试。')
      files.forEach(file => validateNovelCoverFile(file))
      setLocalError('')
      onClearStatus()
      if (asReference) {
        if (!previous.length) setSourceMode(null)
        setSources([...previous, ...files])
      } else {
        setDetails(null)
        setLocalImage(files[0])
      }
    } catch (error) {
      setLocalError(error instanceof Error ? error.message : '读取封面图片失败。')
    }
  }

  async function applyLocal(file: File, fromComposer = false) {
    setLocalError('')
    if (await onApplyLocal(file)) {
      if (fromComposer) {
        setSources(current => current[0] === file ? [] : current)
        setSourceMode(null)
        onChange(current => current?.prompt === coverForm.prompt ? { ...current, prompt: '' } : current)
      } else {
        setLocalImage(current => current === file ? null : current)
      }
    }
  }

  function clearSource() {
    setSources([])
    setSourceMode('new')
    setLocalError('')
    onClearStatus()
  }

  async function send(regenerate = false) {
    if (sending.current || busy) return
    setLocalError('')
    setDetails(null)
    setLocalImage(null)
    setCountsOpen(false)
    if (applicationRequest && !regenerate) {
      if (multiple) setLocalError('请只保留一张要设为封面的图片。')
      else if (reference) void applyLocal(reference, true)
      else if (cover && !applied) onApplyAsset(cover)
      else setLocalError('请先添加要设为封面的图片。')
      return
    }
    if (sources.length && Array.from(draft.matchAll(/图\s*([一二两三四五六七八九]|\d+)|第\s*([一二两三四五六七八九]|\d+)\s*张(?:参考)?图/gu))
      .some(([, a, b]) => (Number(a ?? b) || '一二三四五六七八九'.indexOf((a ?? b).replace('两', '二')) + 1) > sources.length)) {
      setLocalError('找不到指定的参考图，请核对图号。')
      return
    }
    if (needsSource && !originals.length) {
      setLocalError(savedSource === null ? '找不到指定的封面，请重新选择。' : '请用＋添加要修改的原图。')
      return
    }
    sending.current = true
    try {
      const followUp = regenerate || isCoverFollowUp(draft)
      const previousDesign = followUp && !editOriginal ? cover?.prompt || (applied ? currentCoverPrompt : null) : null
      const success = await onGenerateImages(multiple ? originals : originals[0], previousDesign ?? undefined, editOriginal)
      if (success) {
        setSources([])
        setSourceMode(null)
      }
    } finally {
      sending.current = false
    }
  }

  const showDetails = (view: DetailView, trigger = menuTrigger.current) => {
    detailsTrigger.current = trigger
    setMenu(false)
    setDetails(view)
  }
  const chooseFile = (asReference: boolean) => {
    if (menu) closeMenu()
    const input = asReference ? referenceInput : localInput
    input.current?.click()
  }
  const modelDescription = imageModel ? <CoverModelDetails model={imageModel} /> : imageConfig.isError ? <p>图片价格暂不可用。</p> : null

  const panel = (
    <section
      ref={panelRef}
      data-studio-motion-panel={modal || undefined}
      onKeyDown={event => {
        if (!modal && event.key === 'Escape' && !event.nativeEvent.isComposing && event.keyCode !== 229) {
          event.preventDefault()
          event.stopPropagation()
          dismiss()
        }
      }}
      role={modal ? 'dialog' : undefined}
      aria-modal={modal || undefined}
      aria-labelledby={modal ? titleId : undefined}
      tabIndex={modal ? -1 : undefined}
      className={cn(
        'cover-workshop relative flex min-h-0 min-w-0 flex-col overflow-hidden text-[var(--text-primary)] outline-none',
        modal
          ? 'cover-workshop-desktop h-[min(48rem,calc(100dvh-3rem))] w-full max-w-[60rem] rounded-2xl border border-[var(--border-subtle)] shadow-[var(--shadow-modal)]'
          : 'cover-workshop-mobile flex-1',
      )}
    >
      <header ref={modal ? undefined : systemSurfaceRef} className="cover-workshop-header">
        {!modal && <button type="button" className="cover-workshop-icon" aria-label={details || localImage ? '返回封面工坊' : '返回创作区'} onClick={dismiss}><ChevronLeft /></button>}
        {modal ? <h2 id={titleId}>封面工坊</h2> : <h1 id={titleId}>封面工坊</h1>}
        <div className="cover-workshop-header-actions" onBlur={event => {
          if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setMenu(false)
        }}>
          {modal && <button type="button" className="cover-workshop-icon cover-workshop-close" aria-label="关闭封面工坊" onClick={onClose}><X /></button>}
          <button type="button" ref={menuTrigger} className="cover-workshop-icon" aria-label="封面工坊更多操作" aria-expanded={menu}
            onClick={() => setMenu(!menu)} onKeyDown={event => {
              if (event.key === 'ArrowDown') { event.preventDefault(); setMenu(true) }
            }}><Ellipsis /></button>
          {menu && <div className="cover-workshop-menu" ref={menuRef} role="group" aria-label="封面工具" onKeyDown={event => {
            if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
            event.preventDefault()
            const buttons = Array.from(event.currentTarget.querySelectorAll('button'))
            const index = buttons.indexOf(event.target as HTMLButtonElement)
            buttons[(index + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length]?.focus()
          }}>
            <button type="button" onClick={() => showDetails('covers')}><Clock3 />查看历史封面</button>
            <button type="button" onClick={() => showDetails('prompts')}><FileText />查看历史提示词</button>
            <button type="button" onClick={() => chooseFile(false)}><Upload />上传本地封面</button>
            <button type="button" onClick={() => showDetails('settings')}><Settings2 />图片生成设置</button>
          </div>}
        </div>
      </header>

      <input ref={localInput} type="file" accept="image/png,image/jpeg,image/webp" aria-label="选择封面图片" hidden onChange={event => {
        choose(Array.from(event.currentTarget.files ?? []), false)
        event.currentTarget.value = ''
      }} />
      <input ref={referenceInput} multiple type="file" accept="image/png,image/jpeg,image/webp" aria-label="选择封面参考图片" hidden onChange={event => {
        choose(Array.from(event.currentTarget.files ?? []), true)
        event.currentTarget.value = ''
      }} />

      <div className="cover-workshop-main" onClick={() => { if (menu) setMenu(false) }}>
        {details ? <section className="cover-workshop-details" aria-label={detailTitles[details]}>
          <div className="cover-workshop-detail-title">
            <button type="button" ref={detailsBack} className="cover-workshop-icon" aria-label="关闭封面工坊详情" onClick={dismiss}><ChevronLeft /></button>
            <h3>{detailTitles[details]}</h3>
          </div>
          {details === 'covers' && (coverAssets.length ? <ul className="cover-workshop-history-covers">
            {coverAssets.map(asset => <li key={asset.id}>
              <button type="button" aria-label={'查看历史封面 ' + formatDateTime(asset.createdAt)} className="cover-workshop-history-card" onClick={() => {
                setLocalImage(null)
                onSelectAsset(asset.id)
                dismiss()
              }}>
                <img src={asset.imageUrl} alt="历史封面" loading="lazy" />
                <span>{asset.id === currentCoverId ? '已应用' : formatDateTime(asset.createdAt)}</span>
              </button>
            </li>)}
          </ul> : <p className="cover-workshop-muted">暂无历史封面</p>)}
          {details === 'prompts' && (prompts.length ? <ul className="cover-workshop-history-prompts">
            {prompts.map(prompt => <li key={prompt}>
              <p>{prompt}</p>
              <button type="button" className="cover-workshop-pill" onClick={() => {
                onChange({ ...coverForm, prompt })
                setDetails(null)
                setLocalImage(null)
                promptInput.current?.focus()
              }}>使用此提示词</button>
            </li>)}
          </ul> : <p className="cover-workshop-muted">暂无历史提示词</p>)}
          {details === 'settings' && <div className="cover-workshop-settings">
            <label>
              不想要的元素（可选）
              <textarea value={coverForm.negativePrompt} onChange={event => onChange({ ...coverForm, negativePrompt: event.target.value })} placeholder="例如：杂乱、模糊、过曝" rows={3} />
            </label>
            <p>封面尺寸 {FIXED_NOVEL_COVER_WIDTH} × {FIXED_NOVEL_COVER_HEIGHT} px</p>
            {modelDescription}
          </div>}
        </section> : <div className="cover-workshop-stage">
          {generatingImage ? <CoverGeneration startedAt={generationStartedAt ?? Date.now()} /> :
            recoveringImage ? <section className="cover-workshop-prompting" role="status">
              <span><i />正在查询原生成结果</span>
            </section> :
            generatingPrompt ? <section className="cover-workshop-prompting" role="status">
              <span><i />正在构思封面</span>
              {coverForm.prompt.trim() && <p>{coverForm.prompt}</p>}
            </section> :
            localImage && localUrl ? <section className="cover-workshop-local cover-workshop-result">
              <h3>本地封面预览</h3>
              <button type="button" ref={localPreview} className="cover-workshop-art" aria-label="放大本地封面" onClick={() => setExpandedImage({ url: localUrl, alt: '封面预览', filename: localImage.name })}>
                <img src={localUrl} alt="本地封面预览" />
              </button>
              <div className="cover-workshop-result-actions">
                <button type="button" className="cover-workshop-action" disabled={uploadingCover} onClick={cancelLocal}>取消</button>
                <button type="button" className="cover-workshop-action" disabled={uploadingCover} onClick={() => chooseFile(false)}><RefreshCw />重新选择</button>
                <button type="button" className="cover-workshop-pill cover-workshop-primary" disabled={busy} onClick={() => void applyLocal(localImage)}>
                  {uploadingCover ? '正在应用' : '使用此封面'}
                </button>
              </div>
            </section> :
            displayedUrl ? <section className="cover-workshop-showcase">
              <div className="cover-workshop-result">
                <h3 className="cover-workshop-mobile-result-title">{applied ? '当前封面' : '封面候选'} {applied && <small><Check />已应用</small>}</h3>
                <button type="button" className="cover-workshop-art" aria-label="放大查看这张封面" onClick={() => setExpandedImage({ url: displayedUrl, alt: '封面预览', filename: '作品封面.jpg' })}>
                  <img src={displayedUrl} alt={applied ? '当前作品封面' : '封面候选图'} />
                  <span className="cover-workshop-art-label">{applied ? '当前封面' : '封面候选'}</span>
                  {applied && <span className="cover-workshop-art-applied"><Check />已应用</span>}
                </button>
                <div className="cover-workshop-result-actions">
                  <button type="button" className="cover-workshop-action" aria-label="下载封面" onClick={() => onDownloadAsset(cover ?? { imageUrl: displayedUrl, createdAt: '' })}><Download />下载</button>
                  <button type="button" className="cover-workshop-action" disabled={busy} onClick={() => {
                    clearSource()
                    setSources([displayedUrl])
                    setSourceMode('edit')
                    promptInput.current?.focus()
                  }}><Pencil />修改</button>
                  <button type="button" className="cover-workshop-action" disabled={!canGenerate} onClick={() => {
                    if (editOriginal && !draft) promptInput.current?.focus()
                    else void send(true)
                  }}><RefreshCw />重新生成</button>
                  {cover && !applied && <button type="button" className={cn('cover-workshop-pill', !applicationRequest && 'cover-workshop-primary')} disabled={busy} onClick={() => onApplyAsset(cover)}>
                    {selectingCover ? '正在应用' : '使用此封面'}
                  </button>}
                </div>
              </div>
              {coverAssets.length > 1 && <div className="cover-workshop-thumbnails" aria-label="封面候选">
                {coverAssets.map((asset, index) => <button key={asset.id} type="button" aria-label={'查看候选封面 ' + (index + 1)} aria-pressed={asset.id === cover?.id} onClick={() => onSelectAsset(asset.id)}>
                  <img src={asset.imageUrl} alt="" loading="lazy" />
                </button>)}
              </div>}
            </section> : <button type="button" className="cover-workshop-empty" aria-label="本地上传封面" onClick={() => chooseFile(false)}>
              <span className="cover-workshop-book" title={bookTitle}>
                <span className="cover-workshop-book-title">{bookTitle}</span>
                <svg aria-hidden="true" viewBox="0 0 240 132" fill="currentColor">
                  <circle cx="167" cy="41" r="20" opacity=".18" />
                  <path opacity=".11" d="M0 43 31 57 62 46 90 61 106 55 136 69 187 45 209 55 240 40V132H0Z" />
                  <path opacity=".15" d="M0 87Q41 78 64 67T110 68Q159 88 182 76T240 57V132H0Z" />
                  <path opacity=".22" d="M0 60Q23 67 56 86T116 96Q174 78 206 92L240 105V132H0Z" />
                  <path opacity=".29" d="M0 114Q32 99 79 109T158 104Q201 78 240 74V132H0Z" />
                  <path d="M84 41q5-1 8 3 1-4 6-6m3-7q3 0 5 2 1-3 4-4" fill="none" stroke="currentColor" strokeLinecap="round" opacity=".6" />
                </svg>
              </span>
              <span className="cover-workshop-action"><Upload />本地上传封面</span>
            </button>}
        </div>}
      </div>

      <footer className="cover-workshop-footer">
        {onRecoverImage && !busy && <button className="cover-workshop-status" type="button" onClick={onRecoverImage}>{recoveryLabel}</button>}
        {(localError || coverMessage) && !generatingPrompt && !generatingImage && <p className="cover-workshop-status" role="status">{localError || coverMessage}</p>}
        <form hidden={Boolean(localImage && !details)} className="cover-workshop-composer agent-composer-glass" onSubmit={event => { event.preventDefault(); if (canSend) void send() }}
          onPaste={event => {
            const files = Array.from(event.clipboardData.files).filter(item => item.type.startsWith('image/'))
            if (files.length && !busy) {
              if (!event.clipboardData.getData('text/plain')) event.preventDefault()
              choose(files, true)
            }
          }}
          onDragOver={event => { if (event.dataTransfer.types.includes('Files')) event.preventDefault() }}
          onDrop={event => {
            const files = Array.from(event.dataTransfer.files)
            if (files.length) { event.preventDefault(); choose(files, true) }
          }}>
          {originals.length > 0 && <div className={cn('cover-workshop-attachment', multiple && 'cover-workshop-multiple')}>
            <div className="cover-workshop-references">
              {originals.map((source, index) => <div key={index} className="cover-workshop-reference">
                <ReferenceThumb source={source} index={index} multiple={multiple}
                  onOpen={url => setExpandedImage({ url, alt: '参考图片' })} />
                {multiple && <button type="button" className="cover-workshop-remove" disabled={busy} aria-label={'移除图' + (index + 1)}
                  onClick={() => {
                    setSources(originals.filter((_, i) => i !== index))
                    if (index === 0) setSourceMode('reference')
                    setLocalError(draft ? '图片已重新编号，请核对描述中的图号。' : '')
                  }}><X /></button>}
              </div>)}
            </div>
            {applicationRequest ? <span>{multiple ? '请只保留一张' : reference?.name ?? '当前图片'}</span> :
              <div className="cover-workshop-source" role="group" aria-label="图片用途">
                <button type="button" disabled={busy} aria-pressed={!editOriginal} onClick={() => { setSources(originals); setSourceMode('reference') }}>{multiple ? '多图参考' : '参考风格'}</button>
                <button type="button" disabled={busy} aria-pressed={editOriginal} onClick={() => { setSources(originals); setSourceMode('edit') }}>{multiple ? '修改图1' : '修改原图'}</button>
              </div>}
            {!multiple && <button type="button" className="cover-workshop-icon" aria-label="移除参考图片" disabled={busy} onClick={clearSource}><X /></button>}
          </div>}
          <textarea ref={promptInput} enterKeyHint={enter.mobile ? 'enter' : undefined} value={coverForm.prompt} rows={2} aria-label="封面描述" maxLength={2000}
            disabled={busy} placeholder={multiple ? (editOriginal ? '例如，保留图1的画面，书名换成图2的字形…' : '例如，图1参考构图，图2参考字形…') : editOriginal ? '描述要修改的地方，其他部分尽量保留…' : '描述你想要的封面，留空按作品资料设计…'}
            onChange={event => {
              if (!event.target.value && !reference && sourceMode === 'new') setSourceMode(null)
              setLocalError('')
              onChange({ ...coverForm, prompt: event.target.value })
            }}
            onKeyDown={event => {
              if (modal && enter.sends(event.nativeEvent) && draft && canSend) {
                event.preventDefault()
                void send()
              }
            }} />
          <div className="cover-workshop-composer-actions">
            <button type="button" className="cover-workshop-icon" aria-label="添加参考图片" title="添加图片" disabled={busy} onClick={() => chooseFile(true)}>
              <Plus />
            </button>
            <div className="cover-workshop-tools" onBlur={event => {
              if (!event.currentTarget.contains(event.relatedTarget)) setCountsOpen(false)
            }}>
              {!applicationRequest && (imageModel?.planRestricted || imageModel?.available === false
                ? <button type="button" className="cover-workshop-action" onClick={event => showDetails('settings', event.currentTarget)}>
                  <LockKeyhole />{imageModel.planRestricted ? '当前套餐不可用' : '生图暂不可用'}
                </button>
                : <>
                  <button type="button" className="cover-workshop-action cover-workshop-quantity" ref={countTrigger}
                    aria-label={'候选数量，' + coverForm.count + ' 张'} aria-expanded={countsOpen} disabled={busy}
                    onClick={() => setCountsOpen(!countsOpen)}>
                    {coverForm.count} 张<ChevronDown />
                  </button>
                  {countsOpen && <div className="cover-workshop-menu cover-workshop-quantities" role="group" aria-label="生成张数">
                    {[1, 2, 3, 4].map(count => <button type="button" key={count} aria-pressed={coverForm.count === count} onClick={() => {
                      onChange({ ...coverForm, count })
                      setCountsOpen(false)
                      countTrigger.current?.focus()
                    }}>{count} 张{coverForm.count === count && <Check />}</button>)}
                  </div>}
                </>)}
            </div>
            <button type="submit" className="cover-workshop-send" aria-label={busy ? '正在处理封面' : action} title={action} disabled={!canSend}>
              {busy ? <LoaderCircle className="motion-safe:animate-spin" /> : applicationRequest ? <Check /> : <ArrowUp />}
            </button>
          </div>
        </form>
      </footer>

      {expandedImage && <ImageLightbox src={expandedImage.url} alt={expandedImage.alt} downloadName={expandedImage.filename} trapFocus onClose={() => setExpandedImage(null)} />}
    </section>
  )

  return modal ? (
    <div className="studio-tool-overlay fixed inset-0 z-[90] grid place-items-center bg-black/35 p-3 lg:p-6" onClick={event => { if (event.target === event.currentTarget) onClose() }}>
      {panel}
    </div>
  ) : panel
}

function CoverModelDetails({ model }: { model: NonNullable<GetAiConfigResponse['data']['imageModel']> }) {
  return (
    <details className="cover-workshop-model">
      <summary>{model.label}{model.membershipOnly ? ' · 仅限会员' : ''}{model.activity?.name ? ' · ' + model.activity.name : ''}</summary>
      <div>
        <p>{model.publicDescription}</p>
        {model.publicFeatures.map((feature, index) => <p key={index}>{feature}</p>)}
        <p className="flex items-center gap-1">当前消耗倍率 {formatModelPrice(model.multiplier)}x
          {model.planRestricted && <LockKeyhole role="img" aria-label="当前套餐不可用" className="h-3 w-3" />}
        </p>
        {model.activity && <>
          <p>活动时区 {model.activity.timezone} · 当前 {model.activity.name ?? '无活动'}</p>
          {model.activity.rules.map((rule, index) => (
            <p key={rule.name + index}>
              {rule.name} · {rule.enabled ? '启用' : '停用'} · {rule.startDate ?? '不限开始'} 至 {rule.endDate ? rule.endDate + '（不含）' : '不限结束'} · 周{rule.weekdays.map(day => ['日', '一', '二', '三', '四', '五', '六'][day]).join('、')} · {rule.allDay ? '全天' : rule.startTime + '–' + rule.endTime + (rule.endTime < rule.startTime ? '（跨夜）' : '')} · {formatModelPrice(rule.multiplierBps / 10000)}x
            </p>
          ))}
          {model.activity.nextSwitchAt && <p>下次切换 {new Intl.DateTimeFormat('zh-CN', { timeZone: model.activity.timezone, dateStyle: 'medium', timeStyle: 'short' }).format(new Date(model.activity.nextSwitchAt))}（{model.activity.timezone}）</p>}
        </>}
      </div>
    </details>
  )
}
