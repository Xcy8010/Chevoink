import type { MergeSource, StyleLearningWorkspace } from '../../../../shared/contracts/style-learning'
import { usePublicStyles } from './use-public-styles'

export default function StyleMergePicker({ novelId, workspace, selected, disabled, choose }: {
  novelId:string; workspace:StyleLearningWorkspace; selected:MergeSource[]; disabled:boolean
  choose:(next:MergeSource[])=>void
}) {
  const catalog=usePublicStyles(novelId)
  const mine=workspace.samples.flatMap(sample=>{
    const history=workspace.jobs.filter(job=>job.profileId===sample.id && job.status==='ready' && job.rules.length)
    const job=history.find(item=>item.enabled) ?? history[0]
    return job ? [{name:sample.name,job}] : []
  })
  // An author's published snapshot is listed in the library but must not be
  // selected a second time as a public merge source.
  const items=catalog.data?.pages.flatMap(page=>page.items).filter(item=>!item.mine)??[]
  const others = workspace.otherStyles?.filter(item => item.result) ?? []
  const row=(item:MergeSource,title:string,detail:string)=>{
    const checked=selected.some(s=>s.id===item.id)
    return <label key={item.id} className="studio-merge-source">
      <input type="checkbox" checked={checked} disabled={disabled || (!checked && selected.length>=12)}
        onChange={()=>choose(checked?selected.filter(s=>s.id!==item.id):[...selected,item])}/>
      <span className="min-w-0 flex-1 truncate" title={title}>{title}</span>
      <span className="max-w-[42%] truncate text-xs text-[var(--text-secondary)]" title={detail}>{detail}</span>
    </label>
  }
  return <div>
    <div className="studio-merge-sources">
      <h3>我的文笔</h3>
      {mine.map(({name,job})=>row({kind:'mine',id:job.id,revision:job.revision},name,
        (job.enabled?'使用中 · ':'')+job.rules.length+' 条规则'))}
      {others.map(({name, novelTitle, result}) => result && row({ kind:'personal', id:result.jobId, revision:result.revision },
        name, '《' + novelTitle + '》'))}
      {!mine.length && !others.length && <p>还没有学好的文笔</p>}
      <h3>公开文笔</h3>
      {items.map(item=>row({kind:'public',id:item.id},item.title,item.author))}
      {catalog.isError ? <button type="button" className="studio-library-plain" onClick={()=>void catalog.refetch()}>重新加载公开文笔</button> :
        !items.length && !catalog.hasNextPage && <p>{catalog.isPending?'正在读取…':'暂无公开文笔'}</p>}
      {catalog.hasNextPage && <button type="button" className="studio-library-plain" disabled={catalog.isFetchingNextPage}
        onClick={()=>void catalog.fetchNextPage()}>查看更多</button>}
    </div>
    <div className="mt-2 text-xs text-[var(--text-secondary)]" aria-live="polite">{selected.length===0?'至少选择 2 份文笔':
      selected.length===12?'已选 12 份，已达本次上限':'已选 '+selected.length+' 份'+(selected.length===1?'，再选 1 份':'')}</div>
  </div>
}
