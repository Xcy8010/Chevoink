import { isStudioPocketViewport } from '@/lib/handheld'
import { TopActions, BlankSlate, SlidingFilters, ToolSearch } from '@/features/studio/Handheld'
import { LibraryTip } from './LibraryTip'
import { useState } from 'react'
import { skipToken, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, Import, LoaderCircle, MoreHorizontal, Plus, Search, Wrench } from 'lucide-react'
import type { AgentSkillListItem, ResearchWorkbenchPayload, StudioPayload } from '../../../../shared/contracts'
import type { AgentModelSelection } from '../../../../shared/contracts/agent-model-assignments'
import { cn } from '@/lib/utils'
import { useToast } from '@/components/ui/toast-context'
import { acceptSkillShareInviteApi, declineSkillShareInviteApi, getNovelSkills, getResearchWorkbenchApi, listSkillShareInvitesApi, updateAgentDataControlApi, updateNovelSkill } from '../api'
import { getStyleWorkspace } from '../style-learning-api'
import SkillManagerDialog from './SkillManagerDialog'
import StudioPaneSkeleton from './StudioPaneSkeleton'
import StyleLearningDialog from './StyleLearningDialog'
import { MyStyles } from './StyleShelf'
import { currentStyleName } from './style-display'
import { PersonalStyleDialog, PublicStyles } from './PublicStyles'
import { LibraryDialog } from './LibraryDialog'

const action = 'inline-flex min-h-9 min-w-8 items-center justify-center gap-1.5 rounded-lg px-2 text-xs text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-muted)] hover:text-[var(--text-primary)] max-md:min-h-11'
const preferences = {
  privateStyleEnabled: {
    label: '在本作品使用文笔库',
    on: '写正文、对白或改稿时，AI 会参考本作品启用的文笔规则。例如，你启用了短对白，续写时就会减少冗长的对话。',
    off: '本作品不再使用这些规则，也不能开始或继续学习。原文和学习结果会保留，已写好的章节不会改变。',
  },
  qualityTelemetryEnabled: {
    label: '检查行文自然度时参考我的评价',
    on: '检查本作品时，会按问题类型统计你过去采纳或拒绝建议的次数。例如，同类建议评价满 3 次，且大多被拒绝时，AI 会降低对这类判断的把握。',
    off: '新检查不参考这些次数，仍会对照正文和前文。已有评价、审稿结果和正文都会保留。',
  },
  productAnalyticsEnabled: {
    label: '允许统计本作品的功能使用情况',
    on: '记录功能版本、使用次数和结果，例如发布前三章、七天后继续写作。记录关联你的用户 ID 和作品 ID，统计数据不保存正文。',
    off: '停止这部作品的后续使用统计，退出正在进行的功能统计。已有记录会保留，作品、额度和其他作品的设置不受影响。',
  },
}
function Preference({ novelId, id, checked }: {
  novelId: string; id: keyof typeof preferences; checked: boolean
}) {
  const client = useQueryClient()
  const toast = useToast()
  const change = useMutation({
    mutationFn: (value: boolean) => updateAgentDataControlApi(novelId, { [id]: value }),
    onSuccess: data => {
      client.setQueryData<ResearchWorkbenchPayload>(['studio', novelId, 'research-workbench'], old =>
        old && { ...old, dataControl: { ...old.dataControl, [id]: data[id], updatedAt: data.updatedAt } })
      if (id === 'privateStyleEnabled') void client.invalidateQueries({queryKey: ['studio', novelId, 'style-learning']})
    },
    onError: (cause: Error) => toast.error(cause.message),
  })
  const copy = preferences[id]
  return <div className="studio-style-setting">
    <div className="flex min-h-14 items-center gap-1">
      <label className="cursor-pointer" htmlFor={id}>{copy.label}</label>
      <LibraryTip label={copy.label + '的说明'}>
        <p><strong>开启后</strong> {copy.on}</p>
        <p className="mt-1.5"><strong>关闭后</strong> {copy.off}</p>
      </LibraryTip>
      <label className="ml-auto flex min-h-11 min-w-9 cursor-pointer items-center justify-end">
        <input type="checkbox" id={id} checked={change.isPending ? change.variables : checked} disabled={change.isPending}
          onChange={event => change.mutate(event.target.checked)}/>
      </label>
    </div>
  </div>
}

