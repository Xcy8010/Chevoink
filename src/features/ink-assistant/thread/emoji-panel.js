import {copyToClipboard} from '../../../lib/clipboard.ts'
import pages from './emoji/map.json'
import {chatSymbols} from './chat-symbols.js'

export function make(tag,style,text){
 const el=document.createElement(tag)
 if(style)el.className=style
 if(text)el.textContent=text
 return el
}
export function iconButton(icon,label,style='rx-icon'){
 const b=make('button',style)
 b.type='button';b.innerHTML=chatSymbols[icon]
 b.setAttribute('aria-label',label)
 return b
}
const groups=[
 ['Clock3','推荐'],['Smile','笑脸与情绪'],['Hand','人物与手势'],['PawPrint','动物与自然'],
 ['ConciergeBell','食物与饮料'],['Car','旅行与地点'],['Volleyball','活动'],['Lightbulb','物品'],
 ['Heart','符号'],['Flag','旗帜']
]
const basic=['🩷','👍','👎','‼️','😂','✔️']
const defaults=basic.concat('👀','🔥')
const aliases={'🩷':'爱心','👍':'赞','👎':'踩','‼️':'双感叹号','😂':'笑哭','✔️':'完成','👌':'收到','👋':'挥手','🙏':'谢谢','🫶':'比心','👍🏻':'点赞'}
let front,bank
// Load only the visible part of the catalogue. Each group contains at
// most 40 original WebP tiles. Share in-flight work across open panels.
const packs=new Map()
async function showTile(img,key){
 if(bank?.[key]){img.src='data:image/webp;base64,'+bank[key];return}
 const page=pages[key]
 if(page===undefined){img.onerror();return}
 try{
   let ready=packs.get(page)
   if(!ready){
     ready=fetch(new URL(`./emoji/pack-${page}.json`,import.meta.url))
       .then(r=>{if(!r.ok)throw Error('unavailable');return r.json()})
     if(packs.size>=10)packs.delete(packs.keys().next().value)
     packs.set(page,ready)
   }
   const data=await ready
   if(data[key])img.src='data:image/webp;base64,'+data[key]
   else img.onerror()
 }catch{packs.delete(page);img.onerror()}
}
const warm=()=>{
  if(!front)front=fetch(new URL('./emoji/first.json',import.meta.url)).then(r=>r.ok?r.json():{}).then(data=>{bank=data}).catch(()=>{front=null})
  return front
}
const toKey=char=>Array.from(char).filter(s=>s!=='\ufe0f').map(s=>s.codePointAt(0).toString(16).padStart(4,'0')).join('-')
let catalog,loading
async function loadCatalog(){
 if(!loading)loading=fetch(new URL('./emoji/index.json',import.meta.url)).then(r=>{
   if(!r.ok)throw Error('unavailable')
   return r.json()
 }).then(data=>{
   // Keep a stable visual style even on machines missing recent emoji glyphs.
   catalog=data.filter((_,i)=>i!==2).map(rows=>rows.filter(r=>r[3]))
   return catalog
 }).catch(()=>{loading=null;return null})
 return loading
}
export function emoji(face,key=toKey(face),defer=false){
 const span=make('span','rx-emoji',face)
 span.setAttribute('aria-hidden','true')
 const img=make('img')
 img.width=32;img.height=32;img.alt='';img.draggable=false
 img.decoding='async'
 img.onerror=()=>{img.remove();span.classList.add('native-emoji')}
 if(defer)img.dataset.source=key
 else void showTile(img,key)
 span.append(img)
 return span
}
// Composer tiles use the exact existing local artwork. Observe visible
// tiles together instead of decoding an entire paginated gallery on open.
export const hasEmojiTile=key=>!!key&&pages[key]!==undefined
let pickerObserver
const pickerImages=new Set()
export function mountPickerEmoji(host,face){
 const key=toKey(face),span=emoji(face,key,true),img=span.lastElementChild
 span.classList.add('picker-art')
 img.addEventListener('load',()=>{span.dataset.ready='true'},{once:true})
 host.append(span)
 if(typeof IntersectionObserver==='function'){
   pickerObserver??=new IntersectionObserver(items=>{
     for(const item of items)if(item.isIntersecting&&pickerImages.has(item.target)){
       const tile=item.target
       pickerObserver?.unobserve(tile);pickerImages.delete(tile)
       void showTile(tile,tile.dataset.source)
     }
   },{rootMargin:'90px'})
   pickerImages.add(img);pickerObserver.observe(img)
 }else void showTile(img,key)
 return ()=>{
   pickerObserver?.unobserve(img);pickerImages.delete(img);span.remove()
   if(!pickerImages.size){pickerObserver?.disconnect();pickerObserver=undefined}
 }
}
// Render known message emoji with the same local catalogue used by reactions.
// Preserve text for copying, accessibility and native fallback. Only run on
// newly mounted message content; do not alter code, links or quoted excerpts.
const emojiLike=/\p{Emoji_Presentation}|\uFE0F|\u20E3/u
let messageGraphemes
export function renderInlineEmoji(root,labeled=false){
 if(!emojiLike.test(root.textContent||'')||typeof Intl.Segmenter!=='function')return
 messageGraphemes??=new Intl.Segmenter(undefined,{granularity:'grapheme'})
 const doc=root.ownerDocument,walker=doc.createTreeWalker(root,4),nodes=[]
 for(let node=walker.nextNode();node;node=walker.nextNode()){
   const parent=node.parentElement
   if(!emojiLike.test(node.data)||parent?.closest('code,pre,kbd,samp,a,blockquote,.context-label,.rx-emoji'))continue
   // Labeled messages preserve their literal text and context chips. Only the
   // direct message text may use the same catalogue; never rewrite a chip.
   if(parent?.closest('.ink-verbatim')&&!(labeled&&parent===root))continue
   nodes.push(node)
 }
 for(const node of nodes){
   const text=node.data,fragment=doc.createDocumentFragment()
   let cursor=0,changed=false
   for(const {segment,index} of messageGraphemes.segment(text)){
     if(!emojiLike.test(segment))continue
     const key=toKey(segment)
     if(pages[key]===undefined)continue
     fragment.append(text.slice(cursor,index))
     const face=emoji(segment,key)
     face.classList.add('inline','native-emoji')
     face.removeAttribute('aria-hidden')
     face.querySelector('img')?.addEventListener('load',()=>face.classList.remove('native-emoji'),{once:true})
     fragment.append(face)
     cursor=index+segment.length;changed=true
   }
   if(changed){fragment.append(text.slice(cursor));node.replaceWith(fragment)}
 }
}
function tile(value,label,key,chosen){
 const b=make('button','rx-tile')
 b.type='button'
 b.dataset.face=value
 b.setAttribute('aria-label',label||aliases[value]||value)
 b.setAttribute('aria-pressed',String(chosen===value))
 b.append(emoji(value,key||undefined,!!key))
 return b
}
const bound=(x,min,max)=>Math.max(min,Math.min(x,max))
export function emojiPanel({thread,choose,reply,release}){
 let root,trigger,owner,last,more,expanded=false,closing,observer,pinned=false,inTouch=false
 let recent=[]
 const list=()=>[...new Set([...recent,...defaults])].slice(0,8)
 const close=(back=false)=>{
   clearTimeout(closing)
   observer?.disconnect();observer=null
   if(!root)return
   root.remove()
   const button=trigger
   trigger?.setAttribute('aria-expanded','false')
   owner?.classList.remove('rx-active')
   root=owner=trigger=more=null;expanded=pinned=inTouch=false
   release()
   if(back&&button?.isConnected)button.focus({preventScroll:true})
 }
 function position(){
   if(!root||!trigger)return
   if(!trigger.isConnected)return close()
   const t=thread.getBoundingClientRect(),r=trigger.getBoundingClientRect()
   const width=root.offsetWidth,height=root.offsetHeight
   const pos=inTouch?owner.getBoundingClientRect():r
   const anchor=inTouch?pos.left+pos.width/2+width/2:r.right+2
   const left=bound(anchor-t.left-width,8,t.width-width-8)
   const proposed=pos.top-t.top-height-6
   const canBelow=pos.bottom+height+6<=t.bottom-6
   const y=proposed<9&&canBelow?pos.bottom-t.top+6:proposed
   const top=bound(y,7,t.height-height-7)
   root.style.left=left+'px';root.style.top=top+'px'
   root.style.transformOrigin=bound(anchor-t.left-left,0,width)+'px '+(top<pos.top-t.top?'bottom':'top')
 }
 function commit(value){
   const from=owner
   if(value!==last)recent=[value,...recent.filter(k=>k!==value)].slice(0,8)
   close()
   choose(from,value)
 }
 function later(){
   clearTimeout(closing)
   if(root&&!expanded&&!pinned)closing=setTimeout(()=>{if(root&&!root.matches(':hover,:focus-within')&&!trigger.matches(':hover'))close()},240)
 }
 function show(target,button,value,{pin=false,touch=false,keyboard=false}={}){
   if(root&&owner===target){
     clearTimeout(closing)
     if(pin)pinned=true
     if(keyboard)root.querySelector('button')?.focus({preventScroll:true})
     return
   }
   close()
   warm();loadCatalog()
   owner=target;trigger=button;last=value;pinned=pin;inTouch=touch
   owner.classList.add('rx-active')
   trigger.setAttribute('aria-expanded','true')
   root=make('div','rx-panel')
   root.setAttribute('role','group');root.setAttribute('aria-label','回应消息')
   root.onpointerenter=()=>clearTimeout(closing)
   root.onpointerleave=later
   root.onclick=e=>{
     const f=e.target.closest('[data-face]')
     if(f)commit(f.dataset.face)
   }
   root.onkeydown=keys
   thread.append(root)
   quick(keyboard)
 }
 function quick(keyboard=false){
   expanded=false;observer?.disconnect()
   root.className='rx-panel'
   root.replaceChildren()
   const row=make('div','rx-quick')
   for(const f of basic)row.append(tile(f,null,null,last))
   more=iconButton('SmilePlus','更多表情','rx-more')
   more.onclick=expand;row.append(more)
   root.append(row)
   if(inTouch){
     const respond=iconButton('CornerDownLeft','回复这条消息','rx-touch-reply')
     respond.append(make('span','','回复'))
     respond.onclick=()=>{const b=owner;close();reply(b)}
     root.classList.add('rx-press')
     const parts=matchMedia('(max-width:767px)').matches?Array.from(owner.querySelectorAll(':scope > .content')):[]
     const text=parts.map(part=>part.innerText).join('\n')
     if(text.trim()){
       const row=make('div','rx-touch-actions')
       const copy=make('button','rx-touch-copy')
       copy.type='button'
       copy.setAttribute('aria-label','复制消息')
       const label=make('span','','复制')
       label.setAttribute('aria-live','polite')
       copy.append(make('span','rx-copy-icon'),label)
       copy.onclick=async()=>{
         const ok=await copyToClipboard(text,row)
         if(!copy.isConnected)return
         label.textContent=ok?'已复制':'复制失败'
         if(ok)setTimeout(()=>{if(copy.isConnected)close()},780)
       }
       row.append(copy,respond);root.append(row)
     }else root.append(respond)
   }
   position()
   if(keyboard)row.firstElementChild.focus({preventScroll:true})
 }
 function keys(e){
   if(e.key==='Escape'){e.preventDefault();e.stopPropagation();escape();return}
   if(e.target.matches('input')&&e.key!=='ArrowDown')return
   if(!['ArrowRight','ArrowLeft','ArrowDown','ArrowUp','Home','End'].includes(e.key))return
   const nodes=Array.from(root.querySelectorAll(expanded?'.rx-grid button':'.rx-quick button'))
   if(!nodes.length)return
   e.preventDefault();e.stopPropagation()
   const i=nodes.indexOf(e.target),step=expanded?8:1
   const delta={ArrowRight:1,ArrowLeft:-1,ArrowUp:-step,ArrowDown:step}
   const next=e.key==='End'?nodes.length-1:e.key==='Home'||i<0?0:bound(i+delta[e.key],0,nodes.length-1)
   nodes[next].focus({preventScroll:true});nodes[next].scrollIntoView({block:'nearest'})
 }
 function escape(){
   if(!root)return false
   if(expanded){quick();more.focus({preventScroll:true})}
   else close(true)
   return true
 }
 async function expand(){
   if(!root||expanded)return
   expanded=true;pinned=true
   const current=root,rect=root.getBoundingClientRect()
   root.className='rx-panel rx-expanded'
   const bar=make('div','rx-look')
   const back=iconButton('ArrowLeft','返回常用表情')
   back.onclick=escape
   const input=make('input','rx-query')
   input.type='text';input.placeholder='搜索表情符号';input.maxLength=50
   input.autocomplete='off';input.setAttribute('aria-label','搜索表情符号')
   const clear=make('button','rx-clear','清除')
   clear.type='button'
   clear.setAttribute('aria-label','清除搜索或最近使用的表情')
   bar.append(back,input,clear)
   const tabs=make('div','rx-tabs'),scroll=make('div','rx-scroll')
   tabs.setAttribute('role','group');tabs.setAttribute('aria-label','表情分类')
   root.replaceChildren(bar,tabs,scroll)
   position()
   const now=root.getBoundingClientRect()
   if(!matchMedia('(prefers-reduced-motion:reduce)').matches){
     root.animate([{clipPath:'inset('+[rect.top-now.top,now.right-rect.right,now.bottom-rect.bottom,rect.left-now.left].map(x=>Math.max(0,x)+'px').join(' ')+' round 24px)',opacity:.65},{clipPath:'inset(0 round 13px)',opacity:1}],{duration:200,easing:'cubic-bezier(.18,.76,.26,1)'})
   }
   if(!inTouch&&thread.clientWidth>=530)input.focus({preventScroll:true})
   const [data]=await Promise.all([loadCatalog(),warm()])
   if(!expanded||current!==root||scroll.parentNode!==current)return
   if(!data){quick();return}
   const flat=data.flat(),byFace=new Map(flat.map(r=>[r[0],r]))
   const buttons=groups.map(([icon,title],i)=>{
     const b=iconButton(icon,title)
     b.onclick=()=>{
       if(input.value){input.value='';render()}
       const section=scroll.querySelector('[data-group="'+i+'"]')
       if(section){
         scroll.scrollTo({top:section.offsetTop-3,behavior:matchMedia('(prefers-reduced-motion:reduce)').matches?'instant':'smooth'})
         select(i)
       }
     }
     tabs.append(b);return b
   })
   function select(i){
     buttons.forEach((b,n)=>b.setAttribute('aria-pressed',String(n===i)))
   }
   // Only nearby rows request their original local WebP assets.
   observer=new IntersectionObserver(items=>{
     for(const item of items)if(item.isIntersecting&&item.target.isConnected){
       const img=item.target
       void showTile(img,img.dataset.source)
       observer?.unobserve(img)
     }
   },{root:scroll,rootMargin:'90px 0px'})
   function section(rows,index,label){
     const block=make('section','rx-part')
     block.dataset.group=index
     const grid=make('div','rx-grid')
     for(const [value,title,,key] of rows){
       const btn=tile(value,title,key,last)
       grid.append(btn)
       observer.observe(btn.firstElementChild.lastElementChild)
     }
     if(label)block.append(make('h4','',label))
     block.append(grid);scroll.append(block)
   }
   function render(){
     observer.disconnect();scroll.replaceChildren()
     scroll.scrollTop=0
     const keyword=input.value.trim().toLowerCase()
     root.classList.remove('rx-scrolled')
     if(keyword){
       select(-1)
       const hits=flat.filter(([face,label,words])=>(face+' '+label+' '+words+' '+(aliases[face]||'')).toLowerCase().includes(keyword))
       if(hits.length)section(hits,-1,'')
       else scroll.append(make('p','rx-nothing','没有找到这个表情'))
     }else{
       section(list().map(value=>byFace.get(value)).filter(Boolean),0,'推荐')
       data.forEach((rows,n)=>section(rows,n+1,groups[n+1][1]))
       select(0)
     }
   }
   scroll.onscroll=()=>{
     if(!root||!expanded||input.value)return
     const first=Array.from(scroll.children).filter(b=>b.offsetTop<=scroll.scrollTop+27).at(-1)
     root.classList.toggle('rx-scrolled',scroll.scrollTop>40&&!input.matches(':focus'))
     select(Number(first?.dataset.group||0))
   }
   clear.onclick=()=>{
     if(input.value)input.value=''
     else recent=[]
     render();input.focus({preventScroll:true})
   }
   input.oninput=()=>{if(!root||!expanded)return;render()}
   input.onkeydown=e=>{
     if(e.key==='Enter'&&!e.isComposing){
       e.preventDefault()
       const first=scroll.querySelector('button')
       if(input.value&&first)commit(first.dataset.face)
     }
   }
   input.onblur=()=>{if(root===current&&scroll.scrollTop>40&&!input.value)root.classList.add('rx-scrolled')}
   scroll.onpointerdown=()=>{if(input.matches(':focus'))input.blur()}
   render()
 }
 const resize=new ResizeObserver(position)
 resize.observe(thread)
 return {show,close,escape,later,position,dispose(){resize.disconnect();close();observer?.disconnect()},clear(){recent=[];close()},get active(){return owner},inside(target){return root?.contains(target)||trigger?.contains(target)}}
}
