import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useLocation, useNavigationType } from 'react-router-dom'
import { usePocketViewport, useFoldLayout } from '@/lib/handheld'
import { useAndroidStudioSurface } from './mobile/use-android-studio-surface'
import { useStudioPresence } from './components/use-studio-presence'
import { animatePocketEntrance, cancelPocketEntrance, usePocketSwipe, type PocketSwipeDirection } from './components/use-pocket-adjacent-swipe'

export const tabs=[['assistant','工作台','House'],['editor','写作','PenLine'],['ink','小墨','Ink'],['tools','更多','LayoutGrid']] as const
type Tab=typeof tabs[number][0]
type ToolPage=null|'tools'|'manage'|'metadata'|'detail'
type Ink={owner?:string;identity?:{profile?:{name?:string}|null};full:boolean;open:()=>void;leave:()=>void;unread:number}
type Pane='tools'|'manage'|'metadata'
type PocketHistory={
 page:Exclude<ToolPage,null>;queryText:string;origin:'assistant'|'editor';focusTool:string
 writerEntry:Exclude<Pane,'tools'>|null;detailParent:Pane;offsets:Record<Pane,number>
}
// Bounded, per-tab UI snapshots. Only a POP to the same user's history
// entry can restore a tool list. Never persist searches or drafts to disk.
const visited=new Map<string,PocketHistory>()
function saveVisit(key:string,state:PocketHistory|null){
 visited.delete(key)
 if(!state)return
 if(visited.size>=16)visited.delete(visited.keys().next().value!)
 visited.set(key,state)
}
type Options={owner?:string;agentUnread?:boolean;view:string;select:(view:'assistant'|'editor')=>void;ink?:Ink|null;drawer:boolean;menu:(open:boolean)=>void;settings:boolean; adjacentBlocked?:boolean}
export function usePocketNavigation({owner="guest",agentUnread=false,view,select,ink,drawer,menu,settings,adjacentBlocked=false}:Options){
 const phone=usePocketViewport()
 const rail=useFoldLayout()
 const location=useLocation()
 const historyKey=JSON.stringify([owner,location.key,location.pathname,location.search,location.hash])
 const pop=useNavigationType()==='POP'
 const [snapshot]=useState(()=>phone&&pop?visited.get(historyKey):undefined)
 const [page,setPage]=useState<ToolPage>(()=>snapshot?.page??(location.state?.studioPanel==='tools'?'tools':null))
 useAndroidStudioSurface(location.key,ink?.full?'ink':page??view,drawer,settings)
 const [queryText,search]=useState(snapshot?.queryText??'')
 const [writerEntry,fromWriter]=useState<'manage'|'metadata'|null>(snapshot?.writerEntry??null)
 const detailParent=useRef<Pane>(snapshot?.detailParent??'tools')
 const [origin,remember]=useState<'assistant'|'editor'>(snapshot?.origin??'assistant')
 const [focusTool,mark]=useState(snapshot?.focusTool??'')
 const offsets=useRef<Record<Pane,number>>(snapshot?.offsets??{tools:0,manage:0,metadata:0})
 useLayoutEffect(()=>{
   if(!phone)return
   saveVisit(historyKey,page&&!ink?.full?{page,origin,writerEntry,queryText,focusTool,detailParent:detailParent.current,offsets:offsets.current}:null)
 },[phone,historyKey,ink?.full,page,origin,writerEntry,queryText,focusTool])
 const [index,setIndex]=useState(false)
 const [directTool,setDirectTool]=useState(false)
 const content=useRef<HTMLDivElement|null>(null)
 const swipePanes=usePocketSwipe()&&phone
 const adjacentEnabled=swipePanes&&!!ink&&(view==="assistant"||view==="editor")&&(!page||page==="tools")
 // Once open, the original overlay drawer owns touch gestures across tabs.
 useDrawerGesture(phone&&!adjacentEnabled,drawer,menu,settings||(!drawer&&(!!ink?.full||page==="detail")))
 const route=phone&&page
 const visible=route==='tools'||route==='manage'||route==='metadata'
 // Swipeable tools stay mounted in their own plane. Retaining the same pane
 // for an overlay exit would synchronously render the entire studio again.
 const overlay=useStudioPresence<Pane>(!adjacentEnabled&&visible ? route : null,175)
 const live=adjacentEnabled?{rendered:visible?route:null,phase:visible?'open' as const:'closing' as const}:overlay
 const active:Tab=!phone?'assistant':ink?.full?'ink':page?(writerEntry?'editor':'tools'):view==='editor'?'editor':view==='assistant'?'assistant':'tools'
 const current=useRef(active)
 const oldView=useRef(view)
 const previous=useRef(page)
 const primary=view==='assistant'||view==='editor'
 const enteringSwipe=useRef<Tab>()
 const closeAll=()=>{
   window.dispatchEvent(new Event('ink:tab'))
   if(document.activeElement instanceof HTMLElement)document.activeElement.blur()
   menu(false)
 }
 const change=(tab:Tab,direction?:PocketSwipeDirection)=>{
   enteringSwipe.current=direction?tab:undefined
   if(!direction&&adjacentEnabled){
     // A tab tap supersedes the previous fling, even before its router commit.
     const root=content.current?.closest<HTMLElement>('.studio-mobile-motion')
     const shell=root?.parentElement
     if(shell)cancelPocketEntrance(shell)
     if(shell?.dataset.swipeMoving==='siblings'||shell?.dataset.swipeMoving==='tools'||shell?.dataset.swipeMoving==='tabs'){
       for(const node of [root,shell]){
         node?.removeAttribute('data-swipe-moving')
         node?.removeAttribute('data-swipe-destination')
       }
     }
   }
   closeAll()
   if(tab==='ink'){
     // Keep the current destination until the ink route commits. Clearing the
     // page first exposes the underlying editor for one React render.
     if(!ink?.full)ink?.open()
     return
   }
   if(ink?.full)ink.leave()
   fromWriter(null)
   if(tab==='tools'){
     if(page==='tools'&&!ink?.full)return
     if(primary)remember(view as 'assistant'|'editor')
     if(!primary)select(origin)
     if(!page){offsets.current={tools:0,manage:0,metadata:0};search('')}
     setPage('tools')
   }else{
     if(page||view!==tab)select(tab)
     setPage(null);search('')
   }
 }
 const adjacentBlockedNow=settings||adjacentBlocked||!!page&&page!=="tools"
 const back=()=>{
   if(page==='metadata'){setPage(writerEntry==='metadata'?null:'manage');return}
   if(page==='manage'){setPage(writerEntry?null:'tools');return}
   if(page==='detail'){setPage(detailParent.current);select(origin);return}
   if(page==='tools'){change(origin);return}
 }
 useLayoutEffect(()=>{
   // Only suppress the cross-deck translation for the tap's first paint.
   // A separate drawer close must still be able to animate in both directions.
   const shell=content.current?.closest<HTMLElement>('[data-pocket-adjacent]')
   if(!adjacentEnabled||!shell||current.current===active||enteringSwipe.current||shell.dataset.swipeDestination===active)return
   shell.setAttribute('data-pocket-tap','')
   const clear=()=>shell.removeAttribute('data-pocket-tap')
   let frame=requestAnimationFrame(()=>{frame=requestAnimationFrame(clear)})
   return ()=>{cancelAnimationFrame(frame);clear()}
 },[active,adjacentEnabled])
 useLayoutEffect(()=>{
   if(!phone){setPage(null);return}
   if(ink?.full && current.current!=='ink' && page)setPage(null)
   if(page==='detail'&&primary&&!['assistant','editor'].includes(oldView.current)){setPage(null)}
   if(page==='detail'&&view==='cover'&&oldView.current==='meta')mark('cover')
   const ended=previous.current==='detail'||previous.current==='manage'
   const action=page!==previous.current
   if(current.current!==active||action||oldView.current!==view){
     // Swipes already animate the real panes. Replaying the 12% opacity
     // entrance at commit briefly blacks out the entire moving deck.
     const swipe=enteringSwipe.current||content.current?.parentElement?.dataset.swipeDestination===active
     if(enteringSwipe.current===active)enteringSwipe.current=undefined
     if(!swipe&&!(ink?.full&&current.current==='ink')){
       const x=action ? (ended&&page==='tools'?-24:page==='detail'||page==='manage'?28:0):0
       if(visible&&!ink?.full){
         const target=document.querySelector('.ink-tools[data-phase="open"] > :is(.ink-browser,.ink-work-info)')
         animatePocketEntrance(target,{opacity:.72,transform:'translate3d('+(x?x*.58:0)+'px,'+(x?0:5)+'px,0)'},{opacity:1,transform:'none'},x?205:155)
       }else{
         const target=ink?.full?document.getElementById('ink-studio-outlet'):content.current
         animatePocketEntrance(target,{opacity:.12,transform:'translate3d('+x+'px,0,0) scale('+(x?1:0.99)+')'},{opacity:1,transform:'none'},x?260:85)
       }
     }
     if(visible&&ended&&focusTool)requestAnimationFrame(()=>document.querySelector<HTMLElement>('[data-tile="'+focusTool+'"]')?.focus({preventScroll:true}))
   }
   previous.current=page;current.current=active;oldView.current=view
 },[active,view,page,phone,ink?.full,visible,focusTool,primary,adjacentEnabled])
 useEffect(()=>{
   if(!settings){setIndex(false);setDirectTool(false)}
 },[settings])
 useEffect(()=>{
   if(!phone||drawer||settings||!page||ink?.full)return
   const key=(e:KeyboardEvent)=>{
    if(e.key!=='Escape'||e.defaultPrevented||document.querySelector('dialog[open],[aria-modal=true]'))return
    e.preventDefault()
    if(page==='tools'&&queryText){search('');return}
    back()
   }
   window.addEventListener('keydown',key)
   return ()=>window.removeEventListener('keydown',key)
 })
 const openSettings=(go:()=>void)=>{menu(false);setIndex(true);go()}
 return {phone,rail,content,active,view,visible,route:route||null,live,back,change,queryText,search,menu,mark,openSettings,index,setIndex,focusTool,directTool,setDirectTool,
  writerEntry,offsets,swipePanes,adjacentEnabled,adjacentBlocked:adjacentBlockedNow,
  openWork:(direct:'manage'|'metadata')=>{
    if(!phone||view!=='editor')return
    closeAll();remember('editor');fromWriter(direct)
    search('');mark('');setPage(direct)
  },
  openMetadata:()=>setPage('metadata'),
  enter:(key:string)=>{
    detailParent.current=page==='manage'||page==='metadata'?page:'tools'
    mark(key)
    setPage(key==='manage'?'manage':'detail')
  },
  leave:()=>{setPage(null);fromWriter(null);menu(false);search('')},
  inkName:owner!=='guest'&&ink?.owner===owner?ink.identity?.profile?.name?.trim()||'小墨':'小墨',
  unread:owner!=="guest"&&ink?.owner===owner?ink.unread:0, agentUnread:owner!=="guest"&&agentUnread, ink:!!ink?.full,
 }
}
export type Pocket=ReturnType<typeof usePocketNavigation>

