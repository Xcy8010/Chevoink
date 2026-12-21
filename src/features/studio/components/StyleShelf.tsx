import { Check, ChevronRight } from 'lucide-react'
import StyleProgress from './StyleProgress'
import { styleProgressCount } from './style-display'
import type { ReactNode } from 'react'
import type { StyleLearningWorkspace } from '../../../../shared/contracts/style-learning'

export function StyleGroup({ title, count, children }: { title: string; count?: number; children: ReactNode }) {
  return <details open className="studio-style-group">
    <summary>
      <ChevronRight size={15} aria-hidden/>
      {title}
      {count !== undefined && <span className="tabular-nums">{count}</span>}
    </summary>
    {children}
  </details>
}

export function StyleRow({ title, info, status, active, onOpen }: {
  title: string; info: ReactNode; status?: string; active: boolean; onOpen: () => void
}) {
  return <button className="studio-style-row" onClick={onOpen}>
    <span className="min-w-0 flex-1">
      <span className="studio-style-title block truncate">{title}</span>
      <span className="mt-1 flex items-center gap-1.5 text-xs text-[var(--text-secondary)]">
        {info}
      </span>
    </span>
    {active && <span className="inline-flex shrink-0 items-center gap-1 text-xs text-[var(--text-secondary)]">
      <Check size={14}/><span className="sr-only">本作品</span>使用中
    </span>}
    {!active && status && <span className="studio-style-status" data-learned={status === '已学习'}>{status}</span>}
  </button>
}


export function MyStyles({ workspace, select }: { workspace: StyleLearningWorkspace; select: (id: string) => void }) {
  const { samples, jobs, published, privateStyleEnabled, otherStyles = [] } = workspace
  const count = samples.length + otherStyles.length
  return <StyleGroup title="我的文笔" count={count}>
    {count === 0 && <p className="studio-style-empty">还没有自己的文笔</p>}
    {samples.map(sample => {
      const history = jobs.filter(job => job.profileId === sample.id)
      const current = history.find(job => job.status !== 'ready')
      const studying = current && ['processing', 'queued', 'analyzing'].includes(current.status)
      const shared = published?.some(item => item.sourceId === sample.sourceId)
      const active = privateStyleEnabled && history.some(job => job.enabled)
      const merge = history[0]?.merge
      const status = merge?.unavailable ? '来源已撤回' : current?.status==='choosing' ? '待选择' :
        current ? current.status === 'interrupted' ? merge?'整合中断':'学习中断' : current.status === 'paused' ? '已暂停' : merge?'整合中':'学习中'
        : history.some(job => job.rules.length > 0) ? '已学习' : history.length ? '暂无规则' : '未学习'
      return <StyleRow key={sample.id} title={sample.name} active={active} status={status} onOpen={() => select(sample.id)}
        info={<>
          {merge?.unavailable ? '整合文笔' : studying ? <StyleProgress job={current} compact/> : <span className="truncate">
            {merge ? current?.status==='choosing' ? merge.questions.length+' 处写法待选' : '整合自 '+merge.sources.length+' 份文笔' : current && current.total > 1 ? styleProgressCount(current)
              : (sample.files.length > 1 ? sample.files.length + ' 篇 · ' : '') + sample.chars.toLocaleString() + ' 字'}
          </span>}
          {shared && <span className="shrink-0">· 已公开</span>}
        </>}/>
    })}
    {otherStyles.map(style => <StyleRow key={style.id} title={style.name} onOpen={() => select(style.id)}
      info={<span className="truncate">来自《{style.novelTitle}》</span>}
      status={style.withdrawn ? '来源已撤回' : style.result ? '已学习' : '未学习'} active={privateStyleEnabled && style.enabled}/>)}
  </StyleGroup>
}
