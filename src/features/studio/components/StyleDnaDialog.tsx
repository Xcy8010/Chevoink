import { isHandheldUI } from '@/lib/handheld'
import StyleMergePicker from './StyleMergePicker'
import { LibraryTip } from './LibraryTip'
import type { MergeSource, StartStyleMerge, StyleLearningWorkspace, StyleModelSelection } from '../../../../shared/contracts/style-learning'
import { nextStyleName, styleNameKey } from '../../../../shared/style-name'
import { useRef, useState } from 'react'
import { X } from 'lucide-react'
import type { StudioPayload, StyleSampleRequest, StyleSampleView } from '../../../../shared/contracts'
import { AUTHOR_SAMPLE_MIN_CHARS, STYLE_SAMPLE_UPLOAD_MAX_BYTES, STYLE_SAMPLE_UPLOAD_MAX_CHARS } from '../../../../shared/contracts'
import { LibraryFile } from './LibraryDialog'

export default function StyleDnaDialog({ workTitle, names, merge, chapters, busy, sample, jobs, shared, onSubmit, onCancel }: {
  workTitle: string; names: string[]
  merge?: {novelId:string;workspace:StyleLearningWorkspace;model?:StyleModelSelection;start:(input:StartStyleMerge)=>void}
  chapters: StudioPayload['chapters']; busy: boolean
  sample?: StyleSampleView; shared?: boolean; jobs: {id:string;revision:number}[]
  onSubmit: (input: StyleSampleRequest) => void; onCancel: () => void
}) {
  const [source, setSource] = useState<'upload' | 'work' | 'merge'>('upload')
  const [sources,setSources]=useState<MergeSource[]>([])
  const merging=source==='merge' && !!merge
  const [name, setName] = useState<string>()
  const [selection, setSelection] = useState<string[]>()
  const [keep, setKeep] = useState(() => sample?.files.map((_, i) => i) ?? [])
  const [upload, setUpload] = useState<StyleSampleRequest['uploadedFile']>()
  const [error, setError] = useState('')
  const [reading, setReading] = useState(false)
  const [originalJobs] = useState(() => jobs.map(({ id, revision }) => ({ id, revision })))
  const retained = new Set(keep.map(i => sample?.files[i]?.chapterId))
  const available = chapters.filter(chapter => !retained.has(chapter.id))
  const chosen = source === 'work' ? available.filter(c => !selection || selection.includes(c.id)) : []
  const ids = chosen.map(c => c.id)
  const file = source === 'upload' ? upload : undefined
  const title = sample?.name ?? name ?? nextStyleName(workTitle, names)
  const duplicate = !sample && names.some(value => styleNameKey(title) === styleNameKey(value))
  const [consentScope, setConsent] = useState('')
  const request = useRef<{key:string; id:string} | null>(null)
  const scope = JSON.stringify(merging ? [sources,merge.model] : [sample?.id, keep, ids, file?.name])
  const consent = consentScope === scope
  const submit = () => {
    const key = JSON.stringify([scope, title, file])
    if (request.current?.key !== key) request.current = { key, id: crypto.randomUUID() }
    if (merging) {
      if (merge.model) merge.start({title:title.trim(), ...(name==null ? {useDefaultName:true as const}:{}),
        model:merge.model, requestId:request.current.id, sources, consent:true})
      return
    }
    onSubmit({ title:title.trim(), ...(!sample && name == null ? { useDefaultName:true as const } : {}), chapterIds:ids, uploadedFile:file, consent:true, requestId:request.current.id,
      edit:sample ? {profileId:sample.id,keep,jobs:originalJobs} : undefined })
  }
  const changed = file || ids.length || (sample && keep.length !== sample.files.length)
  const valid = title.trim() && (merging ? sources.length>=2 && merge.model && !merge.workspace.jobs.some(j=>['queued','processing','analyzing'].includes(j.status)) : (file || ids.length || keep.length) && changed)
  const selectSource = (value: typeof source) => {
    if (value === source) return
    setSource(value)
    setConsent('')
    setError('')
  }
  const choose = async (source: File) => {
    setError('')
    setConsent('')
    setUpload(undefined)
    setReading(true)
    try {
      if (!/\.(txt|markdown|md)$/i.test(source.name)) throw new Error('请选择 TXT 或 Markdown 文章。')
      if (source.size > STYLE_SAMPLE_UPLOAD_MAX_BYTES) throw new Error('请选择 512 KB 以内的文章。')
      const content = (await source.text()).trim()
      if (content.length > STYLE_SAMPLE_UPLOAD_MAX_CHARS) throw new Error('请选择 12 万字以内的文章。')
      if (content.normalize('NFKC').replace(/\s+/g,'').length < (keep.length ? 200 : AUTHOR_SAMPLE_MIN_CHARS)) {
        throw new Error(keep.length ? '添加的文章至少需要 200 字。' : '学习文笔至少需要 '+AUTHOR_SAMPLE_MIN_CHARS+' 字，请换一篇更长的文章。')
      }
      if (content.includes('\uFFFD')) throw new Error('请将文章另存为 UTF-8 文本。')
      setUpload({ name: source.name, size: source.size, content })
    } catch (cause) { setError(cause instanceof Error ? cause.message : '文件读取失败') }
    finally { setReading(false) }
  }
  const locked = busy || reading
  return <div className="space-y-4">
    {!!sample && !!keep.length && <div className="scrollbar-none max-h-32 overflow-auto overscroll-contain">
      {keep.map(index => {
        const item = sample.files[index]
        return <div key={index} className="flex min-h-11 items-center gap-3 border-b border-[var(--border-subtle)]">
          <span className="min-w-0 flex-1 truncate" title={item.name}>{item.name}</span>
          <span className="text-xs text-[var(--text-secondary)]">{item.chars.toLocaleString()} 字</span>
          <button type="button" disabled={busy} title="移出文笔库" aria-label={'移除原文 ' + item.name} className="studio-library-icon" onClick={() => {
            setKeep(current => current.filter(i => i !== index)); setConsent('')
          }}><X size={16}/></button>
        </div>
      })}
    </div>}
    <div className="studio-style-nav studio-source-choice" role="group" aria-label="原文来源">
      <button type="button" disabled={locked} aria-pressed={source === 'upload'} onClick={() => selectSource('upload')}>上传文章或书籍</button>
      <button type="button" disabled={locked} aria-pressed={source === 'work'} onClick={() => selectSource('work')}>从当前作品选章</button>
      {!sample && merge && <button type="button" disabled={locked} aria-pressed={source==='merge'} onClick={()=>selectSource('merge')}>整合文笔</button>}
    </div>
    {merging ? <StyleMergePicker novelId={merge.novelId} workspace={merge.workspace}
      selected={sources} disabled={locked} choose={value=>{ setConsent(''); setSources(value) }}/> : source === 'upload' ? <div>
      <div className="flex items-center gap-1">
        <LibraryFile label={isHandheldUI()?'选择文件':'选择文件或拖到这里'} filename={file?.name} disabled={locked} onSelect={choose}/>
        {file && <button disabled={locked} type="button" className="studio-library-icon" aria-label="移除新文章"
          onClick={() => { setUpload(undefined); setConsent(''); setError('') }}><X size={16}/></button>}
      </div>
      {error && <p role="alert" className="mt-2 text-sm">{error}</p>}
    </div> : !available.length ? <p className="py-10 text-center text-sm text-[var(--text-secondary)]">
      {chapters.length ? '当前作品的章节已全部添加' : '当前作品还没有章节'}
    </p> : <div>
      <div className="flex items-center justify-between pb-1 text-[13px] text-[var(--text-secondary)]">
        <span>已选 {ids.length} / {available.length} 章</span>
        <button type="button" disabled={busy} className="min-h-8 px-1 hover:text-[var(--text-primary)]" onClick={() => {
          setConsent('')
          setSelection(ids.length === available.length ? [] : undefined)
        }}>{ids.length === available.length ? '取消全选' : '全选'}</button>
      </div>
      <div className="scrollbar-none max-h-[min(30dvh,15rem)] overflow-auto overscroll-contain">
        {available.map(chapter => <label key={chapter.id} className="flex min-h-10 items-center gap-3">
          <input type="checkbox" checked={ids.includes(chapter.id)} disabled={busy} onChange={event => {
            setConsent('')
            setSelection(event.target.checked ? [...ids, chapter.id] : ids.filter(id => id !== chapter.id))
          }}/><span className="truncate">第 {chapter.orderIndex} 章 · {chapter.title}</span>
        </label>)}
      </div>
    </div>}
    {!sample && <label className="block space-y-2"><span className="text-sm">文笔名称</span>
      <input placeholder="文笔名称" aria-invalid={duplicate} value={title} maxLength={160} disabled={locked}
        onChange={event => setName(event.target.value)}/>
      {duplicate && <span role="alert" className="block text-xs">已有同名文笔，请换个名称</span>}
    </label>}
    {merging && (!merge.model || merge.workspace.jobs.some(j=>['queued','processing','analyzing'].includes(j.status))) &&
      <p className="text-[13px]" role="status">{merge.model?'请等待当前学习或整合完成':'请先在输入框选择模型'}</p>}
    {originalJobs.length > 0 && <p className="text-xs text-[var(--text-secondary)]">
      修改后需重新学习{shared && '，并会撤回公开版本'}
    </p>}
    <div className="studio-library-footer studio-study-footer">
      {merging ? <div className="studio-study-consent">
        <label><input type="checkbox" disabled={locked} checked={consent} onChange={e=>setConsent(e.target.checked?scope:'')}/>
          <span>同意使用当前模型整合文笔</span></label>
        <LibraryTip label="文笔整合与计费说明" maxHeight={300}>
          <div className="space-y-2">
            <p>只把所选写作规则发给输入框里选中的模型，原文和引文不会随之发送。</p>
            <p>遇到冲突，由你选择保留哪种写法。新文笔仅自己可见，原有文笔不变。公开来源被撤回后，整合文笔将停用。</p>
            <p>内置模型按用量消耗创作额度。自定义模型由你配置的服务商计费，不扣平台额度。</p>
          </div>
        </LibraryTip>
      </div> : <div className="studio-study-consent">
        <label>
          <input type="checkbox" checked={consent} disabled={locked} onChange={event => setConsent(event.target.checked ? scope : '')}/>
          <span>同意用我创作的原文学习文笔</span>
        </label>
        <LibraryTip label="原文使用说明" maxHeight={300}>
          <div className="space-y-2">
            <p><strong>保存原文</strong><br/>请选择自己创作的文章或章节。保存时，原文只存入当前作品的文笔库，不会发送给模型，也不消耗创作额度。</p>
            <p><strong>开始学习</strong><br/>点击「开始学习」后，输入框里选中的模型才会阅读原文，提炼对白、叙事节奏等写作规则。</p>
            <p>在其他作品中使用文笔或公开文笔时，只分享写作规则，不会分享原文。</p>
          </div>
        </LibraryTip>
      </div>}
      <button className="studio-library-plain" disabled={busy} onClick={onCancel}>取消</button>
      <button className="studio-library-primary" disabled={!valid || duplicate || !consent || locked || !!error} onClick={submit}>
        {merging ? busy?'正在开始…':'开始整合' : busy ? '保存中…' : sample ? '保存修改' : '保存'}
      </button>
    </div>
  </div>
}
