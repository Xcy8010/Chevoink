import { FoldAction, FoldActions } from './mobile/FoldActions'
import { useContext, useLayoutEffect, useRef } from 'react'
import { useNavigate } from 'react-router-dom'
import { MessageUnreadContext } from '@/components/layout/message-unread-context'
import { useRailSlide } from '@/components/layout/use-rail-slide'
import { useMoreDrag } from './MoreDrag'
import { ChevronRight, Search, X, PencilLine, BookOpen, Brain, Image as Cover, Wand2, Bot, Settings, Eye, Folder } from 'lucide-react'
import { useToolArtwork } from './use-tool-artwork'
import { tabs, type Pocket } from './use-pocket-navigation'
import { VoiceSearch } from '@/features/studio/Handheld'

import { Mark } from './PocketIcon'
export { Mark } from './PocketIcon'
const tools=[
 ['chapters','卷章'],['context','记忆'],['cover','封面工坊'],['skills','作品技能'],
 ['operations','Agent 操作'],['meta','作品设置'],['preview','预览阅读'],['manage','作品操作'],
 ['home','社区首页','/'],['discover','发现好书','/discover'],['community','社区帖子','/community'],['messages','我的消息','/messages'],
]
const fallbackIcons=[BookOpen,Brain,Cover,Wand2,Bot,Settings,Eye,Folder]
function CommunityIcon({name}:{name:string}){
 return <svg className="symbol more-art" viewBox="0 0 24 24" aria-hidden="true">
  {name==='home'&&<>
   <path fill="#1682FF" d="M2.1 9.7 10 2.6a3 3 0 0 1 4 0l8 7.1a2.4 2.4 0 0 1-1.6 4.2H3.7a2.4 2.4 0 0 1-1.6-4.2Z"/>
   <path fill="#42CEFF" d="m3.8 11.3 7-6a1.8 1.8 0 0 1 2.4 0l7 6v7.1a3.3 3.3 0 0 1-3.3 3.3H7.1a3.3 3.3 0 0 1-3.3-3.3Z"/>
   <path fill="#1471E2" d="M9.5 21.7v-5a2.5 2.5 0 1 1 5 0v5Z"/>
  </>}
  {name==='discover'&&<>
   <rect x="5.3" y="2.8" width="15.4" height="18.5" rx="3.2" fill="#FF791A" transform="rotate(9 13 12)"/>
   <rect x="2" y="3" width="15.6" height="18.5" rx="3" fill="#FFC634"/>
   <path d="M4 18.7c0-1.1.9-2 2-2h11.6v3.2H5.4A1.4 1.4 0 0 1 4 18.7Z" fill="#FFF0B3"/>
   <path d="m10 4.7 1.6 3.8 3.8 1.6-3.8 1.6-1.6 3.8-1.6-3.8-3.8-1.6 3.8-1.6Z" fill="#FF7800"/>
  </>}
  {name==='community'&&<>
   <path fill="#7852E8" d="M8 8h10a5 5 0 0 1 5 5v1.5a5 5 0 0 1-2.7 4.4l.2 2.4c.1.9-.5 1.3-1.3.9l-4.6-2.7H12a5 5 0 0 1-5-5Z"/>
   <path fill="#BE89FF" d="M6 2.5h7.5a5.5 5.5 0 0 1 5.5 5.4v2.3a5.5 5.5 0 0 1-5.5 5.5h-5l-4.4 2.8c-.7.4-1.4 0-1.3-.9l.3-3.2A5.5 5.5 0 0 1 1 10.2V8a5.5 5.5 0 0 1 5-5.5Z"/>
   <path d="M5.2 7.6h9.4m-9.4 3.2h5.9" stroke="#6837C3" strokeWidth="1.9" strokeLinecap="round"/>
  </>}
  {name==='messages'&&<>
   <rect x="1.4" y="4.2" width="21.2" height="15.8" rx="3.6" fill="#00BF8A"/>
   <path d="m2.5 19 8-7.5a2.3 2.3 0 0 1 3 0l8 7.5a3.6 3.6 0 0 1-2.5 1H5a3.6 3.6 0 0 1-2.5-1Z" fill="#23DBA2"/>
   <path d="M2 5.8A3.6 3.6 0 0 1 5 4.2h14a3.6 3.6 0 0 1 3 1.6l-8.1 7a2.9 2.9 0 0 1-3.8 0Z" fill="#7CFAD7"/>
  </>}
 </svg>
}
type Action={key:string;label:string;icon:React.ElementType;disabled?:boolean;danger?:boolean;action:()=>void}
export function PhoneTabs({nav, drawer = false}: {nav: Pocket; drawer?: boolean}) {
  const rail = nav.rail && !drawer
  const slide = useRailSlide(rail, index => nav.change(tabs[index][0]))
  const active = tabs.findIndex(([key]) => key === nav.active)
  return <nav {...slide} className={drawer ? 'ink-switches' : 'ink-tabs'}
    data-studio-rail={rail || undefined} aria-label={drawer ? '导航快捷入口' : '创作视图'}>
    {rail && <span className="fold-lens" aria-hidden="true" style={{ '--rail-index': active } as React.CSSProperties} />}
    {tabs.map(([key, label, icon]) => {
      const name = key === 'ink' ? nav.inkName : label
      const unread = key === 'ink' ? nav.unread > 0 : key === 'assistant' && nav.agentUnread
      return <button key={key} type="button" aria-label={name} title={rail ? name : undefined}
        aria-current={key === nav.active ? 'page' : undefined} aria-pressed={key === nav.active}
        aria-description={unread ? '有未读消息' : undefined}
        onClick={event => {
          nav.change(key)
          if (rail && !event.detail) event.currentTarget.focus({preventScroll: true})
        }}>
        <Mark name={icon + (key === nav.active ? 'On' : '')} unread={unread} />
        {drawer && <span>{name}</span>}
      </button>
    })}
  </nav>
}
type Props={nav:Pocket,metadata?:React.ReactNode,canOpen?:(key:string)=>boolean,switchingWork?:boolean,guestInbox?:()=>void,actions:Action[],settings:()=>void,operations:()=>void,voiceSettings:()=>void,title:string,owner?:string}
const all=tools.map(x=>x[0])
// Public destinations are discoverable before sign-in. A visitor never
// consumes or persists an author's custom tile order.
const guestOrder=[...tools.filter(([, ,url])=>url),...tools.filter(([, ,url])=>!url)].map(([key])=>key)
import {useDictationShortcut} from './use-dictation-shortcut'
export function PocketTools(props:Props){
 return <OwnerTools key={props.owner||'local'} {...props}/>
}
function OwnerTools({nav,actions,settings,operations,voiceSettings,title,owner,guestInbox,canOpen,switchingWork,metadata}:Props){
  const guestShortcut=useDictationShortcut()
  const guest=!!guestInbox
 const navigate=useNavigate()
 const unread=useContext(MessageUnreadContext)
 const filtering=!!nav.queryText.trim()
 const drag=useMoreDrag(all,guest?undefined:owner,!guest&&nav.phone&&nav.route==='tools'&&!nav.ink&&!filtering)
 const find=(key:string)=>actions.find(row=>row.key===key)
 const enter=(key:string)=>{
   const path=tools[all.indexOf(key)]?.[2]
   if(!path&&(switchingWork||canOpen?.(key)===false))return
   if(guestInbox){
      if(!path)return
      if(key==='messages'){guestInbox();return}
    }
    if(path){navigate(path,{state:{fromStudio:true}});return}
   if(key==='operations'){operations();return}
   if(key==='manage'){nav.enter(key);return}
   const item=find(key)
   if(!item||item.disabled)return
   if(key!=='preview')nav.enter(key)
   item.action()
 }
 const parked=nav.adjacentEnabled&&nav.active!=="tools"&&(!nav.route||nav.ink)
 const page=parked?"tools":nav.live.rendered
 const artwork=useToolArtwork(nav.phone&&page==='tools',!parked&&page==='tools')
 const list=useRef<HTMLDivElement>(null)
 useLayoutEffect(()=>{
   const node=list.current
   if(!node||!page||nav.ink||nav.live.phase!=='open')return
   const positions=nav.offsets.current
   node.scrollTop=positions[page]
   const update=()=>{positions[page]=node.scrollTop}
   node.addEventListener('scroll',update,{passive:true})
   return ()=>{node.removeEventListener('scroll',update)}
 },[page,nav.offsets,nav.ink,nav.live.phase])
 if(!nav.phone||!page||nav.ink&&!parked)return null
 const manage=page==='manage'
 const meta=page==='metadata'
 const heading=meta?'作品管理':manage?'作品操作':'更多工具'
 const parent=page===nav.writerEntry?'返回写作':meta?'返回作品操作':'返回更多'
 const matches=(guest?guestOrder:drag.order).filter(key=>tools.find(t=>t[0]===key)?.[1].toLowerCase().replace(/\s/g,'').includes(nav.queryText.trim().toLowerCase().replace(/\s/g,'')))
 const groups=[['meta','preview','detail','export','import'],['publish','completion','create-chapter','memory'],['delete-novel']]
 return <section aria-label={heading} data-mode={page} data-phase={parked?"parked":nav.live.phase} data-pocket-parked={parked||undefined} className="ink-tools" {...(parked||nav.live.phase==="closing"?{inert:"" as const,"aria-hidden":true}:{})}>
   <FoldActions page="tools" enabled={nav.rail&&!guest} active={!parked}>
   <header className="ink-topline">
    {manage||meta
      ? <button type="button" className="ink-round" aria-label={parent} onClick={nav.back}><Mark name="ArrowLeft"/></button>
      : guest
        ? <button type="button" className="ink-round" aria-label="打开创作区导航" onClick={()=>nav.menu(true)}><Mark name="Menu"/></button>
        : <span aria-hidden="true"/>}
    {manage||meta?<h2>{heading}</h2>:<span role="status">{filtering?'搜索结果':guest?'更多':drag.message||'长按拖动'}</span>}
    <FoldAction page="tools"><button type="button" className="ink-round" aria-label="创作区设置" onClick={()=>nav.openSettings(settings)}><Mark name="Settings"/></button></FoldAction>
   </header>
   </FoldActions>
   {meta?<div key="metadata" ref={list} className="ink-work-info" aria-busy={switchingWork}>{!switchingWork&&metadata}</div>:<div key={page} ref={list} className="ink-browser">
   {manage?<div className="ink-groups">
      <p>{title}</p>
      {groups.map((g,i)=><div key={i}>{g.map(key=>{
        const a=find(key)
        if(!a)return null
        const Icon=key==='meta'?PencilLine:a.icon
        return <button key={key} data-danger={a.danger||undefined} type="button" disabled={switchingWork||a.disabled} onClick={()=>{
           if(key==='meta'){nav.openMetadata();return}
           if(key==='memory'){if(canOpen?.(key)===false)return;nav.enter(key)}
           a.action()
        }}>
          <Icon size={21} strokeWidth={1.75}/>{key==='meta'?'作品管理':a.label}<ChevronRight size={17} />
        </button>
      })}</div>)}
   </div>:matches.length?<div className="ink-grid" data-art={artwork} ref={drag.grid} onClickCapture={drag.captureClick}>
    {matches.map(key=>{
     const i=all.indexOf(key), label=tools[i][1]
     const Fallback=fallbackIcons[i]
     const hasUnread=!guest&&key==='messages'&&unread>0
     return <button type="button" data-tile={key} disabled={guest?!tools[i][2]:!!find(key)?.disabled} key={key}
       aria-description={hasUnread?'有未读消息':undefined}
       onContextMenu={e=>e.preventDefault()} onClick={()=>enter(key)}>
       <span>{label}</span>
       {tools[i][2]?<CommunityIcon name={key}/>:artwork==='fallback'?<Fallback className="symbol more-art" aria-hidden="true"/>:<i className={'symbol c'+i%4+' r'+Math.floor(i/4)} aria-hidden="true"/>}
       {hasUnread&&<i className="more-mail-dot" aria-hidden="true"/>}
     </button>
    })}
   </div>:<div className="ink-empty"><Search/><strong>未找到相关工具</strong><button onClick={()=>nav.search('')}>清除搜索</button></div>}
   </div>}
   {!manage&&!meta&&<label className="ink-search"><Mark name="Search"/><input type="search" value={nav.queryText} placeholder="搜索" aria-label="搜索创作工具" onChange={e=>nav.search(e.target.value)}/>
     <span className="ink-field-hint" aria-hidden="true"><span>搜索</span></span>
     {!nav.queryText?guest?<button type="button" {...guestShortcut} aria-label="语音搜索" onClick={voiceSettings}><Mark name="Mic"/></button>:<VoiceSearch accept={nav.search} settings={()=>{nav.setDirectTool(true);voiceSettings()}}/>:<button type="button" onPointerDown={e=>e.preventDefault()} onClick={e=>{e.currentTarget.parentElement?.querySelector('input')?.focus();nav.search('')}} aria-label="清空工具搜索"><X size={18}/></button>}
   </label>}
 </section>
}
