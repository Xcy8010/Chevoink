// The Studio inspector can narrow to 260px. Keep at least 420px for chat.
export function rail(sheet,drawer,log,{read,store,open,place,reduced}){
 const handle=drawer.querySelector('[role=separator]'),thread=sheet.querySelector('.thread')
 const key='drawerWidth'
 const tools=thread.querySelector('.tools')
 let toolbar=null,preferred=read(key,0),moving=null,raf=0,scrollFrame=0,side=null,main=null
 const split=()=>sheet.classList.contains('wide')&&innerWidth>900
 const limits=()=>[260,Math.max(260,sheet.clientWidth-420)]
 const bound=w=>Math.round(Math.min(limits()[1],Math.max(limits()[0],w)))
 const distance=()=>Math.max(0,log.scrollHeight-log.clientHeight-log.scrollTop)
 function anchor(d){log.scrollTop=log.scrollHeight-log.clientHeight-d}
 function layout(){
   const v=bound(preferred||Math.min(sheet.clientWidth*.41,560))
   const [a,b]=limits()
   handle.setAttribute('aria-valuemin',a)
   handle.setAttribute('aria-valuemax',b)
   handle.setAttribute('aria-valuenow',v)
   handle.setAttribute('aria-valuetext',v+' 像素')
   sheet.style.setProperty('--rail',v+'px')
 }
 function resize(v){
   const gap=moving?.gap??distance()
   preferred=v?bound(v):0
   layout();place();anchor(gap)
 }
 function commit(){
   if(!moving)return
   if(raf){cancelAnimationFrame(raf);raf=0;resize(moving.width)}
   store(key,preferred)
   moving=null;sheet.classList.remove('sizing')
 }
 function cancel(){
   commit();side?.cancel();main?.cancel();toolbar?.cancel();cancelAnimationFrame(scrollFrame)
   side=main=toolbar=null
   drawer.inert=false;drawer.hidden=!open()
 }
 handle.onpointerdown=e=>{
   if(!split()||e.button||!e.isPrimary||!open())return
   e.preventDefault()
   cancel()
   moving={id:e.pointerId,gap:distance(),x:e.clientX,base:drawer.offsetWidth,width:drawer.offsetWidth}
   sheet.classList.add('sizing')
   handle.setPointerCapture(e.pointerId)
 }
 handle.onpointermove=e=>{
   if(!moving||e.pointerId!==moving.id)return
   moving.width=moving.base+moving.x-e.clientX
   if(!raf)raf=requestAnimationFrame(()=>{raf=0;if(moving)resize(moving.width)})
 }
 handle.onlostpointercapture=handle.onpointerup=handle.onpointercancel=e=>{
   if(moving?.id===e.pointerId)commit()
 }
 handle.ondblclick=()=>{resize(0);store(key,0)}
 handle.onkeydown=e=>{
   if(!split()||!open())return
   const v=drawer.offsetWidth,step=e.shiftKey?48:12
   const sizes={ArrowLeft:v+step,ArrowRight:v-step,Home:limits()[0],End:limits()[1]}
   if(!Object.hasOwn(sizes,e.key))return
   e.preventDefault();resize(sizes[e.key]);store(key,preferred)
 }
 function animate(on,apply){
   const start=drawer.hidden?null:drawer.getBoundingClientRect().x
   const margin=getComputedStyle(thread).marginRight
   const toolsRight=tools&&getComputedStyle(tools).right
   const d=distance()
   cancel()
   apply()
   if(reduced())return
   drawer.hidden=false
   drawer.inert=!on
   const target=drawer.getBoundingClientRect(),end=target.width,under=split()
   const from=start===null?end:start-target.x
   const phone=sheet.hasAttribute('data-ink-phone')
   const duration=phone?(on?236:202):220,easing=phone?'cubic-bezier(.22,.75,.2,1)':'cubic-bezier(.22,.5,.48,1)'
   const settings={duration,easing,fill:'both'}
   side=drawer.animate([{transform:'translateX('+from+'px)',opacity:phone&&on&&start===null?.6:1},{transform:'translateX('+(on?0:end)+'px)',opacity:on||!phone?1:.68}],settings)
   if(under){
     main=thread.animate([{marginRight:margin},{marginRight:getComputedStyle(thread).marginRight}],settings)
     if(tools)toolbar=tools.animate([{right:toolsRight},{right:getComputedStyle(tools).right}],settings)
   }
   const transition=side
   function stick(){if(transition===side){anchor(d);scrollFrame=requestAnimationFrame(stick)}}
   if(under)stick()
   transition.onfinish=()=>{
     if(side!==transition)return
     cancel()
     drawer.hidden=!on
     anchor(d)
   }
 }
 return {layout,cancel,animate}
}
