import type { LucideIcon } from 'lucide-react'
import type { MemoryGraph, StoryMemorySet } from '../../../shared/contracts/index.js'
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { BookOpen, ChevronDown, ChevronRight, FolderOpen, MapPin, Network, Search, UserRound, UsersRound, X } from 'lucide-react'
import { useStudioPresence } from '@/features/studio/components/use-studio-presence'

import { useFilterLane } from './use-filter-lane'
export function PocketEdit({title,dismiss,children,action='完成'}:{title:string;dismiss:()=>void;children:ReactNode;action?:string}){
 const [show,setShow]=useState(true)
 const node=useRef<HTMLDivElement>(null)
 const [origin]=useState(()=>document.activeElement)
 const presence=useStudioPresence(show||null,210)
 useLayoutEffect(()=>{
   const panel=node.current
   const cancel=(e:Event)=>{e.preventDefault();setShow(false)}
   panel?.addEventListener('cancel',cancel)
   const focus=node.current?.querySelector<HTMLElement>('input:not([type=file]), textarea, [contenteditable=true]')
   if(focus){focus.focus({preventScroll:true})}else node.current?.focus({preventScroll:true})
   return ()=>{panel?.removeEventListener('cancel',cancel);if(origin instanceof HTMLElement&&origin.isConnected)origin.focus({preventScroll:true})}
 },[origin])
 useLayoutEffect(()=>{if(!presence.rendered)dismiss()},[presence.rendered,dismiss])
 return createPortal(<div className="pocket-backdrop" data-phase={presence.phase} onClick={e=>{if(e.target===e.currentTarget)setShow(false)}}>
    <div className="pocket-edit studio-workspace" ref={node} role="dialog" aria-modal="true" data-native-back-dismiss="" aria-label={title} tabIndex={-1} onKeyDown={e=>{
       if(e.key==='Escape'&&!e.defaultPrevented&&!e.nativeEvent.isComposing){e.stopPropagation();e.preventDefault();setShow(false)}
       if(e.key==='Tab'){
         const a=Array.from(e.currentTarget.querySelectorAll<HTMLElement>('button:enabled,input:enabled,textarea:enabled,select:enabled,[tabindex="0"]')).filter(n=>n.offsetHeight)
         if(e.shiftKey&&a[0]===document.activeElement){e.preventDefault();a.at(-1)?.focus()}
         if(!e.shiftKey&&a.at(-1)===document.activeElement){e.preventDefault();a[0]?.focus()}
       }
    }}>
      <header><h2>{title}</h2></header>
      <div className="pocket-edit-content">{children}</div>
      <footer><button className="ink-done" onClick={()=>setShow(false)} type="button">{action}</button></footer>
    </div>
 </div>,document.body)
}
export function ToolSearch({value,set,placeholder}:{value:string;set:(s:string)=>void;placeholder:string}){
 return <label className="ink-search ink-subsearch"><Search size={24} strokeWidth={1.9}/>
   <input type="search" placeholder={placeholder} aria-label={placeholder} autoComplete="off" data-kb-reveal="off"
     value={value} onChange={e=>set(e.target.value)} onKeyDown={e=>{if(e.key==='Escape'&&value){e.stopPropagation();set('')}}}/>
   <span className="ink-field-hint" aria-hidden="true"><span>{placeholder}</span></span>
 {value&&<button type="button" aria-label="清空搜索" onPointerDown={e=>e.preventDefault()} onClick={()=>set('')}><X size={20}/></button>}
 </label>
}
type CatalogSearch={
 field:React.RefObject<HTMLInputElement>
 submit:(event:React.FormEvent<HTMLFormElement>)=>void
 clear:()=>void
}
export function MemorySearch({value,set,placeholder,catalog}:{
 value:string; set:(s:string)=>void; placeholder:string; catalog?:CatalogSearch
}){
 const own=useRef<HTMLInputElement>(null)
 const field=catalog?.field??own
 const clear=()=>{
   if(catalog)catalog.clear()
   else set('')
   field.current?.focus({preventScroll:true})
 }
 const icon=<Search size={24} strokeWidth={1.95} aria-hidden="true"/>
 const children=<>
   {catalog?<button type="submit" className="memory-search-go" aria-label="搜索" title="搜索"
     onPointerDown={e=>e.preventDefault()}>{icon}</button>:icon}
   <input ref={field} type="search" placeholder={placeholder} aria-label={catalog?'搜索本分类记忆':placeholder}
     autoComplete="off" data-kb-reveal="off" maxLength={catalog?160:undefined} enterKeyHint="search"
     value={value} onChange={e=>{const next=e.target.value;if(catalog&&!next)clear();else set(next)}}
     onKeyDown={e=>{if(e.key==='Escape'&&value&&!e.nativeEvent.isComposing){e.preventDefault();e.stopPropagation();clear()}}}/>
   <span className="ink-field-hint" aria-hidden="true"><span>{placeholder}</span></span>
   {value?<button type="button" aria-label={catalog?'清除搜索':'清空搜索'} onPointerDown={e=>e.preventDefault()}
     onClick={clear}><X size={18}/></button>:<VoiceSearch scope={'memory-'+placeholder}
       accept={text=>set(catalog?text.slice(0,160):text)}/>}
 </>
 if(catalog)return <form role="search" onSubmit={catalog.submit} className="ink-search ink-subsearch memory-search"
   onClick={e=>{if(e.target===e.currentTarget)field.current?.focus({preventScroll:true})}}>{children}</form>
 return <label className="ink-search ink-subsearch">{children}</label>
}
export function ShelfGrid({sets,loading,error,open,meta,retry}:{sets?:StoryMemorySet[];loading:boolean;error:unknown;open:(type:string,trigger:HTMLButtonElement)=>void;meta:(type:string)=>{label:string;icon:LucideIcon};retry:()=>void}){
 const [q,set]=useState('')
 const shown=(sets??[]).filter((s)=>[meta(s.memoryType).label,...s.previews].join(' ').toLowerCase().includes(q.trim().toLowerCase()))
 return <>
   <div className="ink-index-scroll">
    {error?<div className="ink-empty"><BookOpen/><strong>暂时无法读取记忆</strong><button onClick={()=>retry()}>重试</button></div>:
     !sets&&loading?<div className="ink-library">{Array.from({length:4},(_,k)=><div className="skeleton-shimmer" key={k}/>)}</div>:
     !shown.length?<div className="ink-empty"><BookOpen/><strong>{q?'没有匹配的记忆':'还没有创作记忆'}</strong>{q&&<button onClick={()=>set('')}>清除搜索</button>}</div>:
     <div className="ink-library">
      {shown.map((s)=>{
       const {label,icon:Icon}=meta(s.memoryType)
       return <button data-shelf={s.memoryType} key={s.memoryType} onClick={e=>open(s.memoryType,e.currentTarget)} type="button"
           aria-label={label+'卡片集 '+s.count+' 张'}>
         <span className="ink-library-preview">
          {s.previews?.length?<span>{s.previews.slice(0,3).join('\n')}</span>:<Icon size={28}/>}
         </span>
         <span className="ink-library-foot"><strong><Icon size={17}/>{label}</strong><span>{s.count} 张卡片</span></span>
       </button>
      })}
     </div>}
   </div>
   <MemorySearch placeholder="搜索创作记忆" value={q} set={set}/>
 </>
}
export function Relations({graph,children}:{graph:MemoryGraph;children:ReactNode}){
 const [mode,choose]=useState<'people'|'graph'>('people')
 const [keyword,filter]=useState('')
 const [selected,peek]=useState<string>()
 const nodes=graph.nodes
 const nodesById=new Map(nodes.map((n)=>[n.id,n]))
 const current=nodesById.get(selected??'')
 const edgesFor=(id:string)=>graph.edges.filter((line)=>line.source===id||line.target===id)
 const shown=nodes.filter((n)=>[n.label,n.description,...n.aliases].join('').toLowerCase().includes(keyword.trim().toLowerCase()))
 const types:Record<string,string>={character:'人物',characterCard:'人物',location:'地点',locationCard:'地点',timelineEvent:'时间线',storyArc:'故事线',foreshadowing:'伏笔',event:'事件',itemCard:'物品',item:'物品',entity:'实体'}
 return <section className="ink-relations" aria-label="小说关系网">
    <div className="ink-relation-pick">
      <span>{nodes.length} 个实体 · {graph.edges.length} 条关系</span>
      <button type="button" onClick={()=>choose(mode==='people'?'graph':'people')}>
       {mode==='people'?<Network size={17}/>:<UsersRound size={17}/>}{mode==='people'?'查看图谱':'返回列表'}
      </button>
    </div>
    {mode==='graph'?<div className="ink-graph-main">{children}</div>:<>
     <div className="ink-index-scroll">
      {shown.length?<div className="ink-library ink-network-grid">{shown.map((n)=>{
       const Icon=types[n.type]==='人物'?UserRound:types[n.type]==='地点'?MapPin:BookOpen
       return <button type="button" key={n.id} onClick={()=>peek(n.id)} aria-label={'查看'+n.label+'的关系'}>
        <span className="ink-network-glyph"><Icon size={24} strokeWidth={1.7}/></span>
        <strong>{n.label}</strong>
        <span>{types[n.type]||'实体'} · {edgesFor(n.id).length} 条关系</span>
       </button>
      })}</div>:<div className="ink-empty"><Network/><strong>没有匹配的关系</strong><button onClick={()=>filter('')}>清除搜索</button></div>}
     </div>
     <MemorySearch placeholder="搜索关系网" value={keyword} set={filter}/>
    </>}
    {current&&<PocketEdit title={current.label} dismiss={()=>peek(undefined)}>
       <p className="ink-person-note">{current.description}</p>
       <div className="ink-prefblock">
        {edgesFor(current.id).map((edge)=>{
          const other=nodesById.get(edge.source===current.id?edge.target:edge.source)
          if(!other)return null
          return <button type="button" className="ink-prefrow" key={edge.id} onClick={()=>peek(other.id)}><Network size={18}/><span>{other.label}</span><span>{edge.state||edge.type}</span><ChevronRight size={16}/></button>
        })}
       </div>
    </PocketEdit>}
 </section>
}

