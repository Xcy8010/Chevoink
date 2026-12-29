import { useLayoutEffect, useRef, useState, type PointerEvent } from 'react'
const descriptions:[RegExp,string,number][]=[
 [/卖点|定位|简介|标签/,'找准作品亮点',2],[/声口|习惯/,'塑造角色声音',3],[/最近章节/,'回看最近章节',6],
 [/人物|主角/,'梳理人物关系',1],[/转折/,'设计剧情转折',4],[/下一章/,'构思下一章',0],
 [/节奏|开篇/,'打磨故事开头',3],[/逻辑/,'核对故事设定',5],[/下一卷/,'规划下一卷',0],
 [/大纲|计划/,'细化写作计划',7],[/题材/,'寻找创作灵感',1],[/零散/,'整理故事设定',0]
]
const reduce=()=>matchMedia('(prefers-reduced-motion:reduce)').matches||document.documentElement.dataset.studioReducedMotion==='true'
type Drag={id:number;x:number;y:number;t:number;dx:number;dy:number;velocity:number;last:number;cancel:boolean}
export function SuggestionDeck({items,onUse}:{items:string[],onUse:(s:string)=>void}){
 const [front,setFront]=useState(0)
 const drag=useRef<Drag|null>(null)
 const tapped=useRef(false),locked=useRef(false)
 const root=useRef<HTMLDivElement>(null)
 const live=useRef(true)
 const count=items.length
 const card=(i:number)=>root.current?.querySelector<HTMLElement>('[data-index="'+i+'"]')
 const after=(k:number)=>(k+count)%count
 const reset=()=>{
   if(!root.current)return
   root.current.removeAttribute('data-drag')
   root.current.style.removeProperty('--shift')
   root.current.style.removeProperty('--twist')
   root.current.style.removeProperty('--lift')
 }
 useLayoutEffect(()=>{live.current=true;return()=>{live.current=false;locked.current=false;drag.current=null}},[])
 useLayoutEffect(()=>{reset();locked.current=false},[front])
 function flip(direction:number,keyboard=false){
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
   const motion=node.animate([{transform:getComputedStyle(node).transform,opacity:1},{transform:'translate3d('+(-direction*68)+'%,-7px,0) rotate('+(-9*direction)+'deg)',opacity:0}],{duration:183,easing:'cubic-bezier(.31,.53,.36,1)',fill:'forwards'})
   const underneath=card(next)
   underneath?.animate([{transform:getComputedStyle(underneath).transform},{transform:'translateY(0) scale(1)'}],{duration:205,easing:'cubic-bezier(.18,.85,.26,1)'})
   motion.finished.then(()=>{motion.cancel();finish()},()=>{locked.current=false})
 }
 function start(e:PointerEvent<HTMLButtonElement>){
   if(e.button!==0||!e.isPrimary||locked.current)return
   const {clientX:x,clientY:y,timeStamp:t,pointerId:id}=e
   tapped.current=false
   drag.current={x,y,t,id,dx:0,dy:0,velocity:0,last:t,cancel:false}
   e.currentTarget.setPointerCapture(id)
 }
 function slide(e:PointerEvent<HTMLButtonElement>){
   const state=drag.current
   if(!state||state.id!==e.pointerId||state.cancel)return
   const x=e.clientX-state.x,y=e.clientY-state.y
   if(Math.max(Math.abs(x),Math.abs(y))<5&&!tapped.current)return
   tapped.current=true
   if(Math.abs(y)>Math.abs(x)*1.4&&!state.dx){state.cancel=true;return}
   e.stopPropagation()
   state.velocity=(x-state.dx)/Math.max(6,e.timeStamp-state.last)
   state.dx=x;state.dy=y;state.last=e.timeStamp
   const host=root.current!
   host.setAttribute('data-drag',x<0?'next':'prev')
   const w=host.offsetWidth
   if(reduce())return
   const dist=Math.sign(x)*Math.min(Math.abs(x),w*.86)
   host.style.setProperty('--shift',dist+'px')
   host.style.setProperty('--twist',(dist/w*10)+'deg')
   host.style.setProperty('--lift',String(Math.min(1,Math.abs(dist)/(w*.5))))
 }
 function end(e:PointerEvent<HTMLButtonElement>,cancel=false){
   const s=drag.current
   if(!s||s.id!==e.pointerId)return
   drag.current=null
   if(cancel||s.cancel){tapped.current=true;reset();return}
   if(!tapped.current)return
   e.stopPropagation()
   if(Math.abs(s.dx)>Math.min(68,(root.current?.offsetWidth??320)*.2)||
      Math.abs(s.dx)>15&&Math.abs(s.velocity)>.36&&e.timeStamp-s.last<105)flip(s.dx<0?1:-1)
   else reset()
 }
 return <div className="ink-deck" ref={root} role="region" aria-roledescription="轮播" aria-label="创作提示，左右滑动翻阅">
  {items.map((text,i)=>{
    const rank=after(i-front)
    const [,label,icon]=descriptions.find(([pattern])=>pattern.test(text))??[null,'开始创作',3]
    return <button type="button" key={text} data-index={i} data-rank={rank}
       aria-hidden={rank!==0} tabIndex={rank===0?0:-1}
       aria-label={label+'，'+text+'，第'+(i+1)+'张，共'+count+'张'}
       onPointerDown={start} onPointerMove={slide} onPointerUp={e=>end(e)} onPointerCancel={e=>end(e,true)}
       onLostPointerCapture={e=>end(e,true)}
       onKeyDown={e=>{if(e.key==='ArrowLeft'||e.key==='ArrowRight'){e.preventDefault();flip(e.key==='ArrowLeft'?-1:1,true)}}}
       onClick={e=>{if(rank===0&&!locked.current&&(e.detail===0||!tapped.current))onUse(text)}}
       className="ink-prompt">
        <i className={'symbol c'+(icon%4)+' r'+Math.floor(icon/4)} aria-hidden="true"/>
        <span><strong>{label}</strong><span>{text}</span></span>
    </button>
  })}
  <button type="button" className="ink-next" aria-label="下一条创作提示" onClick={()=>flip(1)}/>
  <span role="status" aria-live="polite" className="sr-only">{front+1} / {count} {items[front]}</span>
 </div>
}
