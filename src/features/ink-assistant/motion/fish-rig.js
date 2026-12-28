// A single stamp per paint keeps the face, fringe and eyes together.
const clamp=(v,lo,hi)=>Math.max(lo,Math.min(hi,v))
const mix=(a,b,k)=>a+(b-a)*k
const advance=(value,target,step)=>value+clamp(target-value,-step,step)

// The 40 cells aren't 40 equal angles. Some are duplicates, others contain
// much larger changes around the front. Space the distinct poses by measured
// image change. The native idle crosses these same poses at 4.25–5.875 s.
const turns=[[-26,0],[-23,5],[-20,8],[-18,9],[-16,11],[-12,12],[-8,14],[-6,15],
 [0,17],[2,18],[9,20],[11,21],[16,23],[21,24],[26,26],[28,27],[34,29],
 [36,30],[41,32],[43,33],[46,35],[50,36],[52,38],[54,39]]
const course=[[0,0],[2.95,0],[3.25,-6],[3.5,-16],[3.8,-26],[4.25,-26],
 [4.75,-12],[5,2],[5.25,21],[5.5,36],[5.875,54],[7.35,54],[7.75,41],
 [8,36],[8.5,21],[9,12],[9.5,2],[10,0]]
function natural(t){
 for(let i=1;i<course.length;i++){
   const [a,from]=course[i-1],[b,to]=course[i]
   if(t<=b)return mix(from,to,clamp((t-a)/(b-a),0,1))
 }
 return 0
}
// The pitch take includes two full blinks and a cut. Never scrub those
// frames backwards on a direction change. Enter via the open front poses.
const up=[0,1,2,11,12,14,15],down=[16,17,18,19,21,23]
function follow(t){
 let yaw=natural(t),index=8,lean=0,lift=0,pitch=0,hold=0,elapsed=0
 const opening=t>1.46&&t<2.42
 return (time,g,dt)=>{
   elapsed+=dt
   const x=g.headX,y=g.headY,ax=Math.abs(x),ay=Math.abs(y)
   const k=1-Math.exp(-dt/.062)
   lean=advance(lean,mix(lean,x,k),dt*10)
   lift=advance(lift,mix(lift,y,k),dt*9)
   const waking=opening&&elapsed<.09
   // A circle keeps both axes live. Only a deliberate vertical look needs
   // the separate nod take, which has no horizontal poses.
   const vertical=ax<(pitch ? .38 : .25)&&ay>(pitch ? .39 : .51)
   hold=vertical&&hold*y>=0?hold+Math.sign(y)*dt:0
   const nod=Math.abs(hold)>.13&&!waking
   const original=natural(time)
   const goal=nod||pitch||waking?0:x*(x<0?26:54)+original*(1-g.attention)
   yaw=advance(yaw,g.attention?mix(yaw,goal,k):goal,dt*240)
   while(index<turns.length-1&&yaw>(turns[index][0]+turns[index+1][0])*.5+.45)index++
   while(index>0&&yaw<(turns[index][0]+turns[index-1][0])*.5-.45)index--
   const bank=y<0?up:down
   const target=nod&&Math.abs(yaw)<1?Math.sign(y)*(2+bank.length*clamp((ay-.4)/.49,0,1)):0
   pitch=advance(pitch,target,dt*60)
   if(!g.attention&&!pitch&&Math.abs(yaw-original)<1&&Math.abs(lean)+Math.abs(lift)<.035)return
   const angle=lean*(.033-.018*lift)
   const rise=.022*lift+.0019*Math.max(0,pitch)+.0032*Math.sin(elapsed*3.58)*g.attention
   const degree=Math.round(Math.abs(pitch))
   if(degree>2)return {angle,rise,source:'pitch',frame:(pitch<0?up:down)[degree-3]}
   if(degree)return {angle,rise,source:'blink',frame:degree===1?2:0}
   if(waking)return {angle,rise,source:'blink',frame:Math.round(6-65*elapsed)}
   return {angle,rise,source:'turns',frame:turns[index][1]}
 }
}

async function sheet(name){
 const img=new Image()
 img.src=new URL(`./assets/fish-${name}.webp`,import.meta.url).href
 await img.decode()
 return img
}
export async function fishRig(canvas,pixels,profile){
 const [turns,blink,pitch]=await Promise.all([sheet('turns'),sheet('blink'),sheet('pitch')])
 const images={turns,blink,pitch}
 canvas.width=canvas.height=pixels
 const ctx=canvas.getContext('2d',{alpha:true})
 if(!ctx)throw Error('Canvas unavailable')
 ctx.imageSmoothingEnabled=true;ctx.imageSmoothingQuality='high'
 let current=null,session=-1,look
 const unit=pixels*profile.scale/640,diameter=344*unit
 return {
   render(type,t,g,v,dt){
      if(v!==current||session!==g.session){
        current=v;session=g.session;look=follow(t)
      }
      const pose=type==='idle'?look(t,g,dt):null
      // Give back the still-running movie once, after matching its live turn.
      if(type==='idle'&&!pose)return false
      ctx.clearRect(0,0,pixels,pixels)
      ctx.save()
      ctx.translate(pixels*.5,pixels*(.5+profile.lift))
      try{
        if(pose){
          const {angle,rise,source,frame}=pose,cols=source==='blink'?6:8
          ctx.translate(0,pixels*(.43+rise))
          ctx.rotate(angle)
          ctx.translate(0,-pixels*.43)
          ctx.drawImage(images[source],frame%cols*344,Math.floor(frame/cols)*344,344,344,
            -diameter*.5,-diameter*.5,diameter,diameter)
          return
        }
        if(g.care&&type==='pat'){
          const {intensity:k,t:clock}=g.care
          ctx.translate(pixels*.019*g.rub*k,pixels*(.385-.008*k*Math.sin(6.6*clock)))
          ctx.rotate((.047*g.rub+.028*Math.sin(5.8*clock))*k)
          ctx.translate(0,-pixels*.385)
        }
        ctx.drawImage(v,-320*unit,-180*unit,640*unit,360*unit)
      }finally{ctx.restore()}
   },
   dispose(){current=null}
 }
}
