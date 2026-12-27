// Coordinates are CSS pixels relative to the initial press. Before the hold,
// follow the finger's settling point. After it, measure horizontal strokes
// from there, independently of the radius which initiates a direct drag.
export class HeadGesture {
  constructor(width,touch=false){
    this.drag=touch?12:9
    this.rub=touch?6:4
    this.ready=150
    this.reach=width*.46
    this.x=this.y=this.low=this.high=0
    this.mode='tap'
  }
  move(dx,dy,elapsed){
    if(this.mode!=='tap')return this.mode
    const distance=Math.hypot(dx,dy)
    if(elapsed<this.ready){
       if(distance>=this.drag)return this.mode='drag'
       // A pull already under way needs a short pause before it can become
       // a rub. A slight adjustment never rules out a later intentional rub.
       if(distance>=this.rub&&(dx!==this.x||dy!==this.y))
         this.ready=Math.max(this.ready,elapsed+70)
       this.low=this.high=this.x=dx
       this.y=dy
       return 'tap'
    }
    const x=Math.abs(dx-this.x),y=Math.abs(dy-this.y)
    this.low=Math.min(this.low,dx)
    this.high=Math.max(this.high,dx)
    const sweep=this.high-this.low
    if(x>this.reach||y>=this.drag&&y>x)return this.mode='drag'
    if((x>=this.rub&&x>=y)||(sweep>=this.rub+2&&sweep>=y))return this.mode='pat'
    if(Math.hypot(x,y)>=this.drag)return this.mode='drag'
    return 'tap'
  }
}

// Keep the down rectangle and head boundary fixed during the whole gesture.
// Looking at the pointer or switching clips must not move the target mid-press.
export function touchPet(el,art,options){
 let grab=null
 const arm=g=>{
    if(grab!==g||g.mode!=='tap')return
    const remaining=g.pressed+g.head.ready-performance.now()
    if(remaining>0){g.arm=setTimeout(()=>arm(g),Math.ceil(remaining));return}
    el.dataset.contact='armed'
 }
 const finish=(e,cancel=false)=>{
    if(!grab||(e&&grab.id!==e.pointerId))return
    const g=grab
    clearTimeout(g.arm)
    grab=null
    delete el.dataset.contact
    options.busy?.(null)
    if(g.mode==='pat')art.endStroke()
    else if(g.mode==='drag')options.finish?.(g)
    else if(!cancel&&g.mode==='tap'&&Math.hypot(e.clientX-g.x,e.clientY-g.y)<g.slop)options.chat?.()
 }
 el.onpointerdown=e=>{
    if(e.button!==0||!e.isPrimary||grab)return
    const r=el.getBoundingClientRect(),touch=e.pointerType==='touch'
    const head=(e.clientY-r.y)/r.height<art.head?new HeadGesture(r.width,touch):null
    const slop=head?head.drag:(touch?10:6)
    const g=grab={id:e.pointerId,x:e.clientX,y:e.clientY,rect:r,head,slop,mode:'tap',down:e.timeStamp,pressed:performance.now()}
    el.setPointerCapture(e.pointerId)
    options.busy?.(g)
    if(head){
       g.arm=setTimeout(()=>arm(g),head.ready)
       art.primeStroke()
    }
 }
 el.onpointermove=e=>{
   if(!grab||grab.id!==e.pointerId)return
   if(!(e.buttons&1)){finish(e,true);return}
   const g=grab,dx=e.clientX-g.x,dy=e.clientY-g.y,r=g.rect
   if(g.mode==='tap'){
     // Inspect coalesced events too. A fast display and a busy UI should
     // give the same result for the same press and motion.
     if(g.head){
       for(const p of e.getCoalescedEvents?.()||[]){
          if(g.head.move(p.clientX-g.x,p.clientY-g.y,p.timeStamp-g.down)!=='tap')break
       }
       g.mode=g.head.move(dx,dy,e.timeStamp-g.down)
     }else if(Math.hypot(dx,dy)>=g.slop)g.mode='drag'
     if(g.mode==='tap')return
     clearTimeout(g.arm)
     if(g.mode==='drag'&&!options.move){g.mode='cancel';delete el.dataset.contact;return}
     el.dataset.contact=g.mode
     options.start?.(g)
   }
   if(g.mode==='pat')art.stroke((e.clientX-r.left)/r.width)
   if(g.mode==='drag')options.move(g,dx,dy)
 }
 el.onpointerup=e=>finish(e)
 el.onpointercancel=el.onlostpointercapture=e=>finish(e,true)
 // Buttons also emit a click without a pointer sequence for keyboard or AT.
 el.onclick=e=>{if(!grab&&e.detail===0&&!e.pointerType)options.chat?.()}
 // The tap was already handled on pointerup. Do not let the synthesized
 // touch click land on the newly opened header, its close button or the page.
 const consumeTap=e=>{if(e.cancelable)e.preventDefault()}
 el.addEventListener('touchend',consumeTap,{passive:false})
 const abort=()=>finish(null,true)
 const visibility=()=>{if(document.hidden)abort()}
 document.addEventListener('visibilitychange',visibility)
 window.addEventListener('blur',abort)
 return ()=>{
   abort();window.removeEventListener('blur',abort)
   document.removeEventListener('visibilitychange',visibility)
   el.removeEventListener('touchend',consumeTap)
   el.onpointerdown=el.onpointermove=el.onpointerup=el.onpointercancel=el.onlostpointercapture=el.onclick=null
 }
}

