import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, ChevronLeft, Clock3, Download, Ellipsis, FileText, ImagePlus, LoaderCircle, LockKeyhole, RefreshCw, Settings2, Sparkles, Upload, X } from 'lucide-react'
import { useEffect, useId, useLayoutEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react'

import { requestJson } from '@/app/api-client'
import { nextModelPriceRefreshAt, useModelPriceRefresh } from '@/app/live-configuration'
import { useNativeSystemSurface } from '@/lib/useNativeSystemSurface'
import { cn } from '@/lib/utils'
import type { GetAiConfigResponse } from '../../../../shared/contracts/api'
import { FIXED_NOVEL_COVER_HEIGHT, FIXED_NOVEL_COVER_WIDTH, type CoverAsset } from '../../../../shared/contracts/index.js'
import { formatModelPrice } from '../../../../shared/model-price-format'
import { validateNovelCoverFile } from '../cover-image'
import type { CoverFormState } from '../types'
import { isCoverApplicationRequest } from '../lib/cover-workshop'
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
  coverMessage: string
  generatingPrompt: boolean
  generatingImage: boolean
  generationStartedAt?: number
  selectingCover: boolean
  uploadingCover: boolean
  formatDateTime: (value?: string | null) => string
  onChange: Dispatch<SetStateAction<CoverFormState | null>>
  onClearStatus: () => void
  onApplyLocal: (file: File) => Promise<boolean>
  onGeneratePrompt: (reference?: File) => void
  onGenerateImages: (reference?: File, prompt?: string) => void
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
  coverForm, coverAssets, selectedCover, currentCoverId, currentCoverUrl, currentCoverPrompt, promptHistoryKey, lastGeneratedPrompt, coverMessage,
  generatingPrompt, generatingImage, generationStartedAt, selectingCover, uploadingCover, formatDateTime,
  onChange, onClearStatus, onApplyLocal, onGeneratePrompt, onGenerateImages, onSelectAsset, onApplyAsset, onDownloadAsset, onClose, modal = false,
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
  const [reference, setReference] = useState<File | null>(null)
  const [localError, setLocalError] = useState('')
  const localUrl = useLocalImageUrl(localImage)
  const referenceUrl = useLocalImageUrl(reference)
  const recentPrompts = usePromptHistory(promptHistoryKey, lastGeneratedPrompt)
  const prompts = [...new Set([...recentPrompts, ...coverAssets.map(asset => asset.prompt), currentCoverPrompt].filter((prompt): prompt is string => Boolean(prompt?.trim())))]

  const cover = selectedCover ?? coverAssets.find(asset => asset.id === currentCoverId) ?? coverAssets[0] ?? null
  const displayedUrl = cover?.imageUrl ?? currentCoverUrl
  const applied = cover ? cover.id === currentCoverId : Boolean(displayedUrl)
  const busy = generatingPrompt || generatingImage || selectingCover || uploadingCover
  const applicationRequest = coverForm.prompt !== lastGeneratedPrompt && isCoverApplicationRequest(coverForm.prompt)
  const promptOnly = !coverForm.prompt.trim() && !reference
  const drawing = !promptOnly && !applicationRequest
  const showImageOptions = drawing || (promptOnly && Boolean(cover?.prompt))
  const canGenerate = !busy && !imageModel?.planRestricted
  const canSend = drawing ? canGenerate : !busy
  const action = applicationRequest ? '应用封面' : promptOnly ? '按作品生成提示词' : '生成封面'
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
    else if (menu) closeMenu()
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

  function choose(file: File | undefined, asReference: boolean) {
    if (!file) return
    try {
      validateNovelCoverFile(file)
      setLocalError('')
      onClearStatus()
      if (asReference) setReference(file)
      else {
        setDetails(null)
        setLocalImage(file)
      }
    } catch (error) {
      setLocalError(error instanceof Error ? error.message : '读取封面图片失败。')
    }
  }

  async function applyLocal(file: File, fromComposer = false) {
    setLocalError('')
    if (await onApplyLocal(file)) {
      if (fromComposer) {
        setReference(current => current === file ? null : current)
        onChange(current => current?.prompt === coverForm.prompt ? { ...current, prompt: '' } : current)
      } else {
        setLocalImage(current => current === file ? null : current)
      }
    }
  }

  function generatePrompt() {
    setLocalError('')
    setDetails(null)
    setLocalImage(null)
    onGeneratePrompt(reference ?? undefined)
  }

  function send() {
    if (promptOnly) {
      generatePrompt()
      return
    }
    setLocalError('')
    setDetails(null)
    setLocalImage(null)
    if (applicationRequest) {
      if (reference) void applyLocal(reference, true)
      else if (cover && !applied) onApplyAsset(cover)
      else setLocalError('请先添加要设为封面的图片。')
      return
    }
    onGenerateImages(reference ?? undefined)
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
        choose(event.currentTarget.files?.[0], false)
        event.currentTarget.value = ''
      }} />
      <input ref={referenceInput} type="file" accept="image/png,image/jpeg,image/webp" aria-label="选择封面参考图片" hidden onChange={event => {
        choose(event.currentTarget.files?.[0], true)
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
            generatingPrompt ? <section className="cover-workshop-prompting" role="status">
              <span><i />正在构思提示词</span>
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
                  <button type="button" className="cover-workshop-action" disabled={!canGenerate} onClick={() => {
                    setLocalError('')
                    if (coverForm.prompt.trim() && !applicationRequest) onGenerateImages(reference ?? undefined)
                    else if (cover?.prompt) onGenerateImages(reference ?? undefined, cover.prompt)
                    else promptInput.current?.focus()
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
        {(localError || coverMessage) && !generatingPrompt && !generatingImage && <p className="cover-workshop-status" role="status">{localError || coverMessage}</p>}
        <form hidden={Boolean(localImage && !details)} className="cover-workshop-composer agent-composer-glass" onSubmit={event => { event.preventDefault(); if (canSend) send() }}
          onPaste={event => {
            const file = Array.from(event.clipboardData.files).find(item => item.type.startsWith('image/'))
            if (file) {
              if (!event.clipboardData.getData('text/plain')) event.preventDefault()
              choose(file, true)
            }
          }}
          onDragOver={event => { if (event.dataTransfer.types.includes('Files')) event.preventDefault() }}
          onDrop={event => {
            const file = event.dataTransfer.files[0]
            if (file) { event.preventDefault(); choose(file, true) }
          }}>
          {reference && <div className="cover-workshop-attachment">
            {referenceUrl && <button type="button" className="cover-workshop-attachment-preview" aria-label={`查看参考图片 ${reference.name}`}
              onClick={() => setExpandedImage({ url: referenceUrl, alt: '参考图片' })}>
              <img src={referenceUrl} alt="封面参考图" />
            </button>}
            <span>{reference.name}</span>
            <button type="button" className="cover-workshop-icon" aria-label="移除参考图片" onClick={() => { setReference(null); setLocalError('') }}><X /></button>
          </div>}
          <textarea ref={promptInput} value={coverForm.prompt} rows={2} aria-label="封面提示词" placeholder="描述你想要的画面、风格或配色…"
            onChange={event => onChange({ ...coverForm, prompt: event.target.value })}
            onKeyDown={event => {
              if (modal && event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && event.keyCode !== 229 && !promptOnly && canSend) {
                event.preventDefault()
                send()
              }
            }} />
          <div className="cover-workshop-composer-actions">
            <button type="button" className="cover-workshop-action cover-workshop-reference" aria-label="添加参考图片" title="添加参考图片" onClick={() => chooseFile(true)}>
              <ImagePlus /><span>参考图</span>
            </button>
            {!promptOnly && <button type="button" className="cover-workshop-action cover-workshop-assist" aria-label="生成提示词" title="生成提示词" disabled={busy} onClick={generatePrompt}>
              <Sparkles /><span>生成提示词</span>
            </button>}
            {showImageOptions && <>
              {imageModel && <button type="button" className="cover-workshop-rate" title="图片生成设置"
                aria-label={imageModel.planRestricted ? '当前套餐不可用，查看图片生成设置' : `当前消耗倍率 ${formatModelPrice(imageModel.multiplier)}x，查看图片生成设置`}
                onClick={event => showDetails('settings', event.currentTarget)}>
                {imageModel.planRestricted ? <><LockKeyhole />套餐受限</> : <><span>生图倍率 </span>{formatModelPrice(imageModel.multiplier)}x</>}
              </button>}
              <label className="cover-workshop-count">
                <select aria-label="候选数量" value={coverForm.count} onChange={event => onChange({ ...coverForm, count: Number(event.target.value) })}>
                  {[1, 2, 3, 4].map(count => <option key={count} value={count}>{count} 张</option>)}
                </select>
              </label>
            </>}
            <button type="submit" className={cn('cover-workshop-pill cover-workshop-send', (!cover || applied || details || applicationRequest) && 'cover-workshop-primary')} aria-label={busy ? '正在处理封面' : undefined} disabled={!canSend}>
              {busy && <LoaderCircle className="motion-safe:animate-spin" />}
              {busy ? '处理中' : action}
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
