import { messageEnter } from '../../../lib/message-enter.ts'
import { isMobileClientPlatform as onPhonePlatform } from '../../../lib/desktop-app.ts'
const touchLayout=()=>onPhonePlatform()||matchMedia('(max-width:767px)').matches
import {icons} from './icons.js'
const glyph = name => '<svg aria-hidden="true" viewBox="0 0 24 24">'+icons[name]+'</svg>'
import {photoSource,photoCanvas} from './photo-canvas.js'
import {photoGestures} from './photo-gestures.js'

const memory=new WeakMap()
const lowMotion=matchMedia('(prefers-reduced-motion: reduce)')
const signatures={
 images:'<rect x="5" y="3" width="15" height="14" rx="3" transform="rotate(10 12 10)"/><rect x="2" y="9" width="14" height="12" rx="3" transform="rotate(-12 9 15)" fill="var(--pv-control)"/><path d="m3 18 4-4 3 2 2-2 4 3"/><circle cx="11" cy="11.5" r=".7"/>',
 draw:'<path d="M2 14C12 3 17 .5 14.5 6S2 21 8 18s12-11 9-5-4 9 5 3"/>',
 comment:'<path d="M9 3H6a3 3 0 0 0-3 3v3m0 6v3a3 3 0 0 0 3 3h3M15 3h3a3 3 0 0 1 3 3v3M11 11l10 4.5-4.8 1.2L15 21z"/>',
 cut:'<rect x="3" y="3" width="18" height="18" rx="4"/><path d="M4 10 10 4m4 16 6-6M4 18l4-4m8-5 4-4"/><ellipse cx="12" cy="12" rx="4" ry="5.2" transform="rotate(40 12 12)"/>',
 resize:'<rect x="3" y="8" width="14" height="12" rx="2.5"/><path d="M7 8V6a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-2"/>',
 undo:'<path d="m8 4-5 5 5 5M3 9h11a6 6 0 0 1 0 12h-3"/>',
 redo:'<path d="m16 4 5 5-5 5m5-5H10a6 6 0 0 0 0 12h3"/>',
}
const icon=key=>signatures[key]?'<svg aria-hidden="true" viewBox="0 0 24 24">'+signatures[key]+'</svg>':glyph(key)
const el=(tag,style,text)=>{
 const n=document.createElement(tag);if(style)n.className=style
 if(text!=null)n.textContent=text
 return n
}
function button(style,label,key,withText=false){
 const b=el('button',style)
 b.type='button';b.setAttribute('aria-label',label);b.title=label
 if(key)b.innerHTML=icon(key)
 if(withText)b.append(el('span','',label))
 return b
}
const nameOf=img=>{
 const title=img.closest('.story-cover')?.querySelector('.story-book-title')?.textContent
 return title?'《'+title+'》封面':img.alt||'图像'
}
const skin=(tag,cls,children)=>{const n=el(tag,cls);n.append(...children);return n}

