import { usePublicStyles } from './use-public-styles'
import { UserRound } from 'lucide-react'
import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { StyleGroup, StyleRow } from './StyleShelf'
import type { PersonalStyle, PublicationAction, PublishedStyle, StyleLearningView, StyleLearningWorkspace } from '../../../../shared/contracts/style-learning'
import { changePersonalStyleApi, changePublicationApi, changeStyleLearningApi, getPersonalStyleRules } from '../style-learning-api'
import { LibraryDialog } from './LibraryDialog'

function usePublication(novelId: string, done: () => void) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (input: PublicationAction) => changePublicationApi(novelId, input),
    onSuccess: async (_result, input) => {
      await Promise.all([
        client.invalidateQueries({queryKey: ['studio', novelId, 'style-learning']}),
        input.action === 'publish' || input.action === 'withdraw'
          ? client.invalidateQueries({predicate: query => query.queryKey[0] === 'studio' && query.queryKey[2] === 'public-styles'})
          : client.invalidateQueries({queryKey: ['studio', novelId, 'public-styles']}),
      ])
      done()
    },
  })
}

function Byline({ author }: { author: string }) {
  return <span className="inline-flex min-w-0 items-center gap-1" title={'作者 ' + author}>
    <UserRound size={13} className="shrink-0" aria-hidden/><span className="sr-only">作者 </span>
    <span className="truncate">{author}</span>
  </span>
}

function RuleList({ rules }: Pick<PublishedStyle, 'rules'>) {
  return <div className="studio-style-rules scrollbar-none">
    {rules.map((item, i) => <div key={i}>
      <h3>{item.dimension}</h3><p>{item.rule}</p>
    </div>)}
  </div>
}

export function PublishStyleDialog({ novelId, job, existing, onBack }: {
  novelId: string; job: StyleLearningView; existing?: { id: string; title: string }; onBack: () => void
}) {
  const [title, setTitle] = useState(() => [...new Set(job.rules.map(r => r.dimension))].slice(0, 2).join(' · '))
  const change = usePublication(novelId, onBack)
  return <LibraryDialog title={existing ? '撤回公开' : '公开文笔'} busy={change.isPending} onBack={onBack} onClose={onBack}>{() => <>
    {existing ? <p>撤回「{existing.title}」后，其他人将无法查看或继续使用这个版本。已经写好的内容会保留。</p> : <>
      <label className="block space-y-2"><span>公开名称</span>
        <input value={title} maxLength={48} onChange={e => setTitle(e.target.value)}/>
      </label>
      <p className="my-4 text-[13px] leading-relaxed text-[var(--text-secondary)]">其他用户能看到你的昵称、文笔名称和下方规则，也可以在自己的作品里使用这些规则。原文、引文和学习记录仅自己可见。</p>
      <RuleList rules={job.rules}/>
    </>}
    {change.error && <p role="alert">{change.error.message}</p>}
    <div className="studio-library-actions">
      <button className="studio-library-plain" disabled={change.isPending} onClick={onBack}>取消</button>
      <button className="studio-library-primary" disabled={change.isPending || !existing && !title.trim()}
        onClick={() => change.mutate(existing ? { action:'withdraw', id:existing.id }
          : { action:'publish', jobId: job.id, revision:job.revision, title, consent:true })}>
        {existing ? '确认撤回' : '确认公开'}
      </button>
    </div>
  </>}</LibraryDialog>
}

export function PersonalStyleDialog({ novelId, item, enabled, currentName, close }: {
  novelId: string; item: PersonalStyle; enabled: boolean; currentName?: string; close: () => void
}) {
  const client = useQueryClient()
  const { result, enabled: using } = item
  const detail = useQuery({
    queryKey: ['studio', novelId, 'personal-style', result?.jobId, result?.revision],
    queryFn: () => getPersonalStyleRules(novelId, result!.jobId),
    enabled: !!result, retry: false, gcTime: 0,
  })
  const change = useMutation({
    mutationFn: (job: NonNullable<PersonalStyle['result']>) => changePersonalStyleApi(novelId, {
      action: using ? 'remove' : 'apply', jobId: job.jobId, revision: job.revision,
    }),
    onSuccess: close,
    onSettled: () => client.invalidateQueries({ queryKey: ['studio', novelId, 'style-learning'] }),
  })
  return <LibraryDialog title={item.name} busy={change.isPending} onClose={close}>{dismiss => <>
    <p className="mb-3 text-[13px] text-[var(--text-secondary)]">来自《{item.novelTitle}》</p>
    {!result ? <p>{item.withdrawn ? '这份文笔的公开来源已撤回。' : '请在来源作品中完成学习。'}</p>
      : detail.error ? <p role="alert">{detail.error.message}</p>
      : detail.data ? <RuleList rules={detail.data.rules}/> : <p>正在读取…</p>}
    {result && !enabled && <p>请在更多设置中开启文笔库。</p>}
    {change.error && <p role="alert">{change.error.message}</p>}
    <div className="studio-library-actions">
      <button className="studio-library-plain" disabled={change.isPending} onClick={dismiss}>取消</button>
      {result ? <button className={using ? 'studio-library-plain bg-[var(--surface-muted)]' : 'studio-library-primary'}
        title={!using && currentName ? '替换当前使用的「' + currentName + '」' : undefined}
        disabled={change.isPending || (!using && (!enabled || !detail.data || !!detail.error))}
        onClick={() => change.mutate({ jobId: result.jobId, revision: detail.data?.revision ?? result.revision })}>
        {using ? '停止使用' : currentName ? '改用此文笔' : '用于本作品'}
      </button> : <a className="studio-library-primary" href={'/studio/novel/' + encodeURIComponent(item.novelId)}>前往来源作品</a>}
    </div>
  </>}</LibraryDialog>
}

