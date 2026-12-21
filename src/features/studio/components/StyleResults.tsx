import { useState, type ReactNode } from 'react'
import { Check, ChevronRight, Globe, Pencil, RotateCcw, Trash2 } from 'lucide-react'
import type { ChangeStyleLearning, StyleLearningView } from '../../../../shared/contracts/style-learning'

type ResultProps = {
  jobs: StyleLearningView[]
  enabled: boolean
  busy: boolean
  shared: boolean
  currentName?: string
  children: ReactNode
  onRelearn?: () => void
  onPublish: () => void
  onChange: (job: StyleLearningView, action: ChangeStyleLearning) => void
}

function EditRules({ job, busy, onChange, cancel }: Pick<ResultProps, 'busy' | 'onChange'> & {
  job: StyleLearningView; cancel: () => void
}) {
  const [rules, setRules] = useState(job.rules)
  const valid = rules.length > 0 && rules.every(rule => rule.rule.trim()) && JSON.stringify(job.rules) !== JSON.stringify(rules)
  return <>
    <h3 className="mb-2 text-sm font-medium">编辑规则</h3>
    <div className="studio-style-edit-list scrollbar-none">
      {rules.map((rule, i) => <div key={i} className="mb-3">
        <div className="flex items-center justify-between">
          <label className="text-[13px] text-[var(--text-secondary)]" htmlFor={job.id + '-' + i}>{rule.dimension}</label>
          <button type="button" className="studio-library-icon" aria-label={'移除规则 ' + (i + 1)} title="移除规则"
            disabled={busy || rules.length === 1} onClick={() => setRules(list => list.filter((_, index) => index !== i))}>
            <Trash2 size={15}/>
          </button>
        </div>
        <textarea id={job.id + '-' + i} rows={2} maxLength={300} value={rule.rule} disabled={busy}
          onChange={event => setRules(list => list.map((item, index) => index === i ? { ...item, rule: event.target.value } : item))}/>
      </div>)}
    </div>
    <div className="studio-library-actions">
      <button className="studio-library-plain" disabled={busy} onClick={cancel}>取消</button>
      <button className="studio-library-primary" disabled={busy || !valid}
        onClick={() => onChange(job, {action: 'enable', revision: job.revision, rules})}>
        {job.enabled ? '保存修改' : '保存并使用'}
      </button>
    </div>
  </>
}

function ResultView({ job, busy, enabled, currentName, shared, onChange, onPublish, onRelearn, previous }: Omit<ResultProps, 'children' | 'jobs'> & {
  job: StyleLearningView; previous: boolean
}) {
  if (job.merge?.unavailable) return <p className="py-5">有公开来源已撤回，这份文笔已停用。</p>
  const hasRules = job.rules.length > 0
  const groups = [...new Set(job.rules.map(rule => rule.dimension))]
  return <>
    <div className="studio-style-rule-list scrollbar-none">
      {groups.map(dimension => <section key={dimension} className="studio-style-rule">
        <h3 className="pt-4 text-[13px] font-semibold">{dimension}</h3>
        {job.rules.filter(rule => rule.dimension === dimension).map((rule,i) => <details key={i}>
          <summary title={job.merge?'查看来源':'查看原文依据'}>
            <span className="flex items-start justify-between gap-3">
              <span className="whitespace-pre-line">{rule.rule}</span>
              <ChevronRight className="mt-1 shrink-0" size={14} aria-hidden/>
            </span>
          </summary>
          <blockquote>
            {job.reports.length > 1 && <cite className="block text-xs not-italic">{job.reports.find(report =>
              report.rules.some(item => item.dimension === rule.dimension && item.evidence === rule.evidence))?.article}</cite>}
            {rule.evidence}
          </blockquote>
        </details>)}
      </section>)}
      {!hasRules && <p className="py-5 text-[var(--text-secondary)]">没有提炼出规则，可以补充原文后重新学习。</p>}
    </div>
    <div className="studio-style-rule-actions">
      {!previous && onRelearn && <button className="mr-auto" disabled={busy} onClick={onRelearn}><RotateCcw size={14}/>重新学习</button>}
      {!job.merge && !previous && (shared || hasRules) && <button disabled={busy} onClick={onPublish}><Globe size={14}/>{shared ? '撤回公开' : '公开文笔'}</button>}
      {enabled && hasRules && (job.enabled ?
        <button className="studio-library-plain" disabled={busy} onClick={() => onChange(job, { action:'disable', revision:job.revision })}>停止使用</button> :
        <button className="studio-library-primary" disabled={busy} title={currentName ? '替换当前使用的「' + currentName + '」' : undefined}
          onClick={() => onChange(job, { action:'enable', revision:job.revision, ...(job.merge?{}:{rules:job.rules}) })}>
          {previous ? '使用此版本' : currentName ? '改用此文笔' : '用于本作品'}
        </button>)}
    </div>
    {!enabled && <p className="mt-3 text-[var(--text-secondary)]">文笔库已停用</p>}
  </>
}

export default function StyleResults({ jobs, children, tab: activeTab, onTabChange, ...props }: ResultProps & {
  tab: string; onTabChange: (tab: string) => void
}) {
  const [historyId, setHistoryId] = useState<string>()
  const previous = jobs.slice(1).find(job => job.id === historyId)
  const selected = previous ?? jobs[0]
  const [edit, setEdit] = useState<StyleLearningView>()
  if (edit?.id === selected.id && edit.revision === selected.revision && props.enabled) {
    return <EditRules job={edit} busy={props.busy} onChange={props.onChange} cancel={() => setEdit(undefined)}/>
  }
  const tabs = jobs.length > 1 ? ['学习结果', '原文', '历史'] : ['学习结果', selected.merge?'来源':'原文']
  const tab = tabs.includes(activeTab) ? activeTab : tabs[0]
  const reading = tab === '学习结果' || !!previous
  return <div className="studio-style-results">
    <div className="studio-style-nav">
      {tabs.map(label => <button key={label} aria-pressed={tab === label} disabled={props.busy}
        onClick={() => { setHistoryId(undefined); onTabChange(label) }}>{selected.merge&&label==='学习结果'?'整合结果':label}</button>)}
      {reading && props.enabled && <div className="ml-auto flex items-center gap-3">
        {selected.enabled && <span className="inline-flex items-center gap-1 text-xs text-[var(--text-secondary)]"><Check size={14}/>使用中</span>}
        {!selected.merge && !!selected.rules.length && <button className="inline-flex items-center gap-1" disabled={props.busy}
          onClick={() => setEdit(selected)}><Pencil size={14}/>编辑</button>}
      </div>}
    </div>
    {tab === '原文' || tab === '来源' ? children : tab === '历史' && !previous ?
      <div className="studio-skill-history scrollbar-none max-h-[45dvh] overflow-auto">
        {jobs.slice(1).map(job => <button key={job.id} onClick={() => setHistoryId(job.id)}>
          <time dateTime={job.updatedAt}>{new Date(job.updatedAt).toLocaleString()}</time>
          {job.enabled && props.enabled && <span>使用中</span>}<ChevronRight size={15}/>
        </button>)}
      </div> : <>
        {previous && <button disabled={props.busy} className="my-1 inline-flex min-h-9 items-center gap-1 text-[13px] text-[var(--text-secondary)]"
          onClick={() => setHistoryId(undefined)}><ChevronRight className="rotate-180" size={15}/>{new Date(previous.updatedAt).toLocaleString()}</button>}
        <ResultView key={selected.id + ':' + selected.revision} {...props} job={selected} previous={!!previous}/>
      </>}
  </div>
}
