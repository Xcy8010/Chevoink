import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react'
import { flushSync } from 'react-dom'

type Card = HTMLButtonElement
type Point = { clientX:number, clientY:number }
type Slot = { x:number, y:number }
type Drag = {
  slots:Slot[], from:number, to:number, scroll:number, limit:number, bounds:DOMRect, origin:DOMRect,
  frame:number, time:number, moved:boolean,
}
type Hold = {
  card:Card, id:number, touch:boolean, start:Point, point:Point, timer:number, drag?:Drag,
}

function restoreOrder(ids:string[], storage:string){
  if(!storage)return ids
  try {
    const saved:unknown=JSON.parse(localStorage.getItem(storage)||'null')
    if(Array.isArray(saved)&&(saved.length===8||saved.length===ids.length)
      &&new Set(saved).size===saved.length&&ids.slice(0,saved.length).every(id=>saved.includes(id))){
      return [...saved,...ids.slice(saved.length)]
    }
  }catch{ /* Storage may be blocked or a preference may be truncated. */ }
  return ids
}

function moveId(ids:string[],from:number,to:number){
  const next=ids.slice()
  next.splice(to,0,...next.splice(from,1))
  return next
}

// Measure the visible frame before interrupting a previous move. Only the
// displaced cards animate. The card under the finger tracks it directly.
function flip(cards:Card[],change:()=>void,held?:Card){
  const reduced=matchMedia('(prefers-reduced-motion:reduce)').matches||document.documentElement.dataset.studioReducedMotion==='true'
  const moving=cards.filter(el=>el!==held)
  const before=reduced?[]:moving.map(el=>el.getBoundingClientRect())
  for(const el of cards)el.getAnimations().filter(a=>a.id==='more-move').forEach(a=>a.cancel())
  change()
  if(reduced)return
  const after=moving.map(el=>el.getBoundingClientRect())
  moving.forEach((el,i)=>{
    const dx=before[i].x-after[i].x,dy=before[i].y-after[i].y
    if(Math.abs(dx)+Math.abs(dy)<.5)return
    el.animate([{transform:'translate3d('+dx+'px,'+dy+'px,0)'},{transform:'none'}],
      {id:'more-move',duration:215,easing:'cubic-bezier(.19,.83,.24,1)'})
  })
}

