import { useLayoutEffect, useRef, useState, type PointerEvent } from 'react'
const descriptions:[RegExp,string,number][]=[
 [/卖点|定位|简介|标签/,'找准作品亮点',2],[/声口|习惯/,'塑造角色声音',3],[/最近章节/,'回看最近章节',6],
 [/人物|主角/,'梳理人物关系',1],[/转折/,'设计剧情转折',4],[/下一章/,'构思下一章',0],
 [/节奏|开篇/,'打磨故事开头',3],[/逻辑/,'核对故事设定',5],[/下一卷/,'规划下一卷',0],
 [/大纲|计划/,'细化写作计划',7],[/题材/,'寻找创作灵感',1],[/零散/,'整理故事设定',0]
]
const reduce=()=>matchMedia('(prefers-reduced-motion:reduce)').matches||document.documentElement.dataset.studioReducedMotion==='true'
type Drag={id:number;x:number;y:number;extent:number;dy:number;velocity:number;last:number;cancel:boolean}
type Pose={y:number;scale:number;angle:number;opacity:number;text:number;shade:number;z:number}
type CardNodes={element:HTMLElement;text:HTMLElement[];shade:HTMLElement}
const clamp=(v:number)=>Math.max(0,Math.min(1,v))
const mix=(a:number,b:number,p:number)=>a+(b-a)*p
const rest=(rank:number):Pose=>({y:rank===0?0:rank===1?9:14,scale:rank===0?1:rank===1?.953:.896,angle:0,opacity:1,text:Number(rank===0),shade:rank===0?0:rank===1?.11:.22,z:3-rank})
const transform=(p:Pose)=>'translate3d(0,'+p.y+'px,0) rotate('+p.angle+'deg) scale('+p.scale+')'
const blend=(a:Pose,b:Pose,p:number,z=b.z):Pose=>({
 y:mix(a.y,b.y,p),scale:mix(a.scale,b.scale,p),angle:mix(a.angle,b.angle,p),
 opacity:mix(a.opacity,b.opacity,p),text:mix(a.text,b.text,p),shade:mix(a.shade,b.shade,p),z,
})
export function SuggestionDeck({items,onUse}:{items:string[],onUse:(s:string)=>void}){
 const [front,setFront]=useState(0)
 const drag=useRef<Drag|null>(null)
 const tapped=useRef(false),locked=useRef(false)
 const root=useRef<HTMLDivElement>(null)
 const live=useRef(true)
 const nodes=useRef<CardNodes[]>([])
 const painted=useRef<Pose[]>([])
 const pending=useRef<Pose[]|null>(null)
 const frame=useRef(0)
 const animations=useRef<Animation[]>([])
 const space=useRef({above:0,below:0})
 const count=items.length
 const card=(i:number)=>root.current?.querySelector<HTMLElement>('[data-index="'+i+'"]')
 const after=(k:number)=>(k+count)%count
 function at(index:number){return items.map((_,i)=>rest(after(i-index)))}
 function beginMotion(){
   if(!root.current)return
   nodes.current=items.map((_,i)=>{
     const element=card(i)!
     return {element,text:[...element.querySelectorAll<HTMLElement>(':scope > i, :scope > span')].filter(e=>!e.classList.contains('ink-prompt-shade')),shade:element.querySelector<HTMLElement>('.ink-prompt-shade')!}
   })
   const bounds=root.current.getBoundingClientRect()
   const welcome=root.current.closest<HTMLElement>('.agent-welcome-stack')
   const title=welcome?.querySelector<HTMLElement>('.agent-welcome-title')?.getBoundingClientRect()
   const body=root.current.closest<HTMLElement>('.agent-conversation-body')
   const composer=body?.querySelector<HTMLElement>('[data-pocket-composer]')?.getBoundingClientRect()
   const scroll=root.current.closest<HTMLElement>('.agent-conversation-scroll')?.getBoundingClientRect()
   space.current={above:Math.max(0,bounds.top-Math.max(title?.bottom??bounds.top,scroll?.top??0)-4),
     below:Math.max(0,Math.min(composer?.top??innerHeight,scroll?.bottom??innerHeight)-bounds.top-4)}
   painted.current=at(front)
   root.current.dataset.deckMotion='true'
 }
 function paint(poses:Pose[]){
   nodes.current.forEach(({element,text,shade},i)=>{
     const p=poses[i]
     element.style.transform=transform(p)
     element.style.opacity=String(p.opacity)
     element.style.zIndex=String(p.z)
     text.forEach(node=>{node.style.opacity=String(p.text)})
     shade.style.opacity=String(p.shade)
   })
   painted.current=poses
 }
 function flush(){
   if(frame.current){cancelAnimationFrame(frame.current);frame.current=0}
   if(pending.current){paint(pending.current);pending.current=null}
 }
 function reset(){
   if(frame.current)cancelAnimationFrame(frame.current)
   frame.current=0;pending.current=null
   const active=animations.current;animations.current=[]
   active.forEach(a=>a.cancel())
   nodes.current.forEach(({element,text,shade})=>{
     element.style.removeProperty('transform');element.style.removeProperty('opacity');element.style.removeProperty('z-index')
     text.forEach(node=>node.style.removeProperty('opacity'));shade.style.removeProperty('opacity')
   })
   nodes.current=[];painted.current=[]
   root.current?.removeAttribute('data-drag')
   root.current?.removeAttribute('data-deck-motion')
   locked.current=false
 }
 useLayoutEffect(()=>{live.current=true;return()=>{live.current=false;drag.current=null;reset()}},[])
 useLayoutEffect(()=>{reset()},[front])

 // Capture the latest drag coordinates once per animation frame. Only the
 // three local card transforms and their crossfade layers are updated.
 function dragPoses(distance:number,extent:number){
   const direction=distance<0?1:-1
   const next=after(front+direction)
   const {pose:goal,shift}=exitPlan(direction,extent)
   const p=clamp(Math.abs(distance)/(extent*.76))
   const travel=Math.min(.84,Math.abs(distance)/Math.max(1,Math.abs(goal.y)))
   return items.map((_,i)=>{
     const original=rest(after(i-front)),target=rest(after(i-next))
     if(i===front){
       return blend(original,goal,travel,4)
     }
     const isNext=i===next
     return blend(original,{...target,y:target.y+shift},p,isNext?3:2)
   })
 }
 function queue(poses:Pose[]){
   pending.current=poses
   if(!frame.current)frame.current=requestAnimationFrame(()=>{frame.current=0;if(pending.current){paint(pending.current);pending.current=null}})
 }
 // Release runs on compositor animations. All keyframes originate from the
 // last painted pose; never query live geometry or restart a CSS transition.
 function animateTo(to:Pose[],duration:number,easing:string,done:()=>void){
   const options={duration,easing,fill:'forwards' as FillMode}
   const active:Animation[]=[]
   nodes.current.forEach(({element,text,shade},i)=>{
     const a=painted.current[i],b=to[i]
     element.style.zIndex=String(b.z)
     active.push(element.animate([{transform:transform(a),opacity:a.opacity},{transform:transform(b),opacity:b.opacity}],options))
     if(a.text!==b.text)text.forEach(node=>active.push(node.animate([{opacity:a.text},{opacity:b.text}],options)))
     if(a.shade!==b.shade)active.push(shade.animate([{opacity:a.shade},{opacity:b.shade}],options))
   })
   animations.current=active
   Promise.all(active.map(a=>a.finished)).then(()=>{
     if(!live.current||animations.current!==active)return
     paint(to);animations.current=[];active.forEach(a=>a.cancel());done()
   },()=>{if(live.current&&animations.current===active)reset()})
 }
 // Let the two waiting cards give the outgoing card room, then close the
 // stack together. The whole card keeps its aspect ratio even on short screens.
 function exitPlan(direction:number,h:number){
   const {above,below}=space.current,origin=1.1*h
   const stackBottom=Math.max(...[0,1,2].map(rank=>{const p=rest(rank);return p.y+origin*(1-p.scale)+h*p.scale}))
   const scale=Math.max(.02,Math.min(.952,(above+below-stackBottom-2)/h))
   const height=h*scale
   const top=direction>0?-above:Math.min(h*1.27+origin*(1-scale),below-height)
   const shift=direction>0?Math.max(0,top+height+2):Math.min(0,top-stackBottom-2)
   return {pose:{y:top-origin*(1-scale),scale,angle:0,opacity:1,text:1,shade:0,z:4},shift}
 }
 function flip(direction:number,keyboard=false,extent?:number,velocity=0){
   if(count<2||locked.current)return
   const node=card(front)
   if(!node)return
   locked.current=true
   const next=after(front+direction)
   const finish=()=>{
     if(!live.current)return
     setFront(next)
     if(keyboard)requestAnimationFrame(()=>card(next)?.focus({preventScroll:true}))
   }
   if(reduce()){finish();return}
   if(!nodes.current.length)beginMotion()
   flush()
   const h=extent??node.offsetHeight
   const final=at(next)
   // Briefly clear the stack edge, promote the candidate, then bring the
   // outgoing card back *behind* it along the same path. The outgoing card
   // changes depth only when the cards no longer overlap.
   const {pose:exit,shift}=exitPlan(direction,h)
   const clear=final.map((p,i)=>i===front?exit:{...p,y:p.y+shift})
   const releaseMs=Math.round(Math.max(105,Math.min(175,160-Math.abs(velocity)*21)))
   animateTo(clear,releaseMs,'cubic-bezier(.22,.75,.30,1)',()=>{
     const behind=clear.map((p,i)=>i===front?{...p,z:final[i].z}:p)
     paint(behind)
     animateTo(final,154,'cubic-bezier(.20,.82,.30,1)',finish)
   })
 }
 function start(e:PointerEvent<HTMLButtonElement>){
   if(e.button!==0||!e.isPrimary||locked.current)return
   const {clientX:x,clientY:y,timeStamp:t,pointerId:id}=e
   tapped.current=false
   drag.current={x,y,id,extent:Math.max(1,e.currentTarget.offsetHeight),dy:0,velocity:0,last:t,cancel:false}
   e.currentTarget.setPointerCapture(id)
 }
 function slide(e:PointerEvent<HTMLButtonElement>){
   const state=drag.current
   if(!state||state.id!==e.pointerId||state.cancel)return
   const x=e.clientX-state.x,y=e.clientY-state.y
   if(Math.max(Math.abs(x),Math.abs(y))<5&&!tapped.current)return
   tapped.current=true
   if(Math.abs(x)>Math.abs(y)*1.4&&!state.dy){state.cancel=true;return}
   e.stopPropagation()
   state.velocity=(y-state.dy)/Math.max(6,e.timeStamp-state.last)
   state.dy=y;state.last=e.timeStamp
   root.current?.setAttribute('data-drag',y<0?'next':'prev')
   if(reduce())return
   if(!nodes.current.length)beginMotion()
   // Near the stack edge, soften the displacement rather than pinning the
   // card to a hard stop. This preserves a visible response to fast flicks.
   const limit=state.extent*.76
   const abs=Math.abs(y),dist=Math.sign(y)*(abs<=limit?abs:limit+Math.min(state.extent*.20,(abs-limit)*.20))
   queue(dragPoses(dist,state.extent))
 }
 function settle(){
   if(!nodes.current.length){reset();return}
   flush()
   locked.current=true
   animateTo(at(front).map((p,i)=>({...p,z:painted.current[i].z})),212,'cubic-bezier(.18,.85,.26,1)',reset)
 }
 function end(e:PointerEvent<HTMLButtonElement>,cancel=false){
   const s=drag.current
   if(!s||s.id!==e.pointerId)return
   drag.current=null
   if(cancel||s.cancel){tapped.current=true;settle();return}
   if(!tapped.current)return
   e.stopPropagation()
   if(Math.abs(s.dy)>Math.min(48,s.extent*.45)||
      Math.abs(s.dy)>15&&Math.abs(s.velocity)>.36&&e.timeStamp-s.last<105)flip(s.dy<0?1:-1,false,s.extent,s.velocity)
   else settle()
 }
 return <div className="ink-deck" ref={root} data-studio-ignore-swipe role="region" aria-roledescription="轮播" aria-label="创作提示，上下滑动翻阅">
  {items.map((text,i)=>{
    const rank=after(i-front)
    const [,label,icon]=descriptions.find(([pattern])=>pattern.test(text))??[null,'开始创作',3]
    return <button type="button" key={text} data-index={i} data-rank={rank}
       aria-hidden={rank!==0} tabIndex={rank===0?0:-1}
       aria-label={label+'，'+text+'，第'+(i+1)+'张，共'+count+'张'}
       onPointerDown={start} onPointerMove={slide} onPointerUp={e=>end(e)} onPointerCancel={e=>end(e,true)}
       onLostPointerCapture={e=>end(e,true)}
       onKeyDown={e=>{if(e.key==='ArrowUp'||e.key==='ArrowDown'){e.preventDefault();flip(e.key==='ArrowUp'?1:-1,true)}}}
       onClick={e=>{if(rank===0&&!locked.current&&(e.detail===0||!tapped.current))onUse(text)}}
       className="ink-prompt">
        <i className={'symbol c'+(icon%4)+' r'+Math.floor(icon/4)} aria-hidden="true"/>
        <span><strong>{label}</strong><span>{text}</span></span>
        <span className="ink-prompt-shade" aria-hidden="true"/>
    </button>
  })}
  <button type="button" className="ink-next" aria-label="下一条创作提示" onClick={()=>flip(1)}/>
  <span role="status" aria-live="polite" className="sr-only">{front+1} / {count} {items[front]}</span>
 </div>
}
