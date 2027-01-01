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
 let job='',activityTitle='',offline=false,returnFrame=0,measureFrame=0,previous=0,following=true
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
   // Removing a button or receipt can clamp scrollTop before its replacement
   // restores the same total height. Only repair a gap for a tail follower.
   if((force||changed||distance()>12)&&following&&!returnFrame)log.scrollTop=height
   queue()
 }
 function sync(){
   const label=offline?'正在重连…':activityTitle||workLabels[job]||''
   sheet.classList.toggle('has-work',!!label)
   sheet.classList.toggle('is-reconnecting',offline)
   labels.forEach(el=>{
     if(el.textContent!==label)el.textContent=label
     el.classList.toggle('agent-processing-shimmer',!!label&&!offline&&job!=='taskQueued')
     el.setAttribute('aria-hidden',String(!label))
   })
   queue()
 }
 function work(next='',title=''){
   const current=workLabels[next]&&next!=='thinking'&&next!=='taskQueued'&&next!=='confirming'&&
     /^正在\p{Script=Han}{3,8}$/u.test(title)?title:''
   if(job===next&&activityTitle===current)return
   job=next
   activityTitle=current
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
 // Only the bottom tab reserve moves when the phone composer gains focus.
 // Lay out the new viewport once. Move its bottom edge and, for a reader
 // following the tail, the conversation together on the compositor.
 const footer=thread.querySelector('footer')
 let dockHeight=0,typing=false
 const motions=new Map()
 function dock(){
   const next=thread.clientHeight,active=thread.hasAttribute('data-ink-typing')
   const offset=dockHeight-next,changed=!!dockHeight&&active!==typing
   dockHeight=next;typing=active
   if(!offset)return
   if(!changed||Math.abs(offset)>84||!footer.animate||!sheet.hasAttribute('data-ink-phone')){
     for(const animation of motions.values())animation.cancel()
     motions.clear()
     return
   }
   const style=getComputedStyle(thread)
   const duration=parseFloat(style.getPropertyValue('--bar-duration'))
   if(!duration||matchMedia('(prefers-reduced-motion:reduce)').matches)return
   const easing=style.getPropertyValue('--ease').trim()
   for(const node of [footer,log]){
     const previous=motions.get(node)
     const current=previous ? parseFloat(getComputedStyle(node).translate.split(' ')[1])||0 : 0
     previous?.cancel()
     motions.delete(node)
     if(node===log&&(!following||returnFrame))continue
     const motion=node.animate([{translate:'0 '+(offset+current)+'px'},{translate:'0 0'}],{duration,easing})
     motions.set(node,motion)
     motion.onfinish=()=>{if(motions.get(node)===motion)motions.delete(node)}
   }
 }
 // Composer growth and collapse resize the viewport between React commits.
 // Follow the tail only for readers who were already there.
 const observer=new ResizeObserver(entries=>{
   if(entries.some(entry=>entry.target===thread))dock()
   if(entries.some(entry=>entry.target===log)&&viewport!==log.clientHeight)end()
   else queue()
 })
 observer.observe(log);observer.observe(paper);observer.observe(thread)
 return {work,end,interrupt,dispose(){log.onscroll=null;for(const type of events)log.removeEventListener(type,interrupt);interrupt();cancelAnimationFrame(measureFrame);observer.disconnect();for(const motion of motions.values())motion.cancel();anchor.remove()},following:()=>following&&!returnFrame&&distance()<54,
   reconnect(value){if(value!==offline){offline=value;sync()}},
   reset(){interrupt();job='';activityTitle='';offline=false;following=true;previous=0;sync()}}
}
