// One cursor sensor per surface, no storage of pointer positions. The currently
// visible player moves intact between the desktop, title and details pane.
const observers=new Set()
const renderers=new Map()
let installed=false,point=null,raf=0,last=0,active=null,vector,reduce
const zero=()=>({session:++session,eyeX:0,eyeY:0,headX:0,headY:0,attention:0})
const mix=(a,b,k)=>a+(b-a)*k
const smooth=t=>t<=0?0:t>=1?1:t*t*(3-2*t)
const animated={idle:1}
let enabled=true,session=0,pressed=false,quietUntil=0,delay=0
function request(){if(!raf&&observers.size)raf=requestAnimationFrame(draw)}
function pointer(x,y){
 point=Number.isFinite(x)&&Number.isFinite(y)?{x,y}:null
 request()
}
function stop(){
 const e=active
 if(e){
   e.surface?.remove()
   delete e.host.dataset.tracking;delete e.host.dataset.motion
   e.surface=null
 }
 vector=zero();active=null;last=0
}
function install(){
 if(installed)return
 installed=true
 reduce=matchMedia('(prefers-reduced-motion: reduce)')
 const track=e=>{
   if(e.pointerType==='touch')return
   pointer(e.clientX,e.clientY)
 }
 const clear=()=>{pressed=false;pointer()}
 const release=()=>{pressed=false;quietUntil=performance.now()+110;setTimeout(request,140)}
 window.addEventListener('pointerdown',()=>{pressed=true;request()},{passive:true,capture:true})
 window.addEventListener('pointerup',release,{passive:true,capture:true})
 window.addEventListener('pointercancel',release,{passive:true,capture:true})
 window.addEventListener('pointermove',track,{passive:true,capture:true})
 window.addEventListener('pointerover',track,{passive:true,capture:true})
 document.documentElement.addEventListener('pointerleave',clear,{passive:true})
 window.addEventListener('blur',clear)
 window.addEventListener('resize',request,{passive:true})
 window.addEventListener('scroll',request,{passive:true,capture:true})
 document.addEventListener('visibilitychange',()=>{if(document.hidden){clear();stop()}})
 reduce.addEventListener('change',request)
 // The transparent WebView2 host is not itself a hit target.
 if(window.chrome?.webview)window.inkCursor=pointer
}
function loadRenderer(profile,video){
 const key=profile.driver
 let item=renderers.get(key)
 if(item)return item
 const canvas=document.createElement('canvas')
 canvas.className='ink-gaze';canvas.setAttribute('aria-hidden','true')
 item={canvas,rig:null,error:null}
 renderers.set(key,item)
 const start=key==='fish'?import('./fish-rig.js').then(m=>m.fishRig(canvas,345,profile)):
   key==='ink'?import('./rig.js').then(m=>m.rig(canvas,408)):
   import('./companion-rig.js').then(m=>m.companionRig(canvas,key,video?.videoWidth))
 start.then(r=>{item.rig=r;request()}).catch(e=>{item.error=e;console.warn('Gaze renderer unavailable',e.message)})
 // If a graphics context is evicted, reveal the same running video now.
 // A rebuilt canvas takes over only once it has a real frame to show.
 const lost=()=>{
   if(renderers.get(key)!==item)return
   if(active?.surface===canvas)stop()
   renderers.delete(key)
   setTimeout(request,220)
 }
 canvas.addEventListener('webglcontextlost',lost,{once:true})
 canvas.addEventListener('contextlost',lost,{once:true})
 return item
}
function nearby(){
 if(reduce.matches||document.hidden)return
 for(const o of observers){
    const care=o.gesture()
    if(care&&o.host.dataset.clip==='pat'&&o.allowed()&&o.host.isConnected)return {o,care,x:care.x,y:0,gain:0}
 }
 if(!enabled||!point||pressed||performance.now()<quietUntil)return
 let target,dist=Infinity
 for(const o of observers){
    const {host}=o
    const modal=document.getElementById('ink-character-editor')
    if(modal&&host.getRootNode().host!==modal)continue
    if(!host.isConnected||!o.allowed()||!o.video()||!animated[host.dataset.clip])continue
    const container=host.parentElement
    if(container?.classList.contains('carrier')&&container.getAnimations().some(a=>a.playState==='running')){
      if(!delay)delay=setTimeout(()=>{delay=0;request()},150)
      continue
    }
    if(host.closest('[data-contact]'))continue
    const r=host.getBoundingClientRect()
    if(r.width<8||r.height<8||r.bottom<0||r.top>innerHeight)continue
    const data=o.profile()
    const dx=point.x-r.left-r.width*data.focus[0],dy=point.y-r.top-r.height*data.focus[1]
    const radius=Math.min(365,Math.max(125,r.width*1.72))
    const d=Math.hypot(dx,dy)
    if(d>=radius||d>=dist)continue
    const gain=1-smooth((d/radius-.66)/.34)
    const near=Math.max(19,r.width*.31)
    const magnitude=Math.sqrt(d*d+near*near)
    target={o,data,x:(host.style.transform.includes('scaleX(-1)')?-dx:dx)/magnitude,y:dy/magnitude,gain}
    dist=d
 }
 return target
}
function draw(now){
 raf=0
 const aim=nearby()
 if(aim&&active!==aim.o){stop();active=aim.o}
 if(!active)return
 const {host}=active,v=active.video(),type=host.dataset.clip
 const profile=active.profile()
 if((!enabled&&!aim?.care)||reduce.matches||!v||!host.isConnected||(!animated[type]&&!aim?.care)||!active.allowed()||document.hidden){stop();return}
 const item=loadRenderer(profile,v)
 const paintedTurn=profile.driver==='fish'&&type==='idle'
 // A loop briefly drops the video's readyState. An existing atlas can
 // keep tracking through that seek. Entry, handoff and pats need video.
 const atlasOnly=type==='idle'&&profile.driver!=='ink'&&active.surface&&aim?.gain
 if(!item.rig||item.error||(v.readyState<2&&!atlasOnly)){
    if(item.error)stop()
    else if(item.rig)request()
    return
 }
 if(active.surface&&active.surface!==item.canvas){stop();request();return}
 if(!active.surface&&!aim){stop();return}
 const dt=last?Math.min(.05,Math.max(0,(now-last)/1000)):.012
 last=now
 const g=vector,x=aim?.x||0,y=aim?.y||0
 g.care=aim?.care||null
 const gain=(aim?.gain||0)*(animated[type]||0)
 if(paintedTurn){
   // The painted poses already contain the eyes and neck. Give the turn
   // controller this frame's target, without smoothing it two more times.
   g.headX=x*gain;g.headY=y*gain;g.attention=gain
 }else{
   const eye=1-Math.exp(-dt/(aim ? .105 : .148)),head=1-Math.exp(-dt/(aim ? .154 : .189))
   g.eyeX=mix(g.eyeX,x*gain,eye);g.eyeY=mix(g.eyeY,y*gain,eye)
   const slew=(a,b)=>a+Math.min(dt*3.6,Math.max(-dt*3.6,(b-a)*head))
   g.headX=slew(g.headX,g.eyeX);g.headY=slew(g.headY,g.eyeY)
   g.attention=mix(g.attention,gain,head)
   g.rub=mix(g.rub||0,g.care?g.care.x:0,1-Math.exp(-dt/.107))
   if(!aim&&Math.max(g.attention,Math.abs(g.headX),Math.abs(g.headY))<.009){stop();return}
 }
 try{
   if(item.rig.render(type,v.currentTime,g,v,dt)===false){stop();return}
   if(active.surface!==item.canvas){
     active.surface=item.canvas
     host.append(item.canvas)
     host.dataset.tracking=profile.driver
   }
   const motion=g.care?'stroke':'look'
   if(host.dataset.motion!==motion)host.dataset.motion=motion
 }catch(e){item.error=e;stop();console.warn('Gaze stopped',e.message);return}
 request()
}
export function allowGaze(value){enabled=!!value;if(!enabled)stop();request()}
export function observeGaze(host,profile,video,allowed,gesture){
 install()
 const watcher={host,profile,video,allowed,gesture}
 let driver=profile().driver
 function releaseSheet(){
   if(driver!=='ink'&&driver!=='fish'&&![...observers].some(o=>o.profile().driver===driver))renderers.delete(driver)
 }
 const warm=()=>{if(!reduce.matches&&profile().driver==='fish')loadRenderer(profile())}
 return {
   enable(on){
     if(on){observers.add(watcher);warm();request()}
     else {
       observers.delete(watcher)
       if(active===watcher)stop()
       // Do not retain a decoded sheet for every appearance tried in settings.
       releaseSheet()
     }
   },
   refresh(){
     if(active===watcher)stop()
     if(driver!==profile().driver){releaseSheet();driver=profile().driver}
     if(observers.has(watcher))warm()
     request()
   }
 }
}