export function PublicStyles({novelId, workspace, currentName}: {
  novelId: string; workspace: StyleLearningWorkspace; currentName?: string
}) {
  const { privateStyleEnabled: enabled, applied } = workspace
  const client = useQueryClient()
  const [selected, setSelected] = useState<string>()
  const feed = usePublicStyles(novelId)
  const change = usePublication(novelId, () => setSelected(undefined))
  const all = feed.data?.pages.flatMap(page => page.items) ?? []
  const items = applied ? [applied, ...all.filter(s => s.id !== applied.id)] : all
  const detail = items.find(s => s.id === selected)
  const ownStyle = (item: PublishedStyle | undefined) => {
    const sourceId = item?.mine?.sourceId
    if (!sourceId) return
    const sample = workspace.samples.find(sample => sample.sourceId === sourceId)
    if (sample) {
      const jobs = workspace.jobs.filter(job => job.profileId === sample.id && job.status === 'ready' && job.rules.length > 0)
      const job = jobs.find(job => job.enabled) ?? jobs[0]
      if (job) return { kind: 'local' as const, job, enabled: job.enabled }
    }
    const personal = workspace.otherStyles?.find(style => style.sourceId === sourceId)
    if (personal?.result) return { kind: 'personal' as const, job: personal.result, enabled: personal.enabled }
  }
  const own = ownStyle(detail)
  const using = detail?.mine ? !!own?.enabled : applied?.id === selected
  const ownChange = useMutation({
    mutationFn: async (target: NonNullable<ReturnType<typeof ownStyle>>) => {
      if (target.kind === 'local') await changeStyleLearningApi(novelId, target.job.id, target.enabled
        ? { action: 'disable', revision: target.job.revision }
        : { action: 'enable', revision: target.job.revision, rules: target.job.rules })
      else await changePersonalStyleApi(novelId, { action: target.enabled ? 'remove' : 'apply', jobId: target.job.jobId, revision: target.job.revision })
    },
    onSuccess: () => setSelected(undefined),
    onSettled: () => client.invalidateQueries({queryKey: ['studio', novelId, 'style-learning']}),
  })
  const close = () => { setSelected(undefined); change.reset(); ownChange.reset() }
  const busy = change.isPending || ownChange.isPending
  return <StyleGroup title="公开文笔" count={feed.isSuccess && !feed.hasNextPage ? items.length : undefined}>
    {items.map(item => <StyleRow key={item.id} title={item.title} onOpen={() => setSelected(item.id)}
      active={enabled && (item.mine ? !!ownStyle(item)?.enabled : item.id === applied?.id)} info={<>
        <Byline author={item.author}/>
        {item.mine && <span className="shrink-0">· 我的文笔 · 已公开</span>}
        <span className="shrink-0">· {item.rules.length} 条规则</span>
      </>}/>)}
    {feed.isError ? <button className="studio-library-plain" onClick={() => void feed.refetch()}>重新加载文笔</button> :
      !items.length && <p className="studio-style-empty">{feed.isPending ? '正在读取…' : '暂无公开文笔'}</p>}
    {feed.hasNextPage && <button className="studio-library-plain" disabled={feed.isFetchingNextPage}
      onClick={() => void feed.fetchNextPage()}>查看更多</button>}
    {detail && <LibraryDialog title={detail.title} onClose={close} busy={busy}>{dismiss => <>
      <p className="mb-3 flex gap-1 text-[13px] text-[var(--text-secondary)]"><Byline author={detail.author}/>{detail.mine && <span>· 我的文笔 · 已公开</span>}</p>
      <RuleList rules={detail.rules}/>
      {!enabled && <p>请在更多设置中开启文笔库。</p>}
      {change.error && <p role="alert">{change.error.message}</p>}
      {ownChange.error && <p role="alert">{ownChange.error.message}</p>}
      <div className="studio-library-actions">
        <button className="studio-library-plain" disabled={busy} onClick={dismiss}>取消</button>
        <button className={using ? 'studio-library-plain bg-[var(--surface-muted)]' : 'studio-library-primary'}
          title={!using && currentName ? '替换当前使用的「' + currentName + '」' : undefined}
          disabled={busy || !using && !enabled || Boolean(detail.mine && !own)}
          onClick={() => detail.mine ? own && ownChange.mutate(own) : change.mutate({action:using ? 'remove' : 'apply', id:detail.id})}>
          {using ? '停止使用' : currentName ? '改用此文笔' : '用于本作品'}
        </button>
      </div>
    </>}</LibraryDialog>}
  </StyleGroup>
}
