import { useLayoutEffect, useRef } from 'react'
// Keep a single track for the sliding indicator and horizontal following.
export function useFilterLane(value:string,revision:string,enabled=true){
 const el=useRef<HTMLElement>(null)
 const previous=useRef<string|undefined>(undefined)
 useLayoutEffect(()=>{
   const lane=el.current
   if(!lane||!enabled)return
   const active=lane.querySelector<HTMLButtonElement>('button[aria-pressed="true"]')
   if(!active)return
   let last=''
   function measure(force=false){
     if(!lane||!active||!lane.clientWidth||!active.offsetWidth)return
     const x=active.offsetLeft,w=active.offsetWidth
     const dimensions=[x,w,active.offsetTop,active.offsetHeight,lane.clientWidth,lane.scrollWidth].join()
     if(!force&&dimensions===last)return
     last=dimensions
     lane.style.setProperty('--tx',x+'px')
     lane.style.setProperty('--tw',w+'px')
     lane.style.setProperty('--ty',active.offsetTop+'px')
     lane.style.setProperty('--th',active.offsetHeight+'px')
     const motion=previous.current!==undefined&&!matchMedia('(prefers-reduced-motion: reduce)').matches&&document.documentElement.dataset.studioReducedMotion!=='true'
     previous.current=value
     if(lane.scrollWidth<=lane.clientWidth)return
     const left=Math.max(0,Math.min(lane.scrollWidth-lane.clientWidth,x-(lane.clientWidth-w)/2))
     lane.scrollTo({left,behavior:motion?'smooth':'instant'})
   }
   measure()
   const resized=new ResizeObserver(()=>measure())
   resized.observe(lane)
   for(const button of lane.querySelectorAll('button'))resized.observe(button)
   // Re-tapping the selected item after a manual swipe is a valid gesture.
   const again=()=>measure(true)
   active.addEventListener('click',again)
   return ()=>{resized.disconnect();active.removeEventListener('click',again)}
 },[enabled,value,revision])
 return el
}