// Touch gestures for the mobile browser. Native Android has its own gesture router.
function useDrawerGesture(phone:boolean,drawer:boolean,menu:(open:boolean)=>void,blocked:boolean){
 const state=useRef({drawer,menu,blocked})
 state.current={drawer,menu,blocked}
 useEffect(()=>{
  if(!phone)return
  type Gesture={id:number;x:number;y:number;t:number;lastX:number;lastT:number;v:number;start:number;live:boolean;fraction:number;width:number}
  let g:Gesture|undefined,frame=0
  const clamp=(v:number)=>Math.max(0,Math.min(1,v))
  const panel=()=>document.querySelector<HTMLElement>('.studio-mobile-navigation #studio-mobile-navigation[data-quick],.guest-pocket .gs-drawer[open]')
  const reduced=()=>matchMedia('(prefers-reduced-motion:reduce)').matches||document.documentElement.dataset.studioReducedMotion==='true'
  const draw=()=>{
    frame=0
    if(!g?.live)return
    const node=panel()
    if(!node){frame=requestAnimationFrame(draw);return}
    const container=node.parentElement!
    container.dataset.drag='true'
    container.style.setProperty('--edge',String(g.fraction))
  }
  const release=(cancel=false)=>{
    if(!g)return
    const now=g;g=undefined
    window.removeEventListener('touchmove',move,true)
    if(frame){cancelAnimationFrame(frame);frame=0}
    if(!now.live)return
    const speed=performance.now()-now.lastT>100?0:now.v
    const open=cancel?!!now.start:Math.abs(speed)>.45?speed>0:now.fraction>(now.start ? .66 : .34)
    const node=panel(),container=node?.parentElement
    const mask=container?.querySelector<HTMLElement>('.studio-mobile-backdrop')
    if(container&&node){
     delete container.dataset.drag
     container.style.removeProperty('--edge')
     container.dataset.settling='true'
     const duration=reduced()?0:Math.max(70,(open?229:169)*Math.abs((open?1:0)-now.fraction))
     const options={duration,easing:'cubic-bezier(.18,.79,.21,1)',fill:'both' as FillMode}
     const slide=node.animate([{transform:'translate3d('+((now.fraction-1)*100)+'%,0,0)'},{transform:open?'none':'translate3d(-100%,0,0)'}],options)
     const shade=mask?.animate([{opacity:now.fraction},{opacity:open?1:0}],options)
     const cleanup=()=>{
       if(container.dataset.settling!=='true')return
       delete container.dataset.settling
       if(open){container.dataset.settled='true';slide.cancel();shade?.cancel()}
     }
     slide.finished.then(cleanup,()=>{})
    }
    state.current.menu(open)
  }
  function begin(e:TouchEvent){
   if(g)release(true)
   const opened=state.current.drawer
   // Native owns its primary/push surface. Both sibling overlays use this
   // original drawer route, only eligible native 小墨 now participates.
   const toolsSurface=e.target instanceof Element&&e.target.closest('.ink-tools')
   if(e.touches.length!==1||state.current.blocked||
     (!opened&&!toolsSurface&&document.querySelector('.studio-mobile-motion'))||
     document.querySelector('dialog[open],.pocket-backdrop,.ink-prefbar,[data-picking],.studio-mobile-navigation[data-state=closed]'))return
   const t=e.touches[0],x=t.clientX
   if(!opened&&x>21)return
   if(opened&&!panel())return
   if(e.target instanceof Element&&e.target.closest('textarea,input,[contenteditable=true],[role=slider],.ink-deck,.ink-glide,.react-flow,.studio-mobile-drawer-search'))return
   const start=Number(opened)
   const ts=performance.now()
   g={id:t.identifier,x,y:t.clientY,t:ts,lastX:x,lastT:ts,v:0,start,live:false,fraction:start,width:Math.min(408,innerWidth*.779)}
   // Ordinary vertical scrolling must stay on the compositor. A blocking
   // touchmove listener is needed only while this edge gesture can own it.
   window.addEventListener('touchmove',move,{passive:false,capture:true})
  }
  function move(e:TouchEvent){
    if(!g)return
    if(e.touches.length!==1){release(true);return}
    const t=e.touches[0]
    if(t.identifier!==g.id)return
    const dx=t.clientX-g.x,dy=t.clientY-g.y
    if(!g.live){
      if(Math.abs(dx)<7&&Math.abs(dy)<7)return
      if(Math.abs(dx)<Math.abs(dy)*1.4||dx*(1-2*g.start)<0||!e.cancelable){release(true);return}
      g.live=true
      const node=panel()
      if(node){node.getAnimations().forEach(a=>a.cancel());node.parentElement?.querySelector('.studio-mobile-backdrop')?.getAnimations().forEach(a=>a.cancel())}
      if(!g.start)state.current.menu(true)
    }
    if(e.cancelable)e.preventDefault()
    const ts=performance.now(),elapsed=ts-g.lastT
    if(elapsed>0){g.v=(t.clientX-g.lastX)/elapsed;g.lastX=t.clientX;g.lastT=ts}
    g.fraction=clamp(g.start+dx/g.width)
    if(!frame)frame=requestAnimationFrame(draw)
  }
  const end=()=>release(),abort=()=>release(true)
  window.addEventListener('touchstart',begin,{passive:true,capture:true})
  window.addEventListener('touchend',end,true)
  window.addEventListener('touchcancel',abort,true)
  window.addEventListener('pagehide',abort)
  return ()=>{
   cancelAnimationFrame(frame)
   window.removeEventListener('touchstart',begin,true);window.removeEventListener('touchmove',move,true)
   window.removeEventListener('touchend',end,true);window.removeEventListener('touchcancel',abort,true)
   window.removeEventListener('pagehide',abort)
  }
 },[phone])
}