import { useDictationShortcut } from './use-dictation-shortcut'
import { useVoiceInput } from '@/features/studio/agent/hooks/useVoiceInput'
import { Mic, Square, Plus, Ellipsis, FileText, ListTree, NotebookPen, Settings2, PenLine, FilePlus2 } from 'lucide-react'

export function VoiceSearch({accept,settings,scope='phone-tools-search'}:{
 accept:(s:string)=>void;settings?:()=>void;scope?:string
}){
 const [message,notice]=useState('')
 const control=useVoiceInput({scopeKey:scope,disabled:false,onTranscript:accept,onNotice:notice,surface:()=>shortcut.ref.current})
 const speaking=control.status==='recording'
 const shortcut=useDictationShortcut(speaking)
 useEffect(()=>{if(!message)return;const t=setTimeout(()=>notice(''),3500);return()=>clearTimeout(t)},[message])
 return <>
   <button type="button" {...shortcut} className="voice-search" aria-label={speaking?'结束语音搜索':'语音搜索'}
     data-voice={control.status} disabled={control.active&&!speaking} onClick={e=>{
     e.preventDefault()
     if(speaking){void control.stop();return}
     if(!control.modelReady){if(settings)settings();else notice('请先在设置中安装语言包');return}
     void control.start()
   }}>{speaking?<Square size={20} fill="currentColor"/>:<Mic size={25} strokeWidth={1.85}/>}</button>
   {(message||control.active)&&<span className="voice-tip" role="status">{message||(speaking?'正在听…':'正在识别…')}</span>}
 </>
}
export function TopActions({children}:{children:ReactNode}){
 const [el,bind]=useState<HTMLElement|null>(null)
 useLayoutEffect(()=>{bind(document.querySelector<HTMLElement>('[data-pocket-actions]'))},[])
 if(!el)return null
 return createPortal(children,el)
}
export function BlankSlate({icon:Icon,title,text,onClick,action}:{icon:LucideIcon;title:string;text:string;action:string;onClick?:(()=>void)|null}){
 return <div className="ink-blank"><div><span className="ink-pictogram"><Icon size={24} strokeWidth={1.7}/></span>
  <strong>{title}</strong><p>{text}</p>{onClick&&<button type="button" onClick={onClick}>{action}</button>}</div></div>
}

