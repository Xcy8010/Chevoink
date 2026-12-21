import StyleMergeQuestions from './StyleMergeQuestions'
import { useEffect, useState } from 'react'
import { Pause, Play, RotateCw } from 'lucide-react'
import { styleObservations, type ChangeStyleLearning, type StyleLearningView } from '../../../../shared/contracts/style-learning'
import StyleProgress from './StyleProgress'
import { styleProgressCount } from './style-display'
import { LibraryDialog } from './LibraryDialog'

type Props = {
  job: StyleLearningView; name: string; busy: boolean; enabled: boolean; error: string
  onClose: () => void
  onChange: (action: ChangeStyleLearning) => void
}

function AnalysisTopic({ article, focus }: { article: string; focus?: StyleLearningView['currentFocus'] }) {
  const topics = styleObservations(focus)
  const [index, setIndex] = useState(0)
  useEffect(() => {
    const timer = window.setInterval(() => setIndex(i => (i + 1) % topics.length), 4000)
    return () => window.clearInterval(timer)
  }, [topics.length])
  return <p className="flex min-w-0 items-baseline whitespace-nowrap" aria-live="off">
    正在分析《<span className="min-w-0 truncate" title={article}>{article}</span>》的{topics[index]}
  </p>
}

function heading(job: StyleLearningView, name: string) {
  if (job.merge) {
    if (job.status==='paused') return job.error || '整合已暂停'
    if (job.status==='interrupted') return '整合中断，请重试'
    if (job.pauseRequested) return '正在保存整合进度'
    if (job.status==='analyzing') return '正在整理不同写法'
    if (job.status==='queued') return '准备整合文笔'
    return '正在比对 '+job.merge.sources.length+' 份文笔的写作规则'
  }
  const article = (job.currentArticle ?? name).replace(/\.(?:md|markdown|txt|docx?|pdf)(?=$| · )/i, '').replace(/^《(.*)》$/u, '$1')
  const title = '《' + article + '》'
  if (job.status === 'paused') {
    if (job.error) return job.error
    return job.processed === job.total ? '已暂停，继续即可查看结果' : '已暂停 · ' + title
  }
  if (job.status === 'interrupted') return job.error?.includes('依据')
    ? '未能提炼' + title + '的文笔' : title + '学习中断'
  if (job.pauseRequested) return '正在保存' + title + '的进度'
  if (job.status === 'processing') return <AnalysisTopic key={job.processed} article={article} focus={job.currentFocus}/>
  if (job.status === 'analyzing') return '正在整理' + title + '的文笔规则'
  return '准备学习' + title
}

export default function StyleStudyDialog({ job, name, busy, enabled, error, onChange, onClose }: Props) {
  const [confirm, setConfirm] = useState(false)
  const paused = job.status === 'paused'
  const failed = job.status === 'interrupted'
  const billing = job.billing === 'provider' ? '重试可能再次计费' : '重试可能消耗额度'
  const cancel = () => setConfirm(false)
  const ask = () => setConfirm(true)
  const resume = () => onChange({action: paused ? 'resume' : 'pause', revision: job.revision})
  const merging=!!job.merge
  const unavailable=job.merge?.unavailable || job.error==='IMPORT_SOURCE_ARCHIVED'
  const choosing=job.status==='choosing'
  const title=merging ? confirm?'退出整合？':choosing?'选择写法':'整合文笔' : confirm?'退出学习？':'学习文笔'
  return <LibraryDialog title={title} locked={confirm} busy={busy} onClose={confirm ? cancel : onClose}>{() =>
    confirm ? <>
      {merging ? <p className="leading-7">退出会丢弃「{name}」的整合进度，已选的原有文笔会保留。</p> :
      <p className="leading-7">退出会丢弃「{name}」本次学习的进度和结果。原文和以前学好的规则会保留，已发出的请求仍可能计费。</p>}
      {error && <p role="alert">{error}</p>}
      <div className="studio-library-actions">
        <button className="studio-library-plain" disabled={busy} onClick={cancel}>取消</button>
        <button className="studio-library-primary" disabled={busy} onClick={() => onChange({action:'discard',revision:job.revision})}>确认退出</button>
      </div>
    </> : merging && unavailable ? <>
      <p>{job.error==='IMPORT_SOURCE_ARCHIVED'?'作品已变更，请重新整合。':'有公开文笔已撤回，请重新选择文笔。'}</p>
      <div className="studio-library-actions"><button className="studio-library-plain" disabled={busy} onClick={ask}>退出整合</button></div>
    </> : job.merge && choosing ? <StyleMergeQuestions questions={job.merge.questions} draftKey={'style-merge:'+job.id+':'+job.revision}
      error={error} busy={busy} enabled={enabled} onExit={ask} onFinish={answers=>onChange({action:'finishMerge',revision:job.revision,answers})}/> : <>
      <div className="studio-study-progress">
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1" aria-live="polite">
          <div className="min-w-0 max-w-full leading-relaxed">{heading(job, name)}</div>
          {job.total > 1 && <span className="whitespace-nowrap text-[13px] tabular-nums text-[var(--text-secondary)]">{styleProgressCount(job)}</span>}
        </div>
        <StyleProgress job={job} label={merging?'整合进度':'学习进度'}/>
      </div>
      {!enabled && <p>文笔库已关闭。请在更多设置中开启。</p>}
      {error && <p role="alert">{error}</p>}
      <div className="studio-library-actions studio-study-actions">
        <button className="studio-library-plain mr-auto" disabled={busy} onClick={ask}>{merging?'退出整合':'退出学习'}</button>
        {failed ? <>
          <span id="study-retry-cost" className="text-xs text-[var(--text-secondary)]">{billing}</span>
          <button className="studio-library-primary" disabled={busy || !enabled} aria-describedby="study-retry-cost"
            onClick={() => onChange({action:'retry', revision:job.revision, consent:true})}><RotateCw size={15}/>重试</button>
        </> : <button className="studio-library-primary" disabled={busy || (paused ? !enabled : job.pauseRequested)} onClick={resume}>
          {paused ? <Play size={15}/> : <Pause size={15}/>}{paused ? merging?'继续整合':'继续学习' : job.pauseRequested ? '正在停止' : merging?'停止整合':'停止学习'}
        </button>}
      </div>
    </>
  }</LibraryDialog>
}
