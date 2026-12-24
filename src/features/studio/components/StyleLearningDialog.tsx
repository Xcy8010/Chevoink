import { StyleLearningTip } from './LibraryTip'
import { useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ChevronRight, Plus, Trash2 } from 'lucide-react'
import type { StudioPayload } from '../../../../shared/contracts'
import type { ChangeStyleLearning, StyleLearningView, StyleModelSelection } from '../../../../shared/contracts/style-learning'
import { extractAuthorStyleProfileApi, revokeAuthorStyleSourceApi } from '../api'
import { changeStyleLearningApi, getStyleSamples, getStyleWorkspace, startStyleLearningApi, startStyleMergeApi } from '../style-learning-api'
import DangerConfirmDialog from './DangerConfirmDialog'
import StyleDnaDialog from './StyleDnaDialog'
import { LibraryDialog } from './LibraryDialog'

import StyleOriginal from './StyleOriginal'
import StyleResults from './StyleResults'
import { currentStyleName } from './style-display'
import StyleStudyDialog from './StyleStudyDialog'
import { PublishStyleDialog } from './PublicStyles'

const button = 'studio-library-plain text-[13px]'
const running = (j: StyleLearningView) => ['queued','processing','analyzing'].includes(j.status)

export default function StyleLearningDialog({ novelId, chapters, model, initialId, onClose }: {
  novelId: string; chapters?: StudioPayload['chapters']; model?: StyleModelSelection; initialId?: string; onClose: () => void
}) {
  const queryClient = useQueryClient()
  const studio = queryClient.getQueryData<StudioPayload>(['studio', novelId])
  const [editor, setEditor] = useState<'new' | 'edit' | null>(initialId === 'new' ? 'new' : null)
  const [selectedId, setSelectedId] = useState(initialId === 'new' ? '' : initialId ?? '')
  const [consentKey, setConsentKey] = useState('')
  const [preview, setPreview] = useState<number>()
  const [publishing, setPublishing] = useState<StyleLearningView>()
  const [relearn, setRelearn] = useState(false)
  const [resultTab, setResultTab] = useState('学习结果')
  const [deleteConfirm, setDeleteConfirm] = useState(false)
  const [error, setError] = useState('')
  const request = useRef<{ key: string; id: string } | null>(null)
  const workspace = useQuery({ queryKey: ['studio', novelId, 'style-learning'], queryFn: () => getStyleWorkspace(novelId), retry: false, refetchInterval: query => query.state.data?.jobs.some(running) ? 900 : false })
  const sample = editor === 'new' ? undefined : selectedId ? workspace.data?.samples.find(item => item.id === selectedId) : workspace.data?.samples[0]
  const scope = JSON.stringify([sample?.id, model])
  const consent = scope === consentKey
  const setConsent = (checked:boolean) => {
    if (checked && sample) setSelectedId(sample.id)
    setConsentKey(checked ? scope : '')
  }
  const jobs = workspace.data?.jobs.filter(j => j.profileId === sample?.id) ?? []
  const pending = jobs.find(j => j.status !== 'ready')
  const result = jobs.find(j => j.status === 'ready')
  const shared = workspace.data?.published?.find(p => p.sourceId === sample?.sourceId)
  const active = workspace.data?.jobs.some(running)
  const samples = useQuery({ queryKey: ['studio', novelId, 'style-samples', sample?.id], queryFn: () => getStyleSamples(novelId, sample!.id), enabled: preview !== undefined && Boolean(sample), retry: false })
  const refresh = async () => { await queryClient.invalidateQueries({ queryKey: ['studio', novelId, 'style-learning'] }); await queryClient.invalidateQueries({ queryKey: ['studio', novelId, 'style-profile'] }) }
  const mutation = useMutation({ mutationFn: (action: () => Promise<unknown>) => action(), onSuccess: async result => {
    setError('')
    await refresh()
    if (typeof result === 'string') { select(result); setEditor(null) }
  }, onError: (cause: Error) => { setDeleteConfirm(false); setError(cause.message); void refresh() } })
  const busy = mutation.isPending
  const start = () => {
    if (!sample || !model || !consent) return
    const key = JSON.stringify({ sample: sample.id, model })
    if (request.current?.key !== key) request.current = { key, id: crypto.randomUUID() }
    const requestId = request.current.id
    mutation.mutate(async () => {
      const job = await startStyleLearningApi(novelId, { profileId: sample.id, model, consent: true, requestId })
      // Keep the same key on an uncertain network outcome; a confirmed response
      // ends this intent. Relearning requires a fresh explicit consent action.
      request.current = null
      setRelearn(false)
      setConsent(false)
      return job
    })
  }
  const adding = editor === 'new' || (editor === 'edit' && sample) || (!selectedId && workspace.data && !workspace.data.samples.length)
  const select = (id: string) => {
    setResultTab('学习结果')
    setSelectedId(id); setRelearn(false); setDeleteConfirm(false); setConsent(false); setPreview(undefined); setError('')
  }
  const operate = (job: StyleLearningView, input: ChangeStyleLearning) => mutation.mutate(async () => {
    await changeStyleLearningApi(novelId,job.id,input)
    if (job.merge && (input.action==='finishMerge' || input.action==='discard')) sessionStorage.removeItem('style-merge:'+job.id+':'+job.revision)
    if (input.action === 'discard') {
      setRelearn(false); setConsent(false)
      if (job.merge) onClose()
    }
  })
  if (sample && pending && (pending.merge || pending.error !== 'IMPORT_SOURCE_ARCHIVED')) return <StyleStudyDialog
    key={pending.id} job={pending} name={sample.name} busy={busy} error={error} enabled={!!workspace.data?.privateStyleEnabled}
    onClose={onClose} onChange={action => operate(pending,action)}/>
  if (publishing) return <PublishStyleDialog novelId={novelId} job={publishing} existing={shared} onBack={() => setPublishing(undefined)}/>
  if (deleteConfirm && sample) return <DangerConfirmDialog open title="删除文笔库" requiredText="确定删除" busy={busy}
    description={result?.merge ? '删除「'+sample.name+'」后，整合前的文笔和作品章节会保留。' : '将永久删除「' + sample.name + '」的全部原文、写作规则和学习记录。' + (shared ? '公开版本也会撤回。' : '') + '作品章节会保留。'}
    confirmLabel="删除文笔库" onCancel={() => setDeleteConfirm(false)} onConfirm={() => mutation.mutate(async () => {
      await revokeAuthorStyleSourceApi(novelId,sample.sourceId,'作者删除文笔库')
      queryClient.removeQueries({queryKey:['studio',novelId,'style-samples',sample.id]})
      if (shared) await queryClient.invalidateQueries({predicate: query => query.queryKey[0] === 'studio' && query.queryKey[2] === 'public-styles'})
      onClose()
    })}/>
  const originals = sample && <>
     <div className="flex items-center gap-1">
       <span className="mr-auto text-[13px] text-[var(--text-secondary)]">原文 · {sample.files.length} 篇</span>
       <button className="studio-library-icon" aria-label="修改或添加原文" title="修改或添加原文"
         disabled={busy || !workspace.data?.privateStyleEnabled || !sample.canLearn || !!pending}
         onClick={() => { setSelectedId(sample.id); setError(''); setEditor('edit'); setConsent(false); setPreview(undefined) }}><Plus size={18}/></button>
       <button className="studio-library-icon" aria-label="删除文笔库" title="删除文笔库" disabled={busy}
         onClick={() => { setSelectedId(sample.id); setDeleteConfirm(true) }}><Trash2 size={16}/></button>
     </div>
     <div key={'files-' + sample.id} className="studio-style-files scrollbar-none">
       {sample.files.map((file,i) => <details key={i} name={'sample-' + sample.id}
         onToggle={event => { if (event.currentTarget.open) setPreview(i) }}>
         <summary className="studio-library-summary" aria-label={'查看原文 ' + file.name}>
           <ChevronRight size={15} className="shrink-0"/><span className="min-w-0 flex-1 truncate">{file.name}</span>
           <span className="shrink-0 text-xs text-[var(--text-secondary)]">{file.focus && file.focus + ' · '}{file.chars.toLocaleString()} 字</span>
         </summary>
         {preview === i && (samples.isPending ? <p>正在读取原文…</p> : samples.error ? <p role="alert">{samples.error.message}</p> :
           <StyleOriginal name={file.name} content={samples.data?.files[i]?.content ?? ''}/>)}
       </details>)}
     </div>
  </>
  const back = () => { setEditor(null); setError('') }
  return <LibraryDialog title={editor === 'edit' ? '修改或添加原文' : adding ? '新建文笔' : sample?.name ?? '文笔库'} busy={busy}
    onClose={onClose} onBack={editor === 'edit' ? back : undefined}>{close => <>
    {workspace.isPending ? <p>正在读取…</p> : workspace.error ? <div role="alert">{workspace.error.message}<button className={button} onClick={() => void workspace.refetch()}>重试</button></div> :
      adding && !workspace.data.privateStyleEnabled ? <p>请先在技能的更多设置中开启文笔库。</p> :
      adding ? <StyleDnaDialog workTitle={studio?.novel.title ?? '当前作品'}
        names={[...workspace.data.samples, ...workspace.data.otherStyles ?? []].map(s => s.name)}
        chapters={chapters ?? studio?.chapters ?? []} busy={busy}
        merge={{novelId,workspace:workspace.data,model,start:input=>mutation.mutate(async()=>{
          const saved=await startStyleMergeApi(novelId,input)
          return saved.profileId
        })}}
        sample={editor === 'edit' ? sample : undefined} jobs={editor === 'edit' ? jobs : []}
        shared={Boolean(shared)} onCancel={editor === 'edit' ? back : close} onSubmit={input => mutation.mutate(async () => {
          const saved = await extractAuthorStyleProfileApi(novelId, input)
          if (input.edit) queryClient.removeQueries({queryKey:['studio',novelId,'style-samples',input.edit.profileId]})
          return saved.profileId
        })}/> : sample ? <div className="studio-style-detail">
        {!initialId && workspace.data.samples.length > 1 && <select aria-label="选择文笔" value={sample.id} disabled={busy} onChange={e => select(e.target.value)}>
          {workspace.data.samples.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select>}
        {result && !pending && !relearn ? <StyleResults key={sample.id} jobs={jobs}
          tab={resultTab} onTabChange={setResultTab}
          enabled={workspace.data.privateStyleEnabled} currentName={currentStyleName(workspace.data)}
          shared={!!shared} busy={busy} onPublish={() => setPublishing(result)} onChange={operate}
          onRelearn={workspace.data.privateStyleEnabled && sample.canLearn && !active ? () => setRelearn(true) : undefined}>
          {result.merge ? <>
            <div className="py-2">
              {result.merge.unavailable ? <p>有公开来源已撤回，这份文笔已停用。</p> : result.merge.sources.map((item,i)=>
                <div key={i} className="flex min-h-10 items-center justify-between gap-3">
                  <span className="min-w-0 truncate">{item.name}</span>
                  <span className="shrink-0 text-xs text-[var(--text-secondary)]">{item.author??'我的文笔'}</span>
                </div>)}
            </div>
            <button className="studio-library-plain studio-style-source-delete" disabled={busy}
              onClick={() => { setSelectedId(sample.id); setDeleteConfirm(true) }}><Trash2 size={15}/>删除文笔库</button>
          </> : originals}
        </StyleResults> : <>
          {originals}
          {pending ? <p className="pt-4">来源章节已变更，请从当前作品重新选择原文。</p> :
            !workspace.data.privateStyleEnabled ? <p className="pt-4">文笔库已停用</p> :
            !sample.canLearn ? <p className="pt-4">这是旧版统计画像，请重新添加原文后学习。</p> :
            active ? <p className="pt-4">本作品有其他文笔正在学习。</p> :
            <div className="studio-library-footer studio-study-footer mt-5">
              <div className="studio-study-consent">
                <label>
                  <input type="checkbox" checked={consent} onChange={e => setConsent(e.target.checked)}/>
                  <span>同意发送原文并使用当前模型进行学习</span>
                </label>
                <StyleLearningTip/>
              </div>
              {relearn && <button className={button + ' studio-relearn-cancel'} onClick={() => { setRelearn(false); setConsent(false) }}>取消</button>}
              <button aria-label="开始分段学习" className="studio-library-primary" disabled={busy || !consent || !model} onClick={start}>开始学习</button>
            </div>}
        </>}
      </div> : <p>未找到这份文笔。</p>}
    {error && <p role="alert" className="mt-3">{error}</p>}
  </>}</LibraryDialog>
}