export function SlidingFilters({labels,value,change,name}:{labels:string[];value:string;change:(t:string)=>void;name:string}){
 const el=useFilterLane(value,labels.join())
 return <nav ref={el} className="ink-filters ink-glide" aria-label={name}>
  <i aria-hidden="true"/>{labels.map(label=><button type="button" key={label} aria-pressed={label===value} onClick={()=>change(label)}>{label}</button>)}
 </nav>
}
export function PhoneChapters({data}:{data:DirectoryData}){
 const [filter,setFilter]=useState('章节')
 const [modal,setModal]=useState<ActionSheet|null>(null)
 const [query,setQuery]=useState('')
 const [fold,setFold]=useState<string[]>([])
 const match=(s:string)=>s.toLowerCase().includes(query.trim().toLowerCase())
 const volumes=data.volumes.map((vol)=>({...vol,items:data.chapters.filter((item)=>item.volumeId===vol.id&&(match(vol.title)||match(item.title)))})).filter((vol)=>!query.trim()||vol.items.length||match(vol.title))
 const plans=data.savedPlans.filter((item)=>match(item.title))
  return <div className="ink-chapter-page">
  <TopActions>
   <button type="button" onClick={e=>setModal({kind:"new",trigger:e.currentTarget})} aria-label="新建卷章或计划"><Plus/></button>
   <button type="button" onClick={e=>setModal({kind:"manage",trigger:e.currentTarget})} aria-label="管理卷章"><Ellipsis/></button>
  </TopActions>
  <SlidingFilters name="卷章分类" labels={['章节','计划','目录']} value={filter} change={v=>{setFilter(v);setQuery('')}}/>
  <div key={filter} className="ink-index-scroll ink-chapter-list">
   {filter==='章节'?(volumes.length?volumes.map((volume)=><section key={volume.id}>
    <div className="ink-chapter-title">
     <button aria-expanded={!fold.includes(volume.id)} onClick={()=>setFold(prev=>prev.includes(volume.id)?prev.filter(i=>i!==volume.id):prev.concat(volume.id))} type="button">
      <span>{volume.title||('第 '+volume.orderIndex+' 卷')}</span><ChevronDown size={20}/>
     </button>
     {data.onOpenVolumeSettings&&<button type="button" aria-label={'卷设置：'+volume.title} onClick={()=>data.onOpenVolumeSettings?.(volume.id)}><Settings2 size={21}/></button>}
    </div>
    <div className="ink-fold" data-folded={fold.includes(volume.id)||undefined} {...(fold.includes(volume.id)?{inert:'' as const}:{})}><div>
     {volume.items.map((item)=><div className="ink-chapter-line" key={item.id}>
      <button type="button" aria-current={item.id===data.selectedChapterId?'page':undefined} onPointerDown={()=>data.onPrepareChapter?.(item.id)} onClick={()=>data.onSelectChapter(item.id)}>
       <span>{item.title||'第 '+item.orderInVolume+' 章'}</span>
      </button>
      <button type="button" aria-label={'章节设置：'+item.title} onClick={()=>data.onOpenChapterSettings(item.id)}><Ellipsis size={22}/></button>
     </div>)}
     {!volume.items.length&&<button className="ink-small-action" type="button" onClick={()=>data.onCreateChapterInVolume?data.onCreateChapterInVolume(volume.id):data.onCreateChapter()}><Plus size={18}/>新建章节</button>}
    </div></div>
   </section>):<BlankSlate icon={BookOpen} title={query?'没找到章节':'还没有章节'} text={query?'换个关键词试试。':'从第一章开始写作。'} action="新建章节" onClick={!query?data.onCreateChapter:null}/>):
   filter==='计划'?plans.length?plans.map((plan)=><div className="ink-chapter-line" key={plan.id}>
     <button type="button" onClick={()=>data.onSelectPlan(plan.id)}><span>{plan.title||'未命名计划'}</span></button>
     <button type="button" aria-label={'计划设置：'+plan.title} onClick={()=>data.onOpenPlanSettings(plan.id)}><Ellipsis size={22}/></button>
   </div>):<BlankSlate icon={NotebookPen} title={query?'没找到计划':'还没有计划'} text={query?'换个关键词试试。':'为这部作品整理写作思路。'} action="新建计划" onClick={!query?data.onCreatePlan:null}/>:
    <BlankSlate icon={ListTree} title={data.novelTitle} text={data.chapterCountLabel+' · '+data.novelWordCountLabel} action="查看目录" onClick={data.onSelectCatalog}/>}
  </div>
  {filter!=='目录'&&<ToolSearch value={query} set={setQuery} placeholder={'搜索'+filter}/>}
  {modal&&<DirectorySheet data={data} sheet={modal} close={()=>setModal(null)}/>}
 </div>
}
import StudioMobileSheet from '@/features/studio/components/StudioMobileSheet'
import { formatNumberedChapterTitle } from '@/features/studio/lib/document-title'
import { ArrowDown, ArrowUp, FolderInput, FolderPlus, RefreshCcw, Trash2 } from 'lucide-react'
import type { ComponentProps } from 'react'
type DirectoryData=ComponentProps<typeof import('@/features/studio/components/ChapterSidebar').default>
type Volume=DirectoryData['volumes'][number]
type Chapter=DirectoryData['chapters'][number]
type Plan=DirectoryData['savedPlans'][number]
type ActionSheet={kind:'new'|'manage';trigger:HTMLElement}
type Step= {page:'home'|'new'|'plans'|'work'} | {page:'chapters'|'volume';vol:Volume} |
  {page:'chapter'|'move';item:Chapter} | {page:'plan';plan:Plan} |
  {page:'rename';what:string;title:string;save:(v:string)=>void}

