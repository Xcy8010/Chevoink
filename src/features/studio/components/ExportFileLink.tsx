import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ArrowLeft, Download, X } from 'lucide-react'
import type JSZip from 'jszip'
import { isNativeApp } from '@/lib/native-app'
import { ActionLink } from '@/components/ui/ActionLink'
import type { SavedExport } from '../lib/export-delivery'
import { triggerBlobDownload } from '../lib/export-download'

function ArchivePreview({ file, close }: { file: SavedExport; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [zip, setZip] = useState<JSZip>()
  const [entry, setEntry] = useState<JSZip.JSZipObject>()
  const [text, setText] = useState<string>()
  const [copied, setCopied] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    let current = true
    const el = dialog.current!
    el.showModal()
    void import('jszip').then(async ({ default: JSZip }) => JSZip.loadAsync(await file.blob.arrayBuffer()))
      .then(data => { if (current) setZip(data) }, () => { if (current) setError('无法预览，请保存后打开。') })
    return () => { current = false; el.close() }
  }, [file])
  useEffect(() => {
    let current = true
    if (entry) void entry.async('string').then(value => { if (current) setText(value) },
      () => { if (current) setText('暂时无法读取这个文件。') })
    return () => { current = false }
  }, [entry])
  async function copyLink() {
    if (!file.browserDownload) return
    try {
      await navigator.clipboard.writeText(file.browserDownload)
      setCopied(true)
    } catch { setError('复制失败，请检查剪贴板权限。') }
  }
  async function save() {
    const archive = new File([file.blob], file.name, { type: 'application/zip' })
    try {
      if (navigator.canShare?.({ files: [archive] })) await navigator.share({ files: [archive] })
      else if (file.browserDownload) await copyLink()
      else if (isNativeApp()) setError('当前版本无法另存，请在浏览器中下载。')
      else triggerBlobDownload(file.blob, file.name)
    } catch (e) {
      if (!(e instanceof Error && e.name === 'AbortError')) setError('无法另存文件。')
    }
  }
  return createPortal(<dialog ref={dialog} aria-label="查看导出文件" onCancel={close}
    className="m-auto h-[min(80dvh,720px)] w-[min(94vw,760px)] rounded-2xl bg-[var(--studio-card-bg)] p-0 text-[var(--text-primary)] shadow-2xl backdrop:bg-black/45">
    <div className="flex h-full flex-col">
      <header className="flex items-center gap-2 border-b border-[var(--border-subtle)] p-3">
        {entry && <button type="button" className="p-2" aria-label="返回文件列表" onClick={() => setEntry(undefined)}><ArrowLeft size={18} /></button>}
        <strong className="min-w-0 flex-1 truncate">{entry?.name.split('/').at(-1) ?? file.name}</strong>
        <button type="button" onClick={() => void save()} className="inline-flex shrink-0 items-center gap-1 p-2 text-sm"><Download size={16} />另存为</button>
        <button type="button" className="p-2" aria-label="关闭文件" onClick={close}><X size={19} /></button>
      </header>
      {file.browserDownload && <button type="button" className="self-start px-5 py-2 text-sm text-[#0868c7] underline dark:text-[#45adff]"
        onClick={() => void copyLink()}>
        {copied ? '已复制，请在浏览器打开' : '复制临时下载链接'}
      </button>}
      {error && <p role="alert" className="px-5 pt-3">{error}</p>}
      <div key={entry?.name} className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 py-3">
        {entry ? <article className="whitespace-pre-wrap break-words leading-8">{text ?? '读取中…'}</article>
          : zip ? Object.values(zip.files).filter(item => !item.dir).map(item => {
            const label = item.name.replace(/^[^/]+\//, '')
            return /\.(txt|md|json)$/i.test(item.name)
              ? <button type="button" key={item.name} className="block w-full break-all py-3 text-left text-sm hover:underline"
                onClick={() => { setText(undefined); setEntry(item) }}>{label}</button>
              : <div className="break-all py-3 text-sm" key={item.name}>{label}</div>
          }) : !error && '读取中…'}
      </div>
    </div>
  </dialog>, document.body)
}

export function ExportFileLink({ file, compact = false, openOnReady = false }: {
  file: SavedExport; compact?: boolean; openOnReady?: boolean
}) {
  const [preview, setPreview] = useState(false)
  const opened = useRef(false)
  const open = useCallback(() => {
    if (file.openNative) void file.openNative().catch(() => setPreview(true))
    else setPreview(true)
  }, [file])
  useEffect(() => {
    if (openOnReady && !opened.current) { opened.current = true; open() }
  }, [openOnReady, open])
  return <>
    <ActionLink onOpen={open} title={file.name} detail={file.path ?? file.name} alwaysUnderline={compact}>
      {compact ? '打开文件' : file.path ?? file.name}
    </ActionLink>
    {preview && <ArchivePreview file={file} close={() => setPreview(false)} />}
  </>
}
