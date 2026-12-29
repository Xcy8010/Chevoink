const clamp=(n,lo,hi)=>Math.max(lo,Math.min(n,hi))
const reduced=()=>matchMedia('(prefers-reduced-motion: reduce)').matches
export function photoGestures({stage,board,grip,toolbar,editor,tool,onNote,changed,display,exit,closePop}){
 let position={x:0,y:0},factor=0,scale=1,pan=null,pinch=null,stroke=null,blank=false,drag=null,flight
 const points=new Map()
 const size=()=>editor()?.size()||{w:1,h:1}
 const fit=()=>Math.min(stage.clientWidth/size().w,stage.clientHeight/size().h)
 const local=(x,y)=>{
   const rect=stage.getBoundingClientRect()
   return {x:x-rect.left-rect.width/2,y:y-rect.top-rect.height/2}
 }
 const unit=e=>{
   const p=local(e.clientX,e.clientY)
   return {x:clamp((p.x-position.x)/size().w/scale+.5,0,1),y:clamp((p.y-position.y)/size().h/scale+.5,0,1)}
 }
 function apply(animate=false){
   if(!editor()||!stage.clientWidth||!stage.clientHeight)return
   const before=animate&&!reduced()&&board.getBoundingClientRect()
   scale=factor||fit()
   const w=size().w*scale,h=size().h*scale
   const boundX=Math.max(0,(w-stage.clientWidth)/2),boundY=Math.max(0,(h-stage.clientHeight)/2)
   position.x=clamp(position.x,-boundX,boundX);position.y=clamp(position.y,-boundY,boundY)
   board.style.width=w+'px';board.style.height=h+'px'
   board.style.transform='translate3d('+position.x+'px,'+position.y+'px,0)'
   stage.classList.toggle('can-pan',!!(boundX||boundY))
   display(factor)
   flight?.cancel()
   if(before?.width&&w&&h){
     const after=board.getBoundingClientRect()
     const dx=before.x-after.x+(before.width-after.width)/2,dy=before.y-after.y+(before.height-after.height)/2
     flight=board.animate([{translate:dx+'px '+dy+'px',scale:String(before.width/w)},{translate:'0 0',scale:'1'}],
       {duration:195,easing:'cubic-bezier(.2,.7,.2,1)'})
   }
 }
 function zoom(next,anchor={x:0,y:0},animate=true){
   if(!editor())return
   factor=next?clamp(next,Math.min(.1,fit()),Math.max(fit(),8)):0
   const ratio=(factor||fit())/scale
   position.x=anchor.x-(anchor.x-position.x)*ratio
   position.y=anchor.y-(anchor.y-position.y)*ratio
   apply(animate)
 }
 const step=by=>zoom(scale*by)
 stage.addEventListener('wheel',e=>{
   e.preventDefault()
   if(!e.deltaY||stroke)return
   zoom(scale*Math.exp(-clamp(e.deltaY*(e.deltaMode?12:1),-160,160)*.00245),local(e.clientX,e.clientY),false)
 },{passive:false})
 stage.addEventListener('dblclick',e=>{
   if(tool()||!editor()||e.target.closest('button,input,textarea,.photo-note'))return
   // Pointer capture routes the double click to the stage even over the image.
   const rect=board.getBoundingClientRect()
   if(e.clientX<rect.left||e.clientX>rect.right||e.clientY<rect.top||e.clientY>rect.bottom)return
   zoom(factor?0:fit()<.96?1:fit()*2,local(e.clientX,e.clientY))
 })
 const pair=()=>{
   const [a,b]=points.values()
   return {dist:Math.max(1,Math.hypot(a.x-b.x,a.y-b.y)),x:(a.x+b.x)/2,y:(a.y+b.y)/2}
 }
 function stopStroke(){
   if(stroke){stroke=null;editor()?.redraw()}
 }
 stage.addEventListener('pointerdown',e=>{
   if(e.button!==0||!editor()||e.target.closest('button,input,textarea,.photo-note'))return
   if(closePop())return
   e.preventDefault()
   points.set(e.pointerId,local(e.clientX,e.clientY))
   stage.setPointerCapture(e.pointerId)
   if(points.size>1){
     stopStroke();blank=false;pan=null
     pinch={...pair(),scale,origin:{...position}}
     return
   }
   blank=!e.target.closest('.photo-board')
   if(!blank&&['draw','erase'].includes(tool())){
     stroke={points:[unit(e)],type:tool(),colour:'#5487d5',width:(tool()==='erase'?26:3.3)/size().w/scale}
     editor().line(stroke,0)
     return
   }
   pan={x:e.clientX,y:e.clientY,origin:{...position},moved:false}
 })
 stage.addEventListener('pointermove',e=>{
   if(!points.has(e.pointerId))return
   points.set(e.pointerId,local(e.clientX,e.clientY))
   if(points.size>1&&pinch){
     const now=pair()
     factor=clamp(pinch.scale*now.dist/pinch.dist,Math.min(.1,fit()),Math.max(8,fit()))
     position.x=now.x-(pinch.x-pinch.origin.x)*factor/pinch.scale
     position.y=now.y-(pinch.y-pinch.origin.y)*factor/pinch.scale
     apply()
   }else if(stroke){
     const prev=stroke.points.length-1
     const batch=e.getCoalescedEvents?.()||[]
     for(const event of batch.length?batch:[e])stroke.points.push(unit(event))
     editor().line(stroke,prev)
   }else if(pan){
     const dx=e.clientX-pan.x,dy=e.clientY-pan.y
     if(!pan.moved&&Math.hypot(dx,dy)<4)return
     pan.moved=true
     stage.classList.add('is-panning')
     position.x=pan.origin.x+dx;position.y=pan.origin.y+dy
     apply()
   }
 })
 function release(e){
   if(!points.delete(e.pointerId))return
   const cancelled=e.type!=='pointerup'
   if(!cancelled&&stroke){
     const prev=stroke.points.length-1
     stroke.points.push(unit(e));editor().line(stroke,prev)
     editor().save(stroke,false);stroke=null;changed()
   }else if(stroke)stopStroke()
   else if(!cancelled&&pan&&!pan.moved&&!pinch){
     if(blank&&!tool())exit()
     else if(!blank&&tool()==='comment')onNote(unit(e))
   }
   if(points.size<2)pinch=null
   pan=null;blank=false;stage.classList.remove('is-panning')
 }
 for(const e of ['pointerup','pointercancel','lostpointercapture'])stage.addEventListener(e,release)
 function dock(){
   toolbar.style.translate='';drag=null
 }
 grip.ondblclick=dock
 if(grip.hasAttribute('data-tap-to-reset')){
   grip.onpointerup=e=>{if(drag?.tap&&grip.hasPointerCapture(e.pointerId))dock()}
   grip.onclick=e=>{if(e.detail===0&&!e.pointerType)dock()}
 }
 grip.onpointerdown=e=>{
   if(!e.isPrimary||e.button!==0)return
   grip.setPointerCapture(e.pointerId)
   const rect=toolbar.getBoundingClientRect()
   const offset=toolbar.style.translate.split(' ').map(parseFloat)
   drag={tap:grip.hasAttribute('data-tap-to-reset'),startX:e.clientX,startY:e.clientY,x:e.clientX-(offset[0]||0),y:e.clientY-(offset[1]||0),rect}
   toolbar.style.translate=''
   drag.rect=toolbar.getBoundingClientRect()
   toolbar.style.translate=(offset[0]||0)+'px '+(offset[1]||0)+'px'
 }
 grip.onpointermove=e=>{
   if(!drag||!grip.hasPointerCapture(e.pointerId))return
   if(drag.tap&&Math.hypot(e.clientX-drag.startX,e.clientY-drag.startY)<7)return
   drag.tap=false
   const r=drag.rect
   const dx=clamp(e.clientX-drag.x,6-r.left,innerWidth-r.right-6)
   const dy=clamp(e.clientY-drag.y,56-r.top,innerHeight-r.bottom-6)
   toolbar.style.translate=dx+'px '+dy+'px'
 }
 grip.onlostpointercapture=()=>{drag=null}
 const ro=new ResizeObserver(()=>{apply();dock()})
 ro.observe(stage)
 return {apply,zoom,step,dock,reset(){stopStroke();points.clear();pan=pinch=null;blank=false;stage.classList.remove('is-panning');position={x:0,y:0};factor=0;apply()},
   dispose(){ro.disconnect();flight?.cancel();points.clear()}}
}