function DirectorySheet({data,sheet,close}:{data:DirectoryData;sheet:ActionSheet;close:()=>void}){
 const [stack,push]=useState<Step[]>([{page:sheet.kind==='new'?'new':'home'}])
 const [draft,change]=useState('')
 const [rev,reverse]=useState(false)
 const step=stack.at(-1)!
 const focus=useRef<HTMLDivElement>(null)
 const scrollY=useRef<number[]>([])
 const lastHeight=useRef(0)
 const resize=useRef<Animation|null>(null)
 const stage=()=>{
   const el=focus.current?.closest('dialog')
   lastHeight.current=el?.getBoundingClientRect().height||0
   resize.current?.cancel()
 }
 const enter=(next:Step)=>{
   stage()
   scrollY.current[stack.length-1]=focus.current?.parentElement?.scrollTop||0
   reverse(false);push(s=>s.concat(next))
 }
 const back=()=>{stage();reverse(true);push(s=>s.length>1?s.slice(0,-1):s)}
 useLayoutEffect(()=>{
   const target=focus.current
   if(!target?.parentElement)return
   const dialog=target.closest('dialog')
   if(dialog&&lastHeight.current&&!matchMedia('(prefers-reduced-motion:reduce)').matches&&document.documentElement.dataset.studioReducedMotion!=='true'){
     const end=dialog.offsetHeight
     if(Math.abs(end-lastHeight.current)>1)resize.current=dialog.animate([{height:lastHeight.current+'px'},{height:end+'px'}],{duration:255,easing:'cubic-bezier(.22,.72,.19,1)'})
   }
   target.parentElement.scrollTop=rev?(scrollY.current[stack.length-1]||0):0
   if(step.page==='rename')target.querySelector('input')?.select()
   else target.closest('dialog')?.querySelector('h2')?.focus({preventScroll:true})
 },[step,rev,stack.length])
 const {volumes,chapters,savedPlans:plans,novelTitle}=data
 const inVolume=(id:string)=>chapters.filter(c=>c.volumeId===id)
 const planName=(p:Plan)=>p.title.trim()||'未命名计划'
 const volumeName=(v:Volume)=>v.title.trim()||'第 '+v.orderIndex+' 卷'
 const chName=(c:Chapter)=>formatNumberedChapterTitle(c.title,c.orderInVolume)
 const title=step.page==='home'?'管理卷章':step.page==='work'?novelTitle:step.page==='new'?'新建':
 step.page==='rename'?'重命名'+step.what:step.page==='plans'?'写作计划':step.page==='plan'?planName(step.plan):
 step.page==='move'?'移至其他卷':step.page==='chapter'?chName(step.item):'vol' in step?volumeName(step.vol):'管理卷章'
 return <StudioMobileSheet mode={step.page} title={title} label={title} trigger={sheet.trigger} closeLabel={'关闭'+title}
  onClose={close} goBack={stack.length>1?back:undefined}>
 {dismiss=>{
   const row=(Icon:LucideIcon,name:string,run:(()=>void)|undefined,extra:{level?:boolean;danger?:boolean;note?:string;id?:string;current?:boolean}={})=>
     run?<button key={extra.id||name} className="ink-command" type="button" onClick={run} data-danger={extra.danger||undefined}
       aria-current={extra.current?'page':undefined}><Icon size={21} strokeWidth={1.75}/>
       <span>{name}{extra.note&&<small>{extra.note}</small>}</span>{extra.level&&<ChevronRight size={18}/>}</button>:null
   const call=(Icon:LucideIcon,name:string,fn?:(()=>void),danger=false)=>row(Icon,name,fn?()=>dismiss(fn):undefined,{danger})
   const edit=(what:string,title:string,save?:(v:string)=>void)=>save&&row(PenLine,'重命名',()=>{change(title);enter({page:'rename',what,title,save})},{level:true})
   function actions(){
     switch(step.page){
       case 'new':return <>
          {call(FilePlus2,'新建章节',data.onCreateChapter)}
          {call(FolderPlus,'新建卷',data.onCreateVolume)}
          {call(NotebookPen,'新建计划',data.onCreatePlan)}
       </>
       case 'home':return <>
         <div className="ink-volume-overview">
           <div><strong>{novelTitle}</strong><small>{volumes.length} 卷 · {chapters.length} 章 · {data.novelWordCountLabel}</small></div>
           <button type="button" aria-label="作品管理" onClick={()=>enter({page:'work'})}><Ellipsis size={22}/></button>
         </div>
         <div className="ink-section-bar"><h3>全部卷章</h3><button type="button" onClick={()=>enter({page:'new'})} aria-label="新建卷章或计划"><Plus size={21}/></button></div>
         {volumes.map(vol=><div className="ink-volume-row" key={vol.id}>
           {row(FolderOpen,volumeName(vol),()=>enter({page:'chapters',vol}),{note:'第 '+vol.orderIndex+' 卷 · '+inVolume(vol.id).length+' 章'})}
           <button type="button" aria-label={'卷操作：'+volumeName(vol)} onClick={()=>enter({page:'volume',vol})}><Ellipsis size={21}/></button>
         </div>)}
         {!volumes.length&&call(FolderPlus,'新建卷',data.onCreateVolume)}
         <div className="ink-catalog-links">
           {row(NotebookPen,'写作计划',()=>enter({page:'plans'}),{level:true,note:plans.length?plans.length+' 个计划':undefined})}
           {call(ListTree,'查看目录',data.onSelectCatalog)}
         </div>
       </>
       case 'work':return <>
          {call(Settings2,'作品设置',data.onOpenNovelSettings)}
          {edit('作品',novelTitle,data.onRenameNovelTitle)}
          {call(RefreshCcw,'刷新目录',data.onRefreshTree)}
          {call(ListTree,'查看目录',data.onSelectCatalog)}
       </>
       case 'volume':{
         const {vol}=step
         return <>
          {row(BookOpen,'浏览章节',()=>enter({page:'chapters',vol}),{level:true})}
          {call(Settings2,'卷设置',data.onOpenVolumeSettings&&(()=>data.onOpenVolumeSettings!(vol.id)))}
          {call(FilePlus2,'在此卷新建章节',data.onCreateChapterInVolume&&(()=>data.onCreateChapterInVolume!(vol.id)))}
          {edit('卷',vol.title,data.onRenameVolumeTitle&&((v)=>data.onRenameVolumeTitle!(vol.id,v)))}
          {volumes.length>1&&call(Trash2,'删除卷',data.onRequestDeleteVolume&&(()=>data.onRequestDeleteVolume!(vol.id)),true)}
         </>
       }
       case 'chapters':{
         const {vol}=step
         const list=inVolume(vol.id)
         return <>
           <div className="ink-section-bar"><h3>第 {vol.orderIndex} 卷 · {list.length} 章</h3>
             {data.onOpenVolumeSettings&&<button type="button" aria-label="卷设置" onClick={()=>dismiss(()=>data.onOpenVolumeSettings?.(vol.id))}><Settings2 size={21}/></button>}
           </div>
           {list.map(item=><div className="ink-volume-row" key={item.id}>
             {row(FileText,chName(item),()=>dismiss(()=>data.onSelectChapter(item.id)),{current:item.id===data.selectedChapterId})}
             <button aria-label={'章节操作：'+chName(item)} type="button" onClick={()=>enter({page:'chapter',item})}><Ellipsis size={21}/></button>
           </div>)}
           {call(Plus,'新建章节',data.onCreateChapterInVolume?()=>data.onCreateChapterInVolume!(vol.id):data.onCreateChapter)}
         </>
       }
       case 'chapter':{
         const {item}=step
         const {id,volumeId,orderInVolume:idx}=item
         return <>
           {call(FileText,'打开章节',()=>data.onSelectChapter(id))}
           {call(Settings2,'章节设置',()=>data.onOpenChapterSettings(id))}
           {edit('章节',item.title,data.onRenameChapterTitle&&(v=>data.onRenameChapterTitle!(id,v)))}
           {data.onMoveChapter&&volumeId&&<>
             {idx>1&&call(ArrowUp,'上移一章',()=>void data.onMoveChapter!(id,volumeId,idx-1))}
             {idx<inVolume(volumeId).length&&call(ArrowDown,'下移一章',()=>void data.onMoveChapter!(id,volumeId,idx+1))}
             {volumes.length>1&&row(FolderInput,'移至其他卷',()=>enter({page:'move',item}),{level:true})}
           </>}
           {call(Trash2,'删除章节',data.onRequestDeleteChapter&&(()=>data.onRequestDeleteChapter!(id)),true)}
         </>
       }
       case 'move':return volumes.filter(vol=>vol.id!==step.item.volumeId).map(vol=>
         row(FolderInput,volumeName(vol),()=>dismiss(()=>void data.onMoveChapter?.(step.item.id,vol.id,inVolume(vol.id).length+1)),{id:vol.id,note:'移到该卷末尾'}))
       case 'plans':return <>
         <div className="ink-section-bar"><h3>{plans.length} 个计划</h3>
           <button type="button" aria-label="新建计划" onClick={()=>dismiss(data.onCreatePlan)}><Plus size={21}/></button>
         </div>
         {plans.map(plan=><div className="ink-volume-row" key={plan.id}>
           {row(NotebookPen,planName(plan),()=>dismiss(()=>data.onSelectPlan(plan.id)),{note:plan.planKind==='outline'?'大纲':plan.planKind==='detail'?'细纲':undefined})}
           <button type="button" aria-label={'计划操作：'+planName(plan)} onClick={()=>enter({page:'plan',plan})}><Ellipsis size={21}/></button>
         </div>)}
         {!plans.length&&<p className="ink-plan-none">还没有写作计划</p>}
       </>
       case 'plan':{
         const {plan}=step
         const {id}=plan
         const index=plans.findIndex(p=>p.id===id)
         const parent=plans.find(p=>plan.parentPlanId&&p.backendArtifactId===plan.parentPlanId&&p.planKind==='outline')
         return <>
           {call(NotebookPen,'打开计划',()=>data.onSelectPlan(id))}
           {call(Settings2,'计划设置',()=>data.onOpenPlanSettings(id))}
           {edit('计划',plan.title,data.onRenamePlanTitle&&((v)=>data.onRenamePlanTitle!(id,v)))}
           {plan.planKind==='outline'&&plan.backendArtifactId&&data.onCreatePlanKind&&call(FilePlus2,'新建关联细纲',()=>data.onCreatePlanKind!('detail',plan.backendArtifactId!))}
           {parent&&call(BookOpen,'查看父大纲',()=>data.onSelectPlan(parent.id))}
           {data.onMovePlan&&index>0&&call(ArrowUp,'上移计划',()=>void data.onMovePlan!(id,index))}
           {data.onMovePlan&&index+1<plans.length&&call(ArrowDown,'下移计划',()=>void data.onMovePlan!(id,index+2))}
           {call(Trash2,'删除计划',data.onRequestDeletePlan&&(()=>data.onRequestDeletePlan!(id)),true)}
         </>
       }
       case 'rename':return <form className="ink-title-edit" onSubmit={e=>{e.preventDefault();const v=draft.trim();if(v&&v!==step.title)dismiss(()=>step.save(v));else if(v)back()}}>
         <input aria-label="名称" value={draft} maxLength={160} onChange={e=>change(e.target.value)} autoComplete="off" enterKeyHint="done"/>
         <button type="submit" disabled={!draft.trim()}>保存</button>
       </form>
     }
   }
   return <div key={stack.length} ref={focus} className="ink-action-list" data-reverse={rev||undefined}>{actions()}</div>
 }}
 </StudioMobileSheet>
}
