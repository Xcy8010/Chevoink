import {emojiPanel,make,iconButton,emoji} from './emoji-panel.js'
import {prepareArrival} from './message-motion.ts'

// Match only the words already in the message. Preserve formatting, code,
// quoted passages and any other links in this bubble.
const time=()=>new Date().toLocaleTimeString('zh-CN',{hour12:false,hour:'2-digit',minute:'2-digit'})
const cut=s=>Array.from(s).slice(0,74).join('')+(Array.from(s).length>74?'…':'')
export function messageActions({paper,log,thread,input,name,openPhoto,onReaction,onViewport}){
 const header=thread.querySelector('header'),footer=thread.querySelector('footer')
 const byId=new Map(),byBubble=new WeakMap()
 let selected=null,overlay=null,stack=null,transcript=null,pressed=null
 let focusFrame=0,topBefore=0,start=null,touchTimer=0,preventNext=null
 const controller=new AbortController()
 const listen=(node,type,listener,opts)=>node.addEventListener(type,listener,{
   ...(opts===true?{capture:true}:opts),signal:controller.signal
 })
 const panel=emojiPanel({thread,choose:(b,v)=>react(b,v,'me'),reply:begin,release:()=>{if(pressed)pressed.classList.remove('rx-pressing');pressed=null}})
 const observeFooter=new ResizeObserver(()=>thread.style.setProperty('--rx-footer',footer.offsetHeight+'px'))
 observeFooter.observe(footer)
 const passive=matchMedia('(prefers-reduced-motion:reduce)')
 const bubbleOf=b=>byBubble.get(b)||byId.get(b?.dataset?.msg)
 function identify(b){
   const r=bubbleOf(b)
   return r?.by==='user'?'你':name()
 }
 function badges(record){
   const b=record.b
   b.querySelector('.rx-badges')?.remove()
   const band=make('span','rx-badges')
   const faces=new Set([record.me,record.ink].filter(Boolean))
   for(const face of faces){
     const mine=record.me===face
     const tag=make('button','rx-badge '+(mine?'mine':'theirs'))
     tag.type='button'
     const who=mine?(record.ink===face?'你和'+name():'你'):name()
     tag.dataset.who=who;tag.dataset.face=face
     tag.setAttribute('aria-label',who+'回应了'+face+(mine?'，点击取消':''))
     tag.append(emoji(face))
     band.append(tag)
   }
   if(faces.size)b.append(band)
   b.classList.toggle('rx-marked',!!faces.size)
 }
 function react(b,face,by='ink'){
   const record=bubbleOf(b)
   if(!record?.b.isConnected||!byId.has(record.id))return
   const atEnd=log.scrollHeight-log.clientHeight-log.scrollTop<70
   record[by]=by==='me'&&record[by]===face?null:face
   badges(record)
   if(by==='me')onReaction(record.source,record.me)
   if(atEnd)log.scrollTop=log.scrollHeight
 }
 function duplicate(source){
   const node=source.cloneNode(true)
   node.querySelectorAll('[id]').forEach(el=>el.removeAttribute('id'))
   node.querySelector('.rx-quote')?.remove()
   node.classList.remove('rx-active','rx-pressing','ink-sending')
   node.style.removeProperty('--ink-start-width')
   return node
 }
 function sync(){
   focusFrame=0
   if(!selected||!stack)return
   const init=!stack.firstElementChild
   const record=byId.get(selected)
   if(!record||!record.b.isConnected)return leave()
   const end=transcript.scrollHeight-transcript.clientHeight-transcript.scrollTop<60
   const animate=end&&!init&&!passive.matches?prepareArrival(stack,transcript):undefined
   const tail=[]
   let parent=record.b.nextElementSibling
   while(parent){
     const owner=parent.dataset.optionsFor
     if(owner===selected||owner&&byId.get(owner)?.topic===selected||
       parent.dataset.topic===selected||
       parent.dataset.read&&byId.get(parent.dataset.read)?.topic===selected||
       parent.matches('.waiting')&&record.started)tail.push(parent)
     parent=parent.nextElementSibling
   }
   const keep=new Set([record.b,...tail])
   for(const clone of [...stack.children])if(clone.original&&!keep.has(clone.original))clone.remove()
   if(init)stack.append(make('time','time',record.at.includes(' ')?record.at:'今天 '+record.at))
   for(const b of keep){
     let clone=Array.from(stack.children).find(e=>e.original===b)
     if(!clone){
       const user=b.matches('.bubble.user')&&b!==record.b
       if(user&&!stack.querySelector('[data-topic]'))stack.append(make('time','time','今天 '+time()))
       clone=duplicate(b);clone.original=b;stack.append(clone)
       if(b===record.b)clone.classList.add('rx-chosen')
     }else if(!clone.matches('.waiting')){
       const badge=b.querySelector('.rx-badges')
       const old=clone.querySelector('.rx-badges')
       if((badge?.innerHTML||'')!==(old?.innerHTML||'')){
         old?.remove()
         if(badge)clone.append(badge.cloneNode(true))
         clone.classList.toggle('rx-marked',!!badge)
       }
     }
   }
   if(end||init)transcript.scrollTop=transcript.scrollHeight
   animate?.()
   onViewport()
 }
 const observer=new MutationObserver(()=>{if(selected&&!focusFrame)focusFrame=requestAnimationFrame(sync)})
 function begin(b){
   const record=bubbleOf(b)
   if(!record?.b.isConnected||input.disabled)return
   const originalRect=b.getBoundingClientRect()
   panel.close()
   if(selected)leave(false)
   // A second reply can begin before the preceding fade-out finishes.
   thread.querySelector('.rx-focus[inert]')?.remove()
   selected=record.id
   topBefore=log.scrollTop
   overlay=make('div','rx-focus')
   overlay.setAttribute('role','region')
   overlay.setAttribute('aria-label','回复'+identify(b))
   const bar=make('div','rx-title')
   const back=iconButton('ArrowLeft','退出回复')
   back.onclick=()=>leave()
   bar.append(back,make('strong','','回复'))
   transcript=make('div','rx-transcript')
   stack=make('div','rx-stack')
   transcript.append(stack)
   overlay.append(bar,transcript)
   thread.insertBefore(overlay,footer)
   thread.classList.add('rx-focusing')
   log.inert=true;header.inert=true
   overlay.addEventListener('pointerdown',e=>{if(e.target===transcript||e.target===stack||e.target===bar||e.target===overlay){e.preventDefault();leave()}})
   transcript.onscroll=()=>{panel.close();onViewport()}
   observer.observe(paper,{childList:true,subtree:true})
   sync()
   const clone=stack.querySelector('.rx-chosen')
   const target=clone.getBoundingClientRect()
   if(!passive.matches)clone.animate([{transform:'translate('+(originalRect.left-target.left)+'px,'+(originalRect.top-target.top)+'px)'},{transform:'translate(0,0)'}],{duration:290,easing:'cubic-bezier(.2,.74,.2,1)'})
   input.focus({preventScroll:true})
 }
 function leave(focus=true){
   if(!selected)return
   const written=byId.get(selected)?.started
   panel.close();cancelAnimationFrame(focusFrame);focusFrame=0
   observer.disconnect()
   selected=null;log.inert=false;header.inert=false
   const was=overlay
   overlay=stack=transcript=null
   thread.classList.remove('rx-focusing')
   log.scrollTop=written?log.scrollHeight:topBefore
   if(passive.matches||!focus)was.remove()
   else{
     was.inert=true
     const a=was.animate([{opacity:1},{opacity:0}],{duration:170,easing:'ease-out'})
     a.onfinish=a.oncancel=()=>was.remove()
   }
   if(focus)input.focus({preventScroll:true})
 }
 function record(b,by,text,responding,source,at){
   if(!b)return
   const body=b.querySelector('.content')
   const quoteText=body?.childElementCount?Array.from(body.childNodes,n=>n.textContent).join(' ').replace(/\s+/gu,' ').trim():text
   const topic=responding
   const r={id:source.turnId+':'+source.side,b,by,text:quoteText,topic,source,at}
   if(body&&text?.includes('👋')){
     const tree=document.createTreeWalker(body,NodeFilter.SHOW_TEXT)
     for(let part=tree.nextNode();part;part=tree.nextNode()){
       const index=part.data.indexOf('👋')
       if(index<0||part.parentElement.closest('code'))continue
       const hand=part.splitText(index);hand.splitText('👋'.length)
       const face=emoji('👋');face.classList.add('inline');face.removeAttribute('aria-hidden')
       hand.replaceWith(face);break
     }
   }
   b.tabIndex=0
   if(topic&&byId.has(topic)){
     const parent=byId.get(topic)
     parent.started=true
     b.dataset.topic=topic
     if(by==='user'){
       const quote=make('button','rx-quote',cut(parent.text||'图片'))
       quote.type='button'
       quote.setAttribute('aria-label','查看回复的消息，'+identify(parent.b)+'说，'+cut(parent.text||'图片'))
       b.prepend(quote)
     }
   }
   b.dataset.msg=r.id
   byBubble.set(b,r);byId.set(r.id,r)
   const tools=make('span','rx-tools')
   const react=iconButton('SmilePlus','添加表情','rx-icon rx-react')
   react.setAttribute('aria-expanded','false')
   const respond=iconButton(by==='user'?'CornerDownRight':'CornerDownLeft','回复','rx-icon rx-reply')
   tools.append(react,respond)
   b.append(tools)
   return r
 }
 function present(b,btn,opts){
   const r=bubbleOf(b)
   if(r)panel.show(b,btn,r.me,opts)
 }
 function stopTouch(){
   start=null;clearTimeout(touchTimer)
 }
 listen(thread,'pointerdown',e=>{
   if(e.pointerType==='mouse'||!e.isPrimary||e.button!==0)return
   const b=e.target.closest('[data-msg]')
   if(!b||e.target.closest('button:not(.story-picture,.picture),a,.rx-panel,.rx-badge'))return
   stopTouch();start={x:e.clientX,y:e.clientY,id:e.pointerId}
   touchTimer=setTimeout(()=>{
     const btn=b.querySelector('.rx-react')
     if(!start||!b.isConnected||!btn)return
     preventNext=b
     present(b,btn,{touch:true,pin:true})
     pressed=b;b.classList.add('rx-pressing')
     setTimeout(()=>{if(preventNext===b)preventNext=null},750)
   },420)
 })
 listen(thread,'pointermove',e=>{
   if(start&&start.id===e.pointerId&&Math.hypot(e.clientX-start.x,e.clientY-start.y)>9)stopTouch()
 },{passive:true})
 for(const type of ['pointerup','pointercancel','lostpointercapture'])listen(thread,type,stopTouch)
 listen(thread,'contextmenu',e=>{
   if(e.target.closest('[data-msg]')&&(pressed||start||e.pointerType==='touch'))e.preventDefault()
 })
 listen(thread,'pointerover',e=>{
   const btn=e.target.closest('.rx-react')
   if(!btn||e.pointerType!=='mouse'||btn.contains(e.relatedTarget))return
   present(btn.closest('[data-msg]'),btn)
 })
 listen(thread,'pointerout',e=>{
   const trigger=e.target.closest('.rx-react')
   if(trigger&&!trigger.contains(e.relatedTarget))panel.later()
 })
 listen(thread,'click',e=>{
   const hit=e.target.closest('[data-msg]')
   if(preventNext&&hit===preventNext){
     preventNext=null;e.preventDefault();e.stopPropagation();return
   }
   const copy=e.target.closest('.rx-stack [data-do],.rx-stack .story-picture,.rx-stack .picture,.rx-stack .jump')
   if(copy){
     if(copy.matches('a')&&(copy.target||e.ctrlKey||e.metaKey||e.shiftKey||e.altKey))return
     const clone=copy.closest('.bubble,.message-options')
     const original=clone.original
     if(copy.matches('.picture,.story-picture')){
       const position=Array.from(clone.querySelectorAll('.picture,.story-picture')).indexOf(copy)
       const img=original?.querySelectorAll('.picture img,.story-picture img')[position]
       if(img)openPhoto(img,copy)
       return
     }
     if(copy.matches('a'))e.preventDefault()
     const target=original?.querySelector(copy.dataset.do?'[data-do="'+copy.dataset.do+'"]':'.jump:not([target])')
     target?.click();return
   }
   if(!hit)return
   const act=e.target.closest('button')
   if(!act)return
   if(act.matches('.rx-react'))present(hit,act,{pin:true,keyboard:e.detail===0,touch:e.pointerType==='touch'})
   else if(act.matches('.rx-reply'))begin(hit)
   else if(act.matches('.rx-badge.mine'))react(hit,act.dataset.face,'me')
   else if(act.matches('.rx-badge'))present(hit,hit.querySelector('.rx-react'),{pin:true})
   else if(act.matches('.rx-quote')){
     const parent=byId.get(hit.dataset.topic)
     if(parent)begin(parent.b)
   }
 },true)
 listen(document,'pointerdown',e=>{
   const t=e.composedPath()[0]
   if(panel.active&&!panel.inside(t))panel.close()
 },true)
 listen(thread,'focusout',e=>{
   if(panel.active&&e.relatedTarget&&!panel.inside(e.relatedTarget)&&!panel.active.contains(e.relatedTarget))panel.close()
 })
 listen(log,'scroll',()=>{if(!selected)panel.close()},{passive:true})
 function dismissReactions(){
   panel.close();stopTouch()
 }
 function hide(){dismissReactions();leave(false)}
 return {
   record,hide,dismissReactions,
   focusedMessages(){
     if(!stack||!transcript||transcript.scrollHeight-transcript.clientHeight-transcript.scrollTop>60)return
     return new Set(Array.from(stack.children,n=>n.dataset.msg).filter(Boolean))
   },
   replyTarget:()=>byId.get(selected)?.source,
   paint(id,me,ink){
     const r=byId.get(id)
     if(!r||r.me===me&&r.ink===ink)return
     r.me=me;r.ink=ink;badges(r)
   },
   forget(id){
     if(selected===id)leave(false)
     byId.delete(id)
   },
   dispose(){hide();controller.abort();observeFooter.disconnect();observer.disconnect();panel.dispose();byId.clear()},
   referenced:()=>byId.get(selected)?.text,
   escape(){
     if(panel.escape())return true
     if(!selected)return false
     leave();return true
   },
   reset(){hide();panel.clear();byId.clear()}
 }
}
