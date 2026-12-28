import {workLabels} from '../../../../shared/ink-dialogue.ts'

// Same scroll easing, cancel-on-intent and footer anchor as AgentReturnOrb.
// Tiny movements must not pull a reader back to the end of a conversation.
export function chatFlow({sheet,log,paper,onLatest}){
 const thread=sheet.querySelector('.thread')
 const labels=sheet.querySelectorAll('.work-status')
 const anchor=document.createElement('div')
 anchor.className='agent-return-anchor'
 anchor.innerHTML='<button type="button" class="agent-return-orb" aria-label="回到最新消息" aria-hidden="true" data-visible="false" disabled tabindex="-1"><svg class="agent-return-arrow" width="17" height="17" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 5v14m7-7-7 7-7-7"/></svg></button>'
 const orb=anchor.firstElementChild
 thread.querySelector('footer').prepend(anchor)
 let job='',offline=false,returnFrame=0,measureFrame=0,previous=0,following=true
 let height=0,viewport=0
 const distance=()=>Math.max(0,log.scrollHeight-log.clientHeight-log.scrollTop)
 function measure(){
   measureFrame=0
   const gap=distance()
   // Only scrolling away from the latest message reveals the arrow.
   // The conversation itself already shows work in progress.
   const show=log.clientHeight>0&&(job&&!offline?gap>=80:gap>12)
   if(orb.disabled!==!show){
     orb.disabled=!show
     orb.tabIndex=show?0:-1
     orb.dataset.visible=String(show)
     orb.setAttribute('aria-hidden',String(!show))
   }
 }
 function queue(){if(!measureFrame)measureFrame=requestAnimationFrame(measure)}
 function interrupt(){
   if(returnFrame)cancelAnimationFrame(returnFrame)
   returnFrame=0
   if(distance()>12)following=false
 }
 function latest(){
   interrupt()
   const start=log.scrollTop,started=performance.now()
   const duration=matchMedia('(prefers-reduced-motion: reduce)').matches?0:Math.min(520,240+distance()*.07)
   const tick=now=>{
     const part=duration?Math.max(0,Math.min(1,(now-started)/duration)):1
     following=part===1
     const end=log.scrollHeight-log.clientHeight
     log.scrollTop=start+(end-start)*(1-(1-part)**3)
     returnFrame=following?0:requestAnimationFrame(tick)
     if(following)onLatest?.()
     queue()
   }
   tick(started)
 }
 function end(force=false){
   if(force){interrupt();following=true}
   const changed=height!==log.scrollHeight||viewport!==log.clientHeight
   height=log.scrollHeight;viewport=log.clientHeight
   if((force||changed)&&following&&!returnFrame)log.scrollTop=height
   queue()
 }
 function sync(){
   const label=offline?'正在重连…':workLabels[job]||''
   sheet.classList.toggle('has-work',!!label)
   sheet.classList.toggle('is-reconnecting',offline)
   labels.forEach(el=>{
     if(label&&el.textContent!==label)el.textContent=label
     el.classList.toggle('agent-processing-shimmer',!offline)
     el.setAttribute('aria-hidden',String(!label))
   })
   queue()
 }
 function work(next=''){
   if(job===next)return
   job=next
   sync()
 }
 orb.onclick=latest
 log.onscroll=()=>{
   const top=log.scrollTop
   if(!returnFrame){
     if(top<previous-1&&distance()>12)following=false
     if(distance()<=12)following=true
   }
   previous=top
   queue()
 }
 const events=['wheel','touchstart','pointerdown','keydown']
 for(const type of events)log.addEventListener(type,interrupt,{passive:true})
 const observer=new ResizeObserver(queue)
 observer.observe(log);observer.observe(paper)
 return {work,end,interrupt,dispose(){log.onscroll=null;for(const type of events)log.removeEventListener(type,interrupt);interrupt();cancelAnimationFrame(measureFrame);observer.disconnect();anchor.remove()},following:()=>following&&!returnFrame&&distance()<54,
   reconnect(value){if(value!==offline){offline=value;sync()}},
   reset(){interrupt();job='';offline=false;following=true;previous=0;sync()}}
}
