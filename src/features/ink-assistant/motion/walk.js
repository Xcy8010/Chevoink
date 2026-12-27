// Use the clip's clock for both the body and the trip. In particular a slow
// decoder, a suspended tab or a captured drag cannot outrun the character.
const ease=x=>x<=0?0:x>=1?1:(1-Math.cos(Math.PI*x))/2
let pivot
export function preloadTurn(){
 if(pivot)return
 pivot=new Image()
 pivot.src=new URL('./assets/fish-pivot.webp',import.meta.url).href
 pivot.decode().catch(()=>{pivot=null})
}
export function route(t){
 const n=t*24
 // Walk into a planted turn, face front, then leave on the opposite foot.
 // The last 1.7 s in this clip are already facing the viewer with feet still.
 return {progress:ease((n-12)/72)-ease((n-116)/85),back:n>=100&&n<203,
   pivot:n>=80&&n<120?Math.min(27,Math.floor((20-Math.abs(n-100))*1.4)):-1}
}
export function walkLayer(host,travel){
 let bridge,showing=null,last=-1,view
 function hide(){
   if(!bridge)return
   bridge.remove()
   if(view)view.style.visibility=''
   bridge=null;last=-1;view=null
 }
 function reset(){
   hide()
   if(showing)showing.style.removeProperty('transform')
   showing=null
   travel(0)
 }
 function render(v,skin,profile){
   if(skin!==3){
     const lap=v.currentTime*2/(v.duration||6)
     travel(ease(lap)-ease(lap-1),lap>1)
     return
   }
   const {progress,back,pivot:n}=route(v.currentTime)
   showing=v
   travel(progress,back)
   const transform=back?'scaleX(-1)':''
   if(v.style.transform!==transform)v.style.transform=transform
   if(n<0||!pivot?.naturalWidth){hide();return}
   if(!bridge){
     bridge=document.createElement('canvas')
     bridge.width=bridge.height=344
     bridge.className='ink-step'
     bridge.addEventListener('contextlost',e=>{if(e.target===bridge)hide()},{once:true})
     bridge.setAttribute('aria-hidden','true')
     view=v
     host.append(bridge)
     v.style.visibility='hidden'
   }
   const cell=back?28+n:n
   if(cell===last)return
   last=cell
   const ctx=bridge.getContext('2d')
   if(!ctx||ctx.isContextLost?.()){hide();return}
   const unit=344*profile.scale/640,side=unit*344
   ctx.setTransform(1,0,0,1,0,0)
   ctx.clearRect(0,0,344,344)
   ctx.translate(172,344*(.5+profile.lift))
   ctx.scale(back?-1:1,1)
   // Retain the natural drift of the original feet, with a small alignment
   // correction at the join. Each paint uses one complete unwarped pose.
   const offset=(back?8:13)*(1-ease(n/12))-2*ease((n-18)/9)
   ctx.drawImage(pivot,n%7*344,Math.floor(n/7)*344,344,344,-side*.5+offset*unit,-side*.5,side,side)
 }
 return {render,reset}
}
