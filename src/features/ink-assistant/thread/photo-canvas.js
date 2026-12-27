// Everything is a local, reversible edit until the author exports a copy.
// Store normalised geometry, never a history of full-resolution bitmaps.
const canvas=(w,h)=>{
 const el=document.createElement('canvas')
 el.width=w;el.height=h
 return el
}
function drawCover(ctx,w,h,title,credit){
 ctx.fillStyle='#152040'
 ctx.textAlign='center';ctx.textBaseline='middle'
 const run=(text,ratio,y,tracking)=>{
   const fontSize=w*ratio
   ctx.font='600 '+fontSize+'px Georgia,"Songti SC",SimSun,serif'
   ctx.letterSpacing=fontSize*tracking+'px'
   ctx.fillText(text,w*.5+fontSize*tracking/2,y,w*.92)
 }
 run(title,.12,w*.37,.28)
 run(credit,.047,h*.44,.25)
}
function paintImage(ctx,source,w,h){
 const {image,area,title,credit}=source
 const sw=image.naturalWidth,sh=image.naturalHeight
 // Choose the crop once. A later resize (including unlocked aspect ratios)
 // scales the same selection as the brush, eraser and comment positions.
 const ratio=Math.max(source.w/sw,source.h/sh)
 const width=sw*ratio*w/source.w,height=sh*ratio*h/source.h
 ctx.drawImage(image,(w-width)*(title ? .57 : .5),(h-height)/2,width,height)
 if(area==='cover')drawCover(ctx,w,h,title,credit)
}

// Border-connected colour selection for simple backgrounds. Never make a
// copy of a full-sized image for the flood fill, or erase an enclosed area.
function matte(source){
 const ratio=Math.min(1,900/Math.max(source.w,source.h))
 const w=Math.max(1,Math.round(source.w*ratio)),h=Math.max(1,Math.round(source.h*ratio))
 const out=canvas(w,h),ctx=out.getContext('2d',{willReadFrequently:true})
 paintImage(ctx,source,w,h)
 const pixels=ctx.getImageData(0,0,w,h),data=pixels.data
 const mask=new Uint8Array(w*h),queue=new Uint32Array(w*h)
 let removed=0
 for(const origin of [0,w-1,(h-1)*w,w*h-1]){
   if(mask[origin])continue
   const i=origin*4,r=data[i],g=data[i+1],b=data[i+2]
   let read=0,next=0
   function offer(id){
     if(mask[id])return
     const p=id*4
     const diff=(data[p]-r)**2+(data[p+1]-g)**2+(data[p+2]-b)**2
     if(diff>2180&&data[p+3]>15)return
     mask[id]=data[p+3]<16?255:Math.max(1,Math.min(255,Math.round((2200-diff)*.23)))
     queue[next++]=id
   }
   offer(origin)
   while(read<next){
     const id=queue[read++]
     if(data[id*4+3]>15)removed++
     if(id%w)offer(id-1)
     if(id%w<w-1)offer(id+1)
     if(id>=w)offer(id-w)
     if(id<w*(h-1))offer(id+w)
   }
 }
 if(removed<.008*w*h||removed>.988*w*h)return null
 for(let i=0;i<mask.length;i++)data[i*4+3]=mask[i]
 ctx.putImageData(pixels,0,0)
 return out
}

const aspects={wide:1.5,square:1,tall:2/3,jacket:3/4}
export function photoSource(image){
 const cover=image.closest('.story-cover')
 const original=image.naturalWidth/image.naturalHeight
 const aspect=cover?3/4:aspects[image.dataset.aspect]||original
 const h=Math.min(image.naturalHeight,image.naturalWidth/aspect)
 const k=Math.min(1,8192/(h*Math.max(1,aspect)),Math.sqrt(16000000/(h*h*aspect)))
 const w=Math.max(1,Math.round(h*aspect*k))
 return {image,area:cover?'cover':'photo',w,h:Math.max(1,Math.round(h*k)),
   title:cover?.querySelector('.story-book-title')?.textContent,credit:cover?.querySelector('.story-book-credit')?.textContent}
}
export function photoCanvas(element,source,history){
 const ctx=element.getContext('2d')
 let mask=null
 const size=()=>history.done.findLast(op=>op.type==='size')||source
 function line(stroke,from){
   const points=stroke.points,{width:w,height:h}=element
   ctx.save()
   ctx.strokeStyle=stroke.colour
   ctx.lineCap='round';ctx.lineJoin='round'
   ctx.lineWidth=Math.max(1,stroke.width*w)
   if(stroke.type==='erase')ctx.globalCompositeOperation='destination-out'
   const prev=points[from]
   ctx.beginPath()
   ctx.moveTo(prev.x*w,prev.y*h)
   if(points.length===1)ctx.lineTo(prev.x*w+.01,prev.y*h+.01)
   for(let i=from+1;i<points.length;i++)ctx.lineTo(points[i].x*w,points[i].y*h)
   ctx.stroke();ctx.restore()
 }
 function redraw(){
   const {w,h}=size()
   if(element.width!==w)element.width=w
   if(element.height!==h)element.height=h
   ctx.clearRect(0,0,w,h)
   ctx.imageSmoothingQuality='high'
   paintImage(ctx,source,w,h)
   for(const op of history.done){
     if(op.type==='cut'){
       mask??=matte(source)
       if(!mask)continue
       ctx.save();ctx.globalCompositeOperation='destination-out'
       ctx.drawImage(mask,0,0,w,h);ctx.restore()
     }else if(op.points)line(op,0)
   }
 }
 function save(op,paint=true){
   if(op.type==='cut'&&!(mask??=matte(source)))return false
   history.done.push(op);history.redo.length=0
   if(paint)redraw()
   return true
 }
 function travel(forward){
   const from=forward?history.redo:history.done
   if(!from.length)return
   ;(forward?history.done:history.redo).push(from.pop());redraw()
 }
 function notes(){
   const byId=new Map()
   for(const op of history.done)if(op.type==='comment'){
     if(op.text)byId.set(op.id,op)
     else byId.delete(op.id)
   }
   return [...byId.values()]
 }
 async function exportFile(name,annotated=true){
   const {w,h}=size()
   let target=element
   const pins=notes()
   if(pins.length&&annotated){
     target=canvas(w,h)
     const ink=target.getContext('2d')
     ink.drawImage(element,0,0)
     const px=Math.max(12,Math.min(w,h)*.026)
     ink.font='500 '+px+'px "Segoe UI","Microsoft YaHei UI",sans-serif'
     ink.textAlign='left';ink.textBaseline='middle'
     pins.forEach((pin,index)=>{
       const title=(index+1)+'  '+pin.text
       const bw=Math.min(w,ink.measureText(title).width+px*1.65)
       const left=Math.max(0,Math.min(w-bw,pin.x*w-px)),top=Math.max(0,Math.min(h-px*2,pin.y*h-px))
       ink.beginPath();ink.roundRect(left,top,bw,px*2,px*.78)
       ink.fillStyle='#222e';ink.fill();ink.fillStyle='#fff'
       ink.fillText(title,left+px*.75,top+px,bw-px*1.45)
     })
   }
   const blob=await new Promise(resolve=>target.toBlob(resolve,'image/png'))
   if(!blob)throw new Error('encode')
   return new File([blob],name.replace(/\.(?:png|webp|jpe?g)$/i,'')+'.png',{type:blob.type})
 }
 redraw()
 return {redraw,size,line,save,travel,notes,exportFile}
}