export function photoViewer({sheet,images,selected,trigger,onClose,onSend}){
 const box=el('dialog','photo-room')
 box.setAttribute('aria-label','图像查看器')
 const left=button('photo-btn photo-library','图像','images',true)
 const zoom=button('photo-btn photo-zoom','适应窗口','',true)
 for(const b of [left,zoom]){
   b.insertAdjacentHTML('beforeend',glyph('ChevronDown'))
   b.setAttribute('aria-expanded','false');b.setAttribute('aria-haspopup','true')
 }
 const save=button('photo-btn','下载图像','ArrowDownToLine')
 const close=button('photo-btn photo-close','关闭图像','X')
 const top=skin('div','photo-header',[left,zoom,save,close])
 const paper=el('canvas','photo-paper'),pins=el('div','photo-pins')
 const board=skin('div','photo-board',[paper,pins])
 const stage=skin('div','photo-stage',[board])
 const grip=button('photo-grip',touchLayout()?'拖动工具栏，轻点复位':'拖动工具栏，双击复位','GripVertical')
 if(touchLayout()){
   grip.dataset.tapToReset=''
   grip.style.display='inline-flex'
   grip.style.width='clamp(32px,9vw,40px)'
   grip.style.height='42px'
 }
 const tools=[['draw','标注','draw'],['comment','添加评论','comment'],['cut','移除背景','cut'],['erase','擦除','Eraser'],['size','调整大小','resize']]
 const buttons=tools.map(([key,title,svg])=>{
   const b=button('photo-tool',title,svg,true)
   b.dataset.tool=key;b.onclick=()=>action(key,b)
   return b
 })
 const toolbar=skin('div','photo-tools',[grip,...buttons])
 toolbar.setAttribute('role','toolbar');toolbar.setAttribute('aria-label','图像工具')
 const undo=button('photo-btn','撤销','undo'),redo=button('photo-btn','重做','redo')
 const revisions=skin('div','photo-revisions',[undo,redo])
 const upload=el('input');upload.type='file';upload.accept='image/png,image/jpeg,image/webp';upload.hidden=true
 const plus=button('photo-add','添加参考图','Plus')
 const field=el('textarea')
 const enter=messageEnter()
 if(enter.mobile)field.enterKeyHint='enter'
 field.placeholder='描述修改内容';field.setAttribute('aria-label',field.placeholder)
 field.rows=1;field.maxLength=1800
 const send=button('photo-send','发送修改要求','ArrowUp')
 send.type='submit';send.disabled=true
 const composer=skin('form','photo-input',[upload,plus,field,send])
 const notice=el('div','photo-notice')
 notice.hidden=true;notice.setAttribute('role','status')
 const pop=el('div','photo-pop');pop.hidden=true
 box.append(top,stage,toolbar,composer,revisions,notice,pop)
 sheet.append(box)
 let entry=null,image=null,editor=null,tool='',popKey='',saved=null,disposed=false,token=0,noticeTimer=0,active=false
 let thumbnail=null
 const showText=txt=>{
   clearTimeout(noticeTimer);notice.textContent=txt;notice.hidden=false
   noticeTimer=setTimeout(()=>{notice.hidden=true},2500)
 }
 function setTool(next=''){
   tool=next;stage.dataset.tool=next
   for(const b of buttons)b.setAttribute('aria-pressed',String(b.dataset.tool===next))
 }
 function closePop(){
   if(!popKey)return false
   const original=saved;popKey='';pop.hidden=true;pop.replaceChildren()
   if(original){original.setAttribute('aria-expanded','false');original.focus({preventScroll:true})}
   saved=null
   return true
 }
 // A full-screen viewer owns the visual viewport. Clamp menus to the
 // remaining safe edges instead of moving them onto system/IME controls.
 function placePop(x,y){
   const style=getComputedStyle(box)
   const left=Math.max(8,parseFloat(style.paddingLeft)||0)
   const right=Math.max(8,parseFloat(style.paddingRight)||0)
   const upper=Math.max(8,parseFloat(getComputedStyle(top).paddingTop)||0)
   const lower=Math.max(8,parseFloat(style.paddingBottom)||0)
   pop.style.left=Math.max(left,Math.min(x,box.clientWidth-pop.offsetWidth-right))+'px'
   pop.style.top=Math.max(upper,Math.min(y,box.clientHeight-pop.offsetHeight-lower))+'px'
 }
 function reveal(trigger,key,children){
   if(popKey===key){closePop();return}
   closePop()
   saved=trigger;popKey=key
   pop.dataset.menu=key;pop.replaceChildren(...children);pop.hidden=false
   trigger?.setAttribute('aria-expanded','true')
   const r=trigger?.getBoundingClientRect()||board.getBoundingClientRect()
   const w=pop.offsetWidth,h=pop.offsetHeight
   const x=key==='gallery'?r.left:key==='zoom'?r.right-w:r.left+(r.width-w)/2
   const y=key==='gallery'||key==='zoom'?r.bottom+6:r.top-h-7
   placePop(x-box.getBoundingClientRect().left,y-box.getBoundingClientRect().top)
   ;(pop.querySelector('input')||pop.querySelector('[aria-current="true"]')||pop.querySelector('button'))?.focus({preventScroll:true})
 }
 function exit(force=false){
   if(disposed)return
   disposed=true;token++;clearTimeout(noticeTimer)
   gestures.dispose()
   if(thumbnail)URL.revokeObjectURL(thumbnail.src)
   const end=()=>{
     box.close();box.remove();paper.width=paper.height=1
     onClose()
     if(!force&&trigger?.isConnected)trigger.focus({preventScroll:true})
   }
   if(force||lowMotion.matches||!box.open){end();return}
   box.classList.add('leaving')
   box.animate([{opacity:1},{opacity:0}],{duration:145,fill:'forwards'}).finished.then(end,end)
 }
 function changed(){
   if(!editor)return
   undo.disabled=!entry.done.length;redo.disabled=!entry.redo.length
   revisions.hidden=undo.disabled&&redo.disabled
   board.classList.toggle('transparent',entry.done.some(op=>op.type==='cut'||op.type==='erase'))
   pins.replaceChildren()
   editor.notes().forEach((note,i)=>{
     const p=button('photo-pin',note.text)
     p.textContent=i+1;p.style.left=note.x*100+'%';p.style.top=note.y*100+'%'
     p.onclick=()=>onNote(note,p)
     pins.append(p)
   })
 }
 const gestures=photoGestures({stage,board,toolbar,grip,editor:()=>editor,tool:()=>tool,onNote,changed,closePop,
   exit:()=>exit(),display:factor=>{
     const label=factor?Math.round(factor*100)+'%':'适应窗口'
     zoom.firstElementChild.textContent=label
     zoom.setAttribute('aria-label','缩放，'+label);zoom.title=label
   }})
 function jumpHistory(forward){
   if(!editor)return
   closePop();editor.travel(forward);gestures.apply();changed()
 }
 undo.onclick=()=>jumpHistory(false);redo.onclick=()=>jumpHistory(true)
 function onNote(point,anchor){
   const note=el('input');note.type='text';note.maxLength=70;note.placeholder='写下评论';note.value=point.text||''
   note.setAttribute('aria-label','评论内容')
   const commit=button('photo-primary','保存评论','Check')
   const remove=button('','删除评论','X')
   function put(text){
     editor.save({...point,id:point.id||crypto.randomUUID(),text,type:'comment'},false)
     closePop();changed();setTool()
   }
   commit.onclick=()=>{if(note.value.trim())put(note.value.trim())}
   remove.onclick=()=>put('')
   note.onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing){e.preventDefault();commit.click()}}
   reveal(anchor||buttons[1],'comment',[note,...(point.id?[remove]:[]),commit])
 }
 function inputSize(){
   field.style.height='auto'
   field.style.height=Math.min(116,field.scrollHeight)+'px'
   send.disabled=active||!editor||!field.value.trim()
 }
 function resizeMenu(trigger){
   const {w,h}=editor.size()
   const width=el('input'),height=el('input')
   for(const [node,label,n] of [[width,'宽度',w],[height,'高度',h]]){
     node.type='number';node.min='1';node.max='8192';node.step='1';node.value=n
     node.setAttribute('aria-label',label)
   }
   const keep=el('input');keep.type='checkbox';keep.checked=true
   width.oninput=()=>{if(keep.checked)height.value=Math.max(1,Math.round(width.valueAsNumber*h/w))}
   height.oninput=()=>{if(keep.checked)width.value=Math.max(1,Math.round(height.valueAsNumber*w/h))}
   const ok=button('photo-primary','应用',null,true)
   ok.onclick=()=>{
     const nw=width.valueAsNumber,nh=height.valueAsNumber
     if(!width.checkValidity()||!height.checkValidity()||!nw||!nh||nw*nh>16000000){
       showText('请将宽高设为 1 至 8192 像素，总计不超过 1600 万像素。');return
     }
     if(nw!==w||nh!==h)editor.save({type:'size',w:nw,h:nh})
     closePop();gestures.zoom(0);changed()
   }
   for(const field of [width,height])field.onkeydown=e=>{
     if(e.key==='Enter'&&!e.isComposing){e.preventDefault();ok.click()}
   }
   const dims=skin('div','photo-dims',[skin('label','',['宽度',width]),'×',skin('label','',['高度',height])])
   reveal(trigger,'size',[dims,skin('div','photo-fit-options',[skin('label','',[keep,'保持比例']),ok])])
 }
 function action(key,button){
   if(!editor||active)return
   if(key==='size'){setTool();resizeMenu(button);return}
   closePop()
   if(key==='cut'){
     setTool()
     if(entry.done.some(op=>op.type==='cut')){showText('已移除背景，可用撤销还原。');return}
     if(!editor.save({type:'cut'}))showText('背景和主体太接近了，试试用擦除修整边缘。')
     changed();return
   }
   setTool(tool===key?'':key)
 }
 async function choose(img,opening=false){
   if(!img||active)return
   const loadId=++token
   closePop();setTool()
   if(entry)entry.draft=field.value
   if(thumbnail){URL.revokeObjectURL(thumbnail.src);thumbnail.parentElement.remove();thumbnail=null}
   editor=null;board.hidden=true;save.disabled=true;send.disabled=true;revisions.hidden=true
   field.value='';field.readOnly=true;plus.disabled=true;notice.hidden=true;clearTimeout(noticeTimer)
   const origin=opening?(trigger?.querySelector('img')||trigger||img).getBoundingClientRect():null
   try{
     if(!img.complete||!img.naturalWidth)await img.decode()
     if(loadId!==token)return
     if(!img.naturalWidth||!img.naturalHeight)throw Error('dimensions')
     const source=photoSource(img)
     image=img
     entry=memory.get(img)??{done:[],redo:[],draft:''}
     memory.set(img,entry)
     paper.setAttribute('aria-label',img.alt||nameOf(img))
     editor=photoCanvas(paper,source,entry)
     field.value=entry.draft;field.readOnly=false;plus.disabled=false
     if(entry.reference)addReference(entry.reference)
     board.hidden=false;save.disabled=false
     inputSize();changed();gestures.reset()
     if(!lowMotion.matches){
       const rect=board.getBoundingClientRect()
       const dx=origin?origin.left-rect.left+(origin.width-rect.width)/2:0
       const dy=origin?origin.top-rect.top+(origin.height-rect.height)/2:0
       const from=origin?.width&&rect.width?Math.min(1,origin.width/rect.width):.98
       board.animate([{opacity:.35,translate:dx+'px '+dy+'px',scale:String(from)},{opacity:1,translate:'0 0',scale:'1'}],
         {duration:opening?285:170,easing:'cubic-bezier(.2,.76,.2,1)'})
     }
   }catch{if(loadId===token)showText('这张图暂时打不开，试试其他图片。')}
 }
 function option(label,current,fn){
   const b=button('photo-option',label,null,true)
   b.setAttribute('aria-current',String(current))
   if(current)b.insertAdjacentHTML('beforeend',glyph('Check'))
   b.onclick=fn
   return b
 }
 left.onclick=()=>{
   const list=images.map((img,i)=>{
     const b=option(nameOf(img),img===image,()=>choose(img))
     const thumb=el('img');thumb.src=img.currentSrc||img.src;thumb.alt=''
     b.prepend(thumb)
     b.onkeydown=e=>{if(e.key==='ArrowDown'||e.key==='ArrowUp'){e.preventDefault();list[(i+(e.key==='ArrowDown'?1:-1)+list.length)%list.length].focus()}}
     return b
   })
   reveal(left,'gallery',list)
 }
 zoom.onclick=()=>{
   const list=[0,.25,.5,.75,1,1.25,1.5,2,3,4].map((n,i)=>{
     const label=n?n*100+'%':'适应窗口'
     const b=option(label,zoom.firstElementChild.textContent===label,()=>{closePop();gestures.zoom(n)})
     b.onkeydown=e=>{if(e.key==='ArrowDown'||e.key==='ArrowUp'){e.preventDefault();list[(i+(e.key==='ArrowDown'?1:-1)+list.length)%list.length].focus()}}
     return b
   })
   reveal(zoom,'zoom',list)
 }
 function addReference(file){
   if(!file||!entry)return
   if(!/^image\/(png|webp|jpeg)$/.test(file.type)||file.size>10*1024*1024){
     showText('请选择 10 MB 以内的 PNG、JPG 或 WebP 图片。');return
   }
   if(thumbnail){URL.revokeObjectURL(thumbnail.src);thumbnail.parentElement.remove()}
   entry.reference=file
   const b=button('photo-ref','移除参考图','X')
   thumbnail=el('img')
   thumbnail.src=URL.createObjectURL(file);thumbnail.alt=file.name
   b.prepend(thumbnail)
   b.onclick=()=>{URL.revokeObjectURL(thumbnail.src);thumbnail=null;b.remove();delete entry.reference}
   field.before(b)
 }
 function hold(value){
   active=value;save.disabled=value;plus.disabled=value;left.disabled=value;field.readOnly=value
   inputSize()
 }
 save.onclick=async()=>{
   if(active||!editor)return
   closePop()
   hold(true)
   try{
     const link=el('a')
     const original=image.currentSrc||image.src
     const localUpload=image.closest('.picture,.photo-thumb')&&original.startsWith('blob:')
     const localArt=image.classList.contains('story-art')&&
       new URL(original).origin===location.origin&&/\.webp$/i.test(original)&&
       Math.abs(image.naturalWidth-editor.size().w*image.naturalHeight/editor.size().h)<1
     if(!entry.done.length&&(localUpload||localArt)){
       link.href=original
       link.download=nameOf(image)+(localArt?'.webp':'')
     }else{
       const file=await editor.exportFile(nameOf(image))
       if(disposed)return
       const url=URL.createObjectURL(file)
       link.href=url;link.download=file.name
       setTimeout(()=>URL.revokeObjectURL(url),30000)
     }
     link.hidden=true;box.append(link);link.click();link.remove()
   }catch{showText('暂时无法保存这张图。请稍后再试。')}
   finally{if(!disposed)hold(false)}
 }
 plus.onclick=()=>upload.click()
 upload.onchange=()=>{addReference(upload.files[0]);upload.value=''}
 field.oninput=()=>{if(entry)entry.draft=field.value;inputSize()}
 field.onkeydown=e=>{
   if(touchLayout())return
   if(enter.sends(e)){e.preventDefault();composer.requestSubmit()}
 }
 composer.onsubmit=async e=>{
   e.preventDefault()
   if(active||!editor||!field.value.trim())return
   const text=field.value.trim()
   hold(true)
   try{
     const file=await editor.exportFile(nameOf(image))
     if(disposed)return
     const blocked=onSend({text,file,reference:entry.reference})
     if(blocked){showText(blocked);return}
     entry.draft='';delete entry.reference
     exit()
   }catch{showText('这张图没能送出。请保留原图，再试一次。')}
   finally{if(!disposed)hold(false)}
 }
 box.addEventListener('pointerdown',e=>{
   if(!popKey||pop.contains(e.target)||saved?.contains(e.target)||stage.contains(e.target))return
   closePop()
 },true)
 close.onclick=()=>exit()
 box.oncancel=e=>{e.preventDefault();if(!closePop())exit()}
 box.onkeydown=e=>{
   e.stopPropagation()
   if(e.key==='Escape'){
     e.preventDefault()
     if(closePop())return
     if(tool){setTool();return}
     exit();return
   }
   if(e.target.matches('input,textarea')||e.isComposing||popKey||active)return
   if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='z'){e.preventDefault();jumpHistory(e.shiftKey);return}
   if(e.ctrlKey||e.metaKey||e.altKey)return
   if(['+','=','-','0','1'].includes(e.key)){
     e.preventDefault()
     if(e.key==='0'||e.key==='1')gestures.zoom(Number(e.key))
     else gestures.step(e.key==='-'?.8:1.25)
   }
   if(images.length>1&&['ArrowLeft','ArrowRight'].includes(e.key)){
     e.preventDefault()
     choose(images[(images.indexOf(image)+(e.key==='ArrowLeft'?-1:1)+images.length)%images.length])
   }
 }
 box.addEventListener('contextmenu',e=>e.stopPropagation())
 // Keep the active input above the virtual keyboard, including comment
 // and resize popovers. The keyboard can resize between pointerdown and click.
 const visual=window.visualViewport
 const viewport=()=>{
   if(visual&&visual.scale===1){
     box.style.height=Math.round(visual.height)+'px'
     box.style.top=Math.round(visual.offsetTop)+'px'
     // The visual viewport may already exclude the IME or part of a safe edge.
     // Subtract only that consumed space from the shared remaining insets.
     box.style.setProperty('--photo-viewport-top-loss',Math.max(0,visual.offsetTop)+'px')
     box.style.setProperty('--photo-viewport-bottom-loss',Math.max(0,innerHeight-visual.height-visual.offsetTop)+'px')
   }
   gestures.dock();gestures.apply()
   if(!popKey)return
   if(popKey!=='comment'&&popKey!=='size'){closePop();return}
   const r=pop.getBoundingClientRect(),room=box.getBoundingClientRect()
   placePop(r.left-room.left,r.top-room.top)
 }
 window.addEventListener('resize',viewport)
 visual?.addEventListener('resize',viewport)
 box.addEventListener('close',()=>{
   window.removeEventListener('resize',viewport)
   visual?.removeEventListener('resize',viewport)
 },{once:true})
 box.showModal()
 viewport()
 close.focus({preventScroll:true,focusVisible:false})
 choose(selected,true)
 return ()=>exit(true)
}