export default function SkillsPanel({ novelId, chapters, model, className }: {
  novelId: string; chapters: StudioPayload['chapters']; model?: AgentModelSelection; className?: string
}) {
  const client = useQueryClient()
  const toast = useToast()
  const [dialog, open] = useState<'create'|'import'|'settings'|AgentSkillListItem|null>(null)
  const { data: library } = useQuery<boolean>({ queryKey: ['studio-skills-library-tab'], queryFn: skipToken, initialData: false })
  const [sampleId, select] = useState<string>()
  const [search, setSearch] = useState('')
  const key = ['studio', novelId, 'skills']
  const skills = useQuery({ queryKey: key, queryFn: () => getNovelSkills(novelId), refetchOnMount: 'always' })
  const settings = useQuery({ queryKey: ['studio', novelId, 'research-workbench'], queryFn: () => getResearchWorkbenchApi(novelId), enabled: dialog === 'settings' })
  const invites = useQuery({ queryKey: ['agent', 'skill-share-invites'], queryFn: listSkillShareInvitesApi, staleTime: 30000 })
  const styles = useQuery({ queryKey: ['studio', novelId, 'style-learning'], queryFn: () => getStyleWorkspace(novelId), enabled: library, staleTime: 0,
    refetchInterval: q => q.state.data?.jobs.some(j => ['processing', 'queued', 'analyzing'].includes(j.status)) ? 3000 : false })
  const edit = useMutation({
    mutationFn: (run: () => Promise<unknown>) => run(),
    onError: (error: Error) => toast.error(error.message),
  })
  const toggle = useMutation({
    mutationFn: (skill: AgentSkillListItem) => updateNovelSkill(novelId, skill.id, { enabled: !skill.enabled }),
    onSuccess: data => client.setQueryData(key, data),
    onError: (error: Error) => toast.error(error.message),
  })
  const visible = (skills.data?.items ?? []).filter(item => item.name.toLowerCase().includes(search.trim().toLowerCase()))
  const work = settings.data
  const other = styles.data?.otherStyles?.find(item => item.id === sampleId)
  return <section className={cn('flex h-full min-h-0 flex-col bg-[var(--surface-default)] text-[var(--text-primary)]', className)} aria-label="作品技能">
    {(typeof window!=="undefined"&&isStudioPocketViewport())?<>
  <TopActions>
    <button type="button" aria-label={library?'新建文笔':'新建技能'} onClick={()=>library?select('new'):open('create')}><Plus/></button>
    <button type="button" aria-label="更多设置" onClick={()=>open('settings')}><MoreHorizontal/></button>
  </TopActions>
  <div className="ink-skills-switch">
   <SlidingFilters name="作品技能分类" labels={['技能','文笔库']} value={library?'文笔库':'技能'} change={s=>client.setQueryData(['studio-skills-library-tab'],s==='文笔库')}/>
   {!library&&<button className="ink-import" aria-label="导入技能" onClick={()=>open('import')} type="button"><Import size={20}/>导入</button>}
  </div>
  </>:<header className="flex shrink-0 flex-wrap items-center gap-1 px-3 pb-2 pt-3">
      <div className="studio-library-tabs mr-auto bg-[var(--surface-muted)]" data-library={library}>
        {['技能','文笔库'].map((label,i) => <button key={label} aria-pressed={library === Boolean(i)} onClick={() => {
          client.setQueryData(['studio-skills-library-tab'], Boolean(i))
        }}
          className={cn('rounded-[7px] text-[13px]', library === Boolean(i) ? 'font-medium' : 'text-[var(--text-secondary)]')}>{label}</button>)}
      </div>
      <button className={action} onClick={() => library ? select('new') : open('create')}><Plus size={16}/>{library ? '新建文笔' : '新建'}</button>
      {!library && <button className={action} onClick={() => open('import')}><Import size={15}/>导入</button>}
      <button aria-label="更多设置" className={action} onClick={() => open('settings')}><MoreHorizontal size={17}/></button>
    </header>}
    <div key={String(library)} className="studio-library-page flex min-h-0 flex-1 flex-col">
    {library ? <div className="scrollbar-none min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 pb-4">
      {styles.isPending ? <StudioPaneSkeleton label="正在读取文笔库"/> : styles.error ?
        <button className={action} onClick={() => void styles.refetch()}>读取失败，重新加载</button> : <>
          <MyStyles workspace={styles.data} select={select}/>
          <PublicStyles novelId={novelId} workspace={styles.data} currentName={currentStyleName(styles.data)}/>
        </>}
    </div> : <>
      {(typeof window!=="undefined"&&isStudioPocketViewport())?<ToolSearch value={search} set={setSearch} placeholder="搜索技能"/>:<label className="mx-3 mb-1 mt-1 flex h-9 shrink-0 items-center gap-2 rounded-[10px] bg-[var(--studio-inset-bg)] px-3 text-[var(--text-secondary)]">
        <Search size={15}/><input type="search" aria-label="搜索技能" placeholder="搜索技能" value={search} onChange={e => setSearch(e.target.value)} className="min-w-0 flex-1 bg-transparent text-[13px] outline-none"/>
      </label>}
      <div className="scrollbar-none min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 pb-4">
        {invites.data?.received.filter(i => i.status === 'pending').map(i => <div key={i.id} className="border-b border-[var(--border-subtle)] py-3 text-sm">
          <p>{i.counterpart.nickname} 分享了「{i.skillName}」</p>{i.message}
          <button disabled={edit.isPending} className={action} onClick={() => edit.mutate(async () => {
            const result = await acceptSkillShareInviteApi(i.id, novelId)
            client.setQueryData(key, result.skills)
            client.setQueryData(['agent','skill-share-invites'], result.invites)
          })}>安装</button><button disabled={edit.isPending} className={action} onClick={() => edit.mutate(async () => client.setQueryData(['agent','skill-share-invites'], await declineSkillShareInviteApi(i.id)))}>拒绝</button>
        </div>)}
        {skills.isPending ? <StudioPaneSkeleton label="正在读取技能"/> : skills.error ? <button className={action} onClick={() => void skills.refetch()}>读取失败，重新加载</button> :
          !visible.length && ((typeof window!=="undefined"&&isStudioPocketViewport())?<BlankSlate icon={Wrench} title={search?"没有找到相关技能":"还没有技能"} text={search?"换个关键词试试。":"新建或导入技能，留给这部作品使用。"} onClick={search?null:()=>open("create")} action="新建技能"/>:<p className="py-8 text-center text-sm text-[var(--text-secondary)]">{search ? '没有找到相关技能' : '还没有技能'}</p>)}
        {[false,true].map(builtin => {
          const items = visible.filter(item => (item.source === 'builtin') === builtin)
          return items.length > 0 && <section key={String(builtin)}>
            <h3 className="px-2 pb-1 pt-4 text-xs text-[var(--text-tertiary)]">{builtin ? '内置技能' : '我的技能'}</h3>
            {items.map(item => <div className="flex min-h-12 items-center gap-2 rounded-[10px] px-2 transition-colors hover:bg-[var(--surface-muted)]" key={item.id}>
              <button aria-haspopup="dialog" onClick={() => open(item)} className="studio-skill-name flex min-h-12 min-w-0 flex-1 items-center gap-3 text-left text-sm">
                <Wrench size={16} strokeWidth={1.7} className="shrink-0 text-[var(--text-secondary)]"/><span className="truncate">{item.name}</span>
              </button>
              {item.status === 'active' ? <button role="switch" aria-checked={item.enabled} aria-label={item.name} disabled={toggle.isPending} onClick={() => toggle.mutate(item)} className="flex h-11 w-11 items-center justify-end">
                <span className={cn('relative h-5 w-8 rounded-full transition-colors motion-reduce:transition-none',
                  item.enabled ? 'bg-[var(--surface-contrast)]' : 'bg-[var(--border-strong)]')}>
                  <span className={cn('absolute left-0.5 top-0.5 flex h-4 w-4 items-center justify-center rounded-full transition-transform motion-reduce:transition-none',
                    item.enabled ? 'translate-x-3 bg-[var(--text-contrast)] text-[var(--surface-contrast)]' : 'bg-[var(--surface-default)] text-[var(--text-primary)]')}>
                    {toggle.isPending && toggle.variables.id === item.id ? <LoaderCircle size={11} className="animate-spin"/> : item.enabled && <Check size={11} strokeWidth={2.4}/>}
                  </span>
                </span>
              </button> : <button className={action} onClick={() => open(item)}>{item.status === 'draft' ? '草稿' : '查看'}</button>}
            </div>)}
          </section>
        })}
      </div>
    </>}
    </div>
    {dialog === 'settings' ? <LibraryDialog title="更多设置" onClose={() => open(null)}>{() => <>
      {settings.error ? <button onClick={() => void settings.refetch()}>重新加载</button> : !work ? '正在读取…' : <>
        {(Object.keys(preferences) as (keyof typeof preferences)[]).map(id =>
          <Preference key={id} novelId={novelId} id={id} checked={work.dataControl[id]}/>)}
        {work.dossier && <details className="py-3"><summary>创作调研 · {work.dossier.genre}</summary><p>{work.dossier.readerPromise}</p><p>{work.dossier.abandonmentRisks.join('；')}</p></details>}
        {work.prototype && <p>前三章构思 · {work.prototype.directions.length} 个方向</p>}
        {!!skills.data?.recentRuns.length && <details className="py-3"><summary>最近使用</summary>{skills.data.recentRuns.slice(0,5).map(run => <p key={run.runId} className="py-1">{run.selected.map(s => s.name).join('、') || '未使用技能'}</p>)}</details>}
      </>}
    </>}</LibraryDialog> : dialog && <SkillManagerDialog novelId={novelId} skill={typeof dialog === 'object' ? dialog : null} importMode={dialog === 'import'} onClose={() => open(null)} onPayload={next => client.setQueryData(key, next)}/>}
    {other && styles.data ? <PersonalStyleDialog novelId={novelId} item={other} enabled={styles.data.privateStyleEnabled}
      currentName={currentStyleName(styles.data)} close={() => select(undefined)}/> : sampleId && <StyleLearningDialog novelId={novelId} initialId={sampleId} chapters={chapters}
      model={model?.reasoningEffort ? { modelTier: model.modelTier, customModelId: model.customModelId ?? null, reasoningEffort: model.reasoningEffort } : undefined} onClose={() => select(undefined)}/>}
  </section>
}