export function useMoreDrag(ids:string[],owner:string|undefined,active:boolean){
  const storage=owner?'chevoink:phone-tools:v1:'+owner:''
  const [order,setOrder]=useState(()=>restoreOrder(ids,storage))
  const [message,announce]=useState('')
  const grid=useRef<HTMLDivElement>(null)
  const blockClick=useRef(false)
  const captureClick=(event:ReactMouseEvent)=>{
    if(active&&blockClick.current&&event.detail!==0){
      event.preventDefault()
      event.stopPropagation()
    }
    blockClick.current=false
  }
  useEffect(()=>{
    if(!message)return
    const timer=window.setTimeout(()=>announce(''),1300)
    return ()=>clearTimeout(timer)
  },[message])
  useLayoutEffect(()=>{
    const root=grid.current
    const scroller=root?.parentElement
    if(!active||!root||!scroller)return
    const cards=Array.from(root.querySelectorAll<Card>('button[data-tile]'))
    const adjacent=!!root.closest('[data-pocket-adjacent]')
    let hold:Hold|undefined

    const save=(from:number,to:number)=>{
      const next=moveId(order,from,to)
      flushSync(()=>setOrder(next))
      try{
        if(storage)localStorage.setItem(storage,JSON.stringify(next))
        announce(cards[from].textContent+'已移至第 '+(to+1)+' 位')
      }catch{announce('顺序仅在本次使用中生效')}
    }

    // Keep the touched element in place in the DOM until release. Reparenting
    // it during a touch sequence can lose touchend on mobile browsers.
    const position=(h:Hold,d:Drag,to:number)=>{
      d.to=to
      const next=moveId(order,d.from,to)
      flip(cards,()=>{
        cards.forEach((el,index)=>{el.style.order=String(next.indexOf(order[index]))})
      },h.card)
    }
    const paint=(time:number)=>{
      const h=hold,d=h?.drag
      if(!h||!d)return
      d.frame=0
      const {clientX:x,clientY:y}=h.point
      const edge=Math.min(64,d.bounds.height*.18)
      const speed=d.moved?Math.max(-1,Math.min(0,(y-d.bounds.top-edge)/edge))+Math.min(1,Math.max(0,(y-d.bounds.bottom+edge)/edge)):0
      const prior=scroller.scrollTop
      if(speed)scroller.scrollTop=Math.max(0,Math.min(d.limit,prior+speed*Math.min(32,time-d.time)*.78))
      d.time=time
      const scroll=scroller.scrollTop
      const source=d.slots[d.from]
      const dx=x-h.start.clientX,dy=y-h.start.clientY+scroll-d.scroll
      const distance=(slot:Slot)=>Math.hypot(source.x+dx-slot.x,source.y+dy-slot.y)
      let nearest=d.to
      for(let i=0;i<d.slots.length;i++){
        if(distance(d.slots[i])+6<distance(d.slots[nearest]))nearest=i
      }
      if(nearest!==d.to)position(h,d,nearest)
      const target=d.slots[d.to]
      // Keep the lifted edges visible at the scroll limits. The raw touch
      // position still drives scrolling and chooses the destination.
      const left=d.origin.x+target.x,top=d.origin.y+target.y-scroll+d.scroll
      const tx=Math.max(d.bounds.left+7,Math.min(d.bounds.right-h.card.offsetWidth-7,d.origin.x+source.x+dx))-left
      const ty=Math.max(d.bounds.top+5,Math.min(d.bounds.bottom-h.card.offsetHeight-5,d.origin.y+source.y+y-h.start.clientY))-top
      h.card.style.translate=tx+'px '+ty+'px'
      if(speed&&scroll!==prior)d.frame=requestAnimationFrame(paint)
    }
    const start=(card:Card,id:number,point:Point,touch:boolean)=>{
      blockClick.current=false
      if(card.disabled||touch&&point.clientX<=21)return
      const timer=window.setTimeout(()=>{
        const h=hold
        if(!h||!card.isConnected)return
        blockClick.current=true
        const from=cards.indexOf(card)
        // The search bar overlays the list. Keep the lifted tile and both
      // automatic scroll zones within the actually usable viewport.
      const frame=scroller.getBoundingClientRect()
      const pill=scroller.nextElementSibling?.getBoundingClientRect().top??frame.bottom
      const bounds=new DOMRect(frame.x,frame.y,frame.width,Math.min(frame.bottom,pill)-frame.top)
      h.drag={
          slots:cards.map(el=>({x:el.offsetLeft,y:el.offsetTop})),from,to:from,
          scroll:scroller.scrollTop,limit:scroller.scrollHeight-scroller.clientHeight,bounds,
          origin:root.getBoundingClientRect(),moved:false,time:performance.now(),frame:0,
        }
        root.dataset.sorting='true'
        card.dataset.held='true'
        card.getAnimations().filter(a=>a.id==='more-move').forEach(a=>a.cancel())
      },400)
      hold={card,id,touch,start:point,point,timer}
    }
    const finish=(commit=false,cleanup=false)=>{
      const h=hold
      hold=undefined
      if(!h)return
      clearTimeout(h.timer)
      const d=h.drag
      if(!d)return
      cancelAnimationFrame(d.frame)
      const reset=()=>{
        for(const card of cards)card.style.removeProperty('order')
        h.card.style.removeProperty('translate')
        delete h.card.dataset.held
        delete root.dataset.sorting
        if(commit&&d.to!==d.from)save(d.from,d.to)
      }
      if(cleanup)reset()
      else flip(cards,reset)
    }
    const abort=()=>finish()
    const move=(point:Point)=>{
      const h=hold
      if(!h)return
      const moved=Math.hypot(point.clientX-h.start.clientX,point.clientY-h.start.clientY)>8
      if(!h.drag){
        if(moved){blockClick.current=true;abort()}
        return
      }
      h.point=point
      h.drag.moved||=moved
      if(!h.drag.frame)h.drag.frame=requestAnimationFrame(paint)
    }
    const end=()=>{
      if(hold?.drag?.frame){
        cancelAnimationFrame(hold.drag.frame)
        paint(performance.now())
      }
      finish(true)
    }
    const cardFor=(e:Event)=>e.target instanceof Element?e.target.closest<Card>('button[data-tile]'):null
    const touchStart=(e:TouchEvent)=>{
      if(e.touches.length!==1||hold){abort();return}
      const card=cardFor(e),t=e.touches[0]
      if(card&&root.contains(card))start(card,t.identifier,t,true)
    }
    const touchMove=(e:TouchEvent)=>{
      if(!hold?.touch)return
      if(e.touches.length!==1||e.touches[0].identifier!==hold.id){abort();return}
      // A non-blocking WebView sample is not a cancellation of a lifted
      // tile. The system sends touchcancel when it takes the gesture.
      if(!e.cancelable&&(!adjacent||!hold.drag)){abort();return}
      if(hold.drag&&e.cancelable)e.preventDefault()
      move(e.touches[0])
    }
    const touchEnd=(e:TouchEvent)=>{
      if(!hold?.touch)return
      if(hold.drag&&e.cancelable)e.preventDefault()
      end()
    }
    const pointerStart=(e:PointerEvent)=>{
      if(e.pointerType==='touch'||!e.isPrimary||e.button!==0)return
      const card=cardFor(e)
      if(card&&!hold)start(card,e.pointerId,e,false)
    }
    const pointerMove=(e:PointerEvent)=>{
      if(!hold)return
      // WebView can coalesce touchmove separately from pointermove. Both
      // feed the same frame; only touchend may commit a touch drag.
      if(hold.touch){
        if(adjacent&&hold.drag&&e.pointerType==='touch'&&e.isPrimary)move(e)
      }else if(hold.id===e.pointerId)move(e)
    }
    const pointerEnd=(e:PointerEvent)=>{if(hold&&!hold.touch&&hold.id===e.pointerId)end()}
    const pointerCancel=(e:PointerEvent)=>{if(hold&&!hold.touch&&hold.id===e.pointerId)abort()}
    const key=(e:KeyboardEvent)=>{
      if(e.key==='Escape'&&hold){e.preventDefault();abort();return}
      if(!e.altKey||e.ctrlKey||e.metaKey||hold)return
      const card=cardFor(e)
      if(!card||!root.contains(card))return
      const columns=cards.filter(el=>el.offsetTop===cards[0].offsetTop).length
      const offset={ArrowLeft:-1,ArrowRight:1,ArrowUp:-columns,ArrowDown:columns}[e.key]
      if(!offset)return
      e.preventDefault()
      const from=cards.indexOf(card),to=from+offset
      if(to<0||to>=cards.length)return
      flip(cards,()=>save(from,to))
      card.focus({preventScroll:true})
      card.scrollIntoView({block:'nearest'})
    }
    const controller=new AbortController()
    const options={signal:controller.signal,capture:true}
    window.addEventListener('touchstart',touchStart,{...options,passive:true})
    root.addEventListener('touchmove',touchMove,{...options,passive:false})
    window.addEventListener('touchend',touchEnd,{...options,passive:false})
    window.addEventListener('touchcancel',abort,options)
    root.addEventListener('pointerdown',pointerStart,options)
    window.addEventListener('pointermove',pointerMove,options)
    window.addEventListener('pointerup',pointerEnd,options)
    window.addEventListener('pointercancel',pointerCancel,options)
    window.addEventListener('keydown',key,options)
    for(const event of ['blur','pagehide','resize','ink:tab'])window.addEventListener(event,abort,{signal:controller.signal})
    document.addEventListener('visibilitychange',abort,options)
    return ()=>{controller.abort();finish(false,true)}
  },[active,order,storage])
  return {grid,order,message,captureClick}
}