// The heart is from the painted prop atlas used by the animation rig.
export function headResponse(host){
 let state,raf=0,timer=0,layer
 const reduce=()=>matchMedia('(prefers-reduced-motion: reduce)').matches
 function stop(){
   clearTimeout(timer);timer=0;cancelAnimationFrame(raf)
   layer?.remove();layer=null;state=null
   delete host.dataset.gesture
 }
 function heart(){
   if(!layer||reduce())return
   const node=document.createElement('i')
   const phase=state.count++
   const sign=phase%3===1?1:-1
   node.style.cssText='left:'+(sign<0?13:75)+'%;top:'+(phase%2?32:41)+'%;width:'+(phase%3===0?13:10)+'%;background-image:url("'+new URL('./assets/props.png',import.meta.url).href+'")'
   layer.append(node)
   const anim=node.animate([
     {opacity:0,transform:'translateY(0) scale(.4) rotate(-12deg)'},
     {opacity:1,transform:'translate('+sign*32+'%,-70%) scale(1.04) rotate(8deg)',offset:.32},
     {opacity:.91,transform:'translate('+sign*18+'%,-170%) scale(.98) rotate(-5deg)',offset:.72},
     {opacity:0,transform:'translate('+sign*52+'%,-236%) scale(.67) rotate(14deg)'}
   ],{duration:1120,easing:'ease-out'})
   anim.onfinish=()=>node.remove()
 }
 function start(profile,v){
    const start=performance.now()
    const s=state={start,t:0,release:0,x:0,intensity:0,count:0}
    host.dataset.gesture='pat'
    layer=document.createElement('span')
    layer.className='ink-hearts'
    host.append(layer)
    function frame(now){
      if(state!==s)return
      const t=(now-start)/1000
      const gain=Math.min(1,t/.37)
      const release=s.release?Math.max(0,(now-s.release)/1000):0
      s.t=t;s.intensity=Math.sin(gain*Math.PI*.5)*Math.max(0,1-release/.86)**1.4
      if(!s.release&&t>.18+s.count*.49)heart()
      if(v===host.querySelector('video.front')&&!s.release&&v.currentTime>=profile.hug.hold&&!v.paused)v.pause()
      if(release>.89){stop();return}
      raf=requestAnimationFrame(frame)
    }
    raf=requestAnimationFrame(frame)
 }
 return {
   get live(){return state},stop,start,
   release(profile,v){
     const s=state
     if(!s||s.release||timer)return
     timer=setTimeout(()=>{
       timer=0
       if(state!==s)return
       s.release=performance.now()
       host.dataset.gesture='release'
       v.currentTime=profile.hug.exit
       v.playbackRate=profile.hug.speed
       v.play().catch(()=>{})
     },Math.max(0,460-(performance.now()-s.start)))
   },
   rub(x){
     if(!state)return
     // A second short stroke can land during the minimum first reaction.
     // Its eventual release now owns the timer.
     if(timer){clearTimeout(timer);timer=0}
     state.x=Math.min(1,Math.max(-1,(x-.5)*3.8))
   }
 }
}
