import {emojiPanel,make,iconButton,emoji} from './emoji-panel.js'
import {prepareArrival} from './message-motion.ts'

// Match only the words already in the message. Preserve formatting, code,
// quoted passages and any other links in this bubble.
const cut=s=>Array.from(s).slice(0,74).join('')+(Array.from(s).length>74?'…':'')
export function messageActions({paper,log,thread,input,name,openPhoto,onReaction,onViewport,live,preview=false}){
 const header=thread.querySelector('header'),footer=thread.querySelector('footer')
 const surface=thread.getRootNode().host
 const byId=new Map(),byBubble=new WeakMap(),replies=new Map(),references=new Map(),quoteTargets=new WeakMap()
 let selected=null,overlay=null,stack=null,transcript=null,pressed=null
 let focusFrame=0,topBefore=0,start=null,touchTimer=0,preventNext=null,pressedOption=null
 const controller=new AbortController()
 const phone=matchMedia('(max-width:767px)')
 const stamp=make('time','rx-message-time')
 function clearStamp(){stamp.remove()}
 function toggleStamp(b,y){
   const value=b.title||bubbleOf(b)?.at
   if(!value||stamp.parentNode===b)return clearStamp()
   const rect=b.getBoundingClientRect()
   stamp.style.bottom=rect.height>130?Math.max(10,Math.min(rect.height-27,rect.bottom-y-9))+'px':''
   stamp.textContent=value;stamp.dateTime=value
   b.append(stamp)
 }
 const listen=(node,type,listener,opts)=>node.addEventListener(type,listener,{
   ...(opts===true?{capture:true}:opts),signal:controller.signal
 })
 const panel=emojiPanel({thread,choose:react,reply:begin,release:()=>{if(pressed)pressed.classList.remove('rx-pressing');pressed=null}})
 const observeFooter=new ResizeObserver(()=>thread.style.setProperty('--rx-footer',footer.offsetHeight+'px'))
 observeFooter.observe(footer)
 const passive=matchMedia('(prefers-reduced-motion:reduce)')
 const bubbleOf=b=>byBubble.get(b)||byId.get(b?.dataset?.msg)
 function identify(b){
   const r=bubbleOf(b)
   return r?.by==='user'?'你':name()
 }
 function badges(record,b=record.b){
   const moving=!passive.matches&&!document.hidden&&(!live||!!live())&&b.isConnected
   const band=b.querySelector('.rx-badges')||make('span','rx-badges')
   const faces=new Set([record.me,record.ink].filter(Boolean))
   // Keep a shared face mounted when only its author changes. In particular
   // a save receipt must not reload the image or replay its pop animation.
   const tags=new Map(Array.from(band.children,tag=>[tag.dataset.face,tag]))
   for(const ghost of b.querySelectorAll(':scope > .rx-exit'))ghost.remove()
   for(const [face,tag] of tags)if(!faces.has(face)){
     if(moving&&tag.firstElementChild&&tag.isConnected&&tag.animate&&tag.classList.contains('mine')){
       const ghost=make('span','rx-exit')
       ghost.setAttribute('aria-hidden','true')
       ghost.style.left=(band.offsetLeft+tag.offsetLeft)+'px'
       ghost.style.top=(band.offsetTop+tag.offsetTop)+'px'
       ghost.append(tag.firstElementChild.cloneNode(true))
       b.append(ghost)
       const fade=ghost.animate([
         {transform:'scale(1)',opacity:1},
         {transform:'scale(.82)',opacity:.85,offset:.35},
         {transform:'translateY(3px) scale(.25)',opacity:0}
       ],{duration:155,easing:'cubic-bezier(.4,0,.7,1)',fill:'forwards'})
       fade.onfinish=fade.oncancel=()=>ghost.remove()
     }
     tag.remove()
   }
   let next=band.firstElementChild
   for(const face of faces){
     const mine=record.me===face
     let tag=tags.get(face)
     if(!tag){
       tag=make('button','rx-badge')
       if(!moving)tag.style.animation='none'
       tag.type='button'
       tag.dataset.face=face
       tag.append(emoji(face))
     }
     tag.classList.toggle('mine',mine)
     tag.classList.toggle('theirs',!mine)
     const who=mine?(record.ink===face?'你和'+name():'你'):name()
     tag.dataset.who=who
     tag.setAttribute('aria-label',who+'回应了'+face+(mine?'，点击取消':''))
     if(tag!==next)band.insertBefore(tag,next)
     next=tag.nextElementSibling
   }
   if(!faces.size)band.remove()
   else if(!band.parentNode)b.append(band)
   b.classList.toggle('rx-marked',!!faces.size)
   if(stack&&b===record.b){
     const clone=Array.from(stack.children).find(node=>node.original===b)
     if(clone)badges(record,clone)
   }
 }
 function react(b,face){
   const record=bubbleOf(b)
   if(!record?.b.isConnected||!byId.has(record.id))return
   record.me=record.me===face?null:face
   badges(record)
   onReaction(record.source,record.me)
 }
 function duplicate(source){
   const node=source.cloneNode(true)
   node.querySelectorAll('[id]').forEach(el=>el.removeAttribute('id'))
   node.querySelectorAll('.rx-exit').forEach(el=>el.remove())
   node.querySelector('.retry-one')?.removeAttribute('disabled')
   node.querySelector('.rx-message-time')?.remove()
   const pending=node.querySelector('.rx-badges img:not([src])')
   if(pending){
     node.querySelector('.rx-badges').remove()
     badges(bubbleOf(source),node)
   }
   for(const tag of node.querySelectorAll('.rx-badge'))tag.style.animation='none'
   node.classList.remove('rx-active','rx-pressing')
   node.originalOptions=source.querySelector(':scope > .message-options')
   return node
 }
 let pendingArrival,replyPaper=paper,replyLog=log
 function sync(){
   focusFrame=0
   if(!selected||!stack)return
   const init=!stack.firstElementChild
   const record=byId.get(selected)
   if(!record||!record.b.isConnected)return leave()
   const end=transcript.scrollHeight-transcript.clientHeight-transcript.scrollTop<60
   const incoming=live?.()
   const animate=end&&!init&&!passive.matches&&!document.hidden&&(!live||incoming||pendingArrival)
     ?prepareArrival(stack,transcript,pendingArrival,incoming):undefined
   pendingArrival=undefined
   const tail=[]
   const after=row=>row.nextElementSibling||(row.parentElement===replyPaper?null:row.parentElement.nextElementSibling)
   let parent=after(record.b)
   while(parent){
     if(parent.classList.contains('history-page')){parent=parent.firstElementChild;continue}
     const owner=parent.dataset.optionsFor
     if(owner===selected||owner&&byId.get(owner)?.topic===selected||
       parent.dataset.topic===selected||
       parent.dataset.read&&byId.get(parent.dataset.read)?.topic===selected||
       parent.matches('.waiting')&&(record.started||tail.length))tail.push(parent)
     parent=after(parent)
   }
   const keep=new Set([record.b,...tail])
   for(const clone of [...stack.children])if(clone.original&&!keep.has(clone.original))clone.remove()
   if(init&&record.b.dataset.group)stack.append(make('time','time',record.b.dataset.group))
   for(const b of keep){
     let clone=Array.from(stack.children).find(e=>e.original===b)
     if(clone&&(clone.dataset.msg!==b.dataset.msg||clone.classList.contains('send-failed')!==b.classList.contains('send-failed'))){
       const confirmed=duplicate(b)
       confirmed.original=b
       clone.replaceWith(confirmed)
       clone=confirmed
     }
     if(clone){
       const options=b.querySelector(':scope > .message-options')
       if(clone.originalOptions!==options){
         clone.querySelector(':scope > .message-options')?.remove()
         if(options)clone.append(options.cloneNode(true))
         clone.classList.toggle('has-options',!!options)
         clone.originalOptions=options
       }
       const buttons=options?.querySelectorAll('button')
       clone.querySelectorAll(':scope > .message-options button').forEach((button,index)=>{
         const source=buttons?.[index]
         if(!source)return
         button.disabled=source.disabled
         const checked=source.getAttribute('aria-pressed')
         if(checked!==null)button.setAttribute('aria-pressed',checked)
         else button.removeAttribute('aria-pressed')
         const label=button.querySelector('span'),text=source.querySelector('span')?.textContent
         if(label&&label.textContent!==text)label.textContent=text
       })
     }
     if(!clone){
       const user=b.matches('.bubble.user')&&b!==record.b
       if(user&&!stack.querySelector('[data-topic]')&&b.dataset.group)stack.append(make('time','time',b.dataset.group))
       clone=duplicate(b);clone.original=b;stack.append(clone)
       if(b===record.b)clone.classList.add('rx-chosen')
     }
   }
   const dots=stack.querySelector('.waiting')
   if(dots&&dots!==stack.lastElementChild)stack.append(dots)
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
   replyPaper=record.b.closest('.event-paper')||paper
   replyLog=replyPaper===paper?log:replyPaper.parentElement
   topBefore=replyLog.scrollTop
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
   surface?.setAttribute('data-ink-reply-focus','')
   replyLog.inert=true;header.inert=true
   overlay.addEventListener('pointerdown',e=>{if(e.target===transcript||e.target===stack||e.target===bar||e.target===overlay){e.preventDefault();leave()}})
   transcript.onscroll=()=>{panel.close();onViewport()}
   observer.observe(replyPaper,{childList:true,subtree:true,attributes:true,attributeFilter:['aria-pressed','disabled']})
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
   selected=null;replyLog.inert=false;header.inert=false
   const was=overlay
   overlay=stack=transcript=null
   thread.classList.remove('rx-focusing')
   surface?.removeAttribute('data-ink-reply-focus')
   replyLog.scrollTop=written?replyLog.scrollHeight:topBefore
   replyPaper=paper;replyLog=log
   if(passive.matches||!focus)was.remove()
   else{
     was.inert=true
     const a=was.animate([{opacity:1},{opacity:0}],{duration:170,easing:'ease-out'})
     a.onfinish=a.oncancel=()=>was.remove()
   }
   if(focus)input.focus({preventScroll:true})
 }
 // A quoted message can arrive later, when its older page is prepended.
 // Never retain an excerpt after the source leaves the authorised history.
 function linkReply(record){
   const {b,topic}=record
   const parent=byId.get(topic)
   if(!parent){delete b.dataset.topic;return}
   parent.started=true
   b.dataset.topic=topic
 }
 // Standalone reference rows share the source record, never a stored excerpt.
 // Both optimistic and delivered bubbles can show them; forgetting the source
 // immediately clears every associated preview (including unconfirmed sends).
 function reference(by,topic,prefix=''){
   const key=prefix+topic
   const node=iconButton('CornerDownRight','查看回复的消息','rx-quote rx-quote-'+by)
   const summary=make('span','rx-quote-text')
   node.append(summary)
   const refresh=()=>{
     const parent=byId.get(key)
     node.hidden=!parent
     const text=parent?cut((parent.text||'图片').replace(/\s+/gu,' ').trim()||'图片'):''
     summary.textContent=text
     if(parent)node.setAttribute('aria-label','查看回复的消息，'+identify(parent.b)+'说，'+text)
     else node.setAttribute('aria-label','查看回复的消息')
   }
   if(!references.has(key))references.set(key,new Set())
   references.get(key).add(refresh)
   quoteTargets.set(node,key)
   refresh()
   return {node,dispose(){
     const group=references.get(key)
     group?.delete(refresh)
     if(!group?.size)references.delete(key)
     quoteTargets.delete(node)
     summary.textContent=''
     node.hidden=true
   }}
 }
 function refreshReferences(key){references.get(key)?.forEach(refresh=>refresh())}
 function record(b,by,text,responding,source,at,prefix=''){
   if(!b)return
   const body=b.querySelector('.content')
   const quoteText=body?.childElementCount?Array.from(body.childNodes,n=>n.textContent).join(' ').replace(/\s+/gu,' ').trim():text
   const topic=responding&&prefix+responding
   // A legacy caption shares the server source, but must never replace the
   // media record in this surface's lookup table or own a second delivery.
   const r={id:prefix+source.turnId+':'+source.side+(b.hasAttribute('data-caption')?':caption':''),b,by,text:quoteText,topic,source,at}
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
   if(topic){
     if(!replies.has(topic))replies.set(topic,new Set())
     replies.get(topic).add(r)
     linkReply(r)
   }
   b.dataset.msg=r.id
   byBubble.set(b,r);byId.set(r.id,r)
   replies.get(r.id)?.forEach(linkReply)
   refreshReferences(r.id)
   if(preview)return r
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
   pressedOption?.button.removeAttribute('data-option-pressed')
   pressedOption=null
 }
 listen(thread,'pointerdown',e=>{
   if(phone.matches){
     if(!e.isPrimary||e.button!==0){stopTouch();clearStamp();return}
     preventNext=null
   }else if(e.pointerType==='mouse'||!e.isPrimary||e.button!==0)return
   const option=e.target.closest('.message-options button:enabled')
   if(option){
     stopTouch()
     pressedOption={button:option,id:e.pointerId,x:e.clientX,y:e.clientY}
     option.setAttribute('data-option-pressed','')
     return
   }
   const b=e.target.closest('[data-msg]')
   if(!b||e.target.closest('button:not(.story-picture,.picture),a,.rx-panel,.rx-badge'))return
   stopTouch();start={x:e.clientX,y:e.clientY,id:e.pointerId,b}
   if(phone.matches&&e.target.closest('button'))start.noTime=true
   touchTimer=setTimeout(()=>{
     const btn=b.querySelector('.rx-react')
     if(!start||!b.isConnected||!btn)return
     clearStamp()
     start.noTime=true
     preventNext=b
     present(b,btn,{touch:true,pin:true})
     pressed=b;b.classList.add('rx-pressing')
     setTimeout(()=>{if(preventNext===b)preventNext=null},750)
   },420)
 })
 listen(thread,'pointermove',e=>{
   const gesture=start||pressedOption
   if(gesture&&gesture.id===e.pointerId&&Math.hypot(e.clientX-gesture.x,e.clientY-gesture.y)>9)stopTouch()
 },{passive:true})
 listen(thread,'pointerup',e=>{
   if(phone.matches&&start&&!start.noTime&&start.id===e.pointerId&&start.b.isConnected&&
     Math.hypot(e.clientX-start.x,e.clientY-start.y)<=9)toggleStamp(start.b,e.clientY)
   stopTouch()
 })
 for(const type of ['pointercancel','lostpointercapture'])listen(thread,type,stopTouch)
 listen(thread,'scroll',()=>{if(pressedOption)stopTouch();if(phone.matches){clearStamp();stopTouch()}},true)
 if(phone.addEventListener)listen(phone,'change',()=>{clearStamp();stopTouch()})
 listen(window,'blur',()=>{clearStamp();stopTouch()})
 listen(thread,'contextmenu',e=>{
   if(phone.matches&&e.target.closest('a,button'))return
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
   if(preventNext&&hit===preventNext&&!e.target.closest('.rx-badge,.rx-tools')){
     preventNext=null;e.preventDefault();e.stopPropagation();return
   }
   const copy=e.target.closest('.rx-stack [data-do],.rx-stack .story-picture,.rx-stack .picture,.rx-stack .jump,.rx-stack .retry-one')
   if(copy){
     if(copy.matches('a')&&(copy.target||e.ctrlKey||e.metaKey||e.shiftKey||e.altKey))return
     const clone=copy.closest('.bubble,.ink-notice')||copy.closest('.message-options')
     const original=clone.original
     if(copy.matches('.retry-one')){
       original?.querySelector('.retry-one')?.click()
       return
     }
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
   const quote=e.target.closest('.rx-quote')
   if(quote){
     const parent=byId.get(quoteTargets.get(quote))
     if(parent?.b.isConnected){
       if(preview)parent.b.focus()
       else begin(parent.b)
     }
     return
   }
   if(!hit||preview)return
   const act=e.target.closest('button')
   if(!act)return
   if(act.matches('.rx-react'))present(hit,act,{pin:true,keyboard:e.detail===0,touch:e.pointerType==='touch'})
   else if(act.matches('.rx-reply'))begin(hit)
   else if(act.matches('.rx-badge.mine'))react(hit,act.dataset.face)
   else if(act.matches('.rx-badge'))present(hit,hit.querySelector('.rx-react'),{pin:true})
 },true)
 listen(document,'pointerdown',e=>{
   const t=e.composedPath()[0]
   if(phone.matches){
     if(!e.isPrimary||e.button!==0)stopTouch()
     if(!stamp.parentNode?.contains(t)||t.closest?.('button,a'))clearStamp()
   }
   if(panel.active&&!panel.inside(t))panel.close()
 },true)
 listen(thread,'focusout',e=>{
   if(panel.active&&e.relatedTarget&&!panel.inside(e.relatedTarget)&&!panel.active.contains(e.relatedTarget))panel.close()
 })
 listen(log,'scroll',()=>{if(!selected)panel.close()},{passive:true})
 function dismissReactions(){
   clearStamp();panel.close();stopTouch()
 }
 function hide(){dismissReactions();leave(false)}
 return {
   record,reference,hide,dismissReactions,
   // The same message can appear in the main and activity history at once.
   // Keep local DOM bookkeeping separate, never change the source sent to the API.
   activity(){
     const prefix='activity/'
     return {
       replyTarget:this.replyTarget,
       record:(...args)=>record(...args,prefix),
       reference:(by,topic)=>reference(by,topic,prefix),
       forget:id=>this.forget(prefix+id),
       paint:(id,...args)=>this.paint(prefix+id,...args),
     }
   },
   arrive(id){if(selected)pendingArrival=id},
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
     const record=byId.get(id)
   if(stamp.parentNode===record?.b)clearStamp()
     if(record)byBubble.delete(record.b)
     const siblings=replies.get(record?.topic)
     if(siblings){
       siblings.delete(record)
       if(!siblings.size){
         replies.delete(record.topic)
         const parent=byId.get(record.topic)
         if(parent)parent.started=false
       }
     }
     byId.delete(id)
     replies.get(id)?.forEach(linkReply)
     refreshReferences(id)
   },
   dispose(){hide();controller.abort();observeFooter.disconnect();observer.disconnect();panel.dispose();byId.clear();replies.clear();references.forEach(group=>group.forEach(refresh=>refresh()));references.clear()},
   referenced:()=>byId.get(selected)?.text,
   escape(){
     if(panel.escape())return true
     if(!selected)return false
     leave();return true
   },
   reset(){hide();panel.clear();byId.clear();replies.clear();references.forEach(group=>group.forEach(refresh=>refresh()));references.clear()}
 }
}
