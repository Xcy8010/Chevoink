// Render whole poses from the same local character. A turn selects one complete
// frame; the cursor never moves the eyes, fringe or cheeks independently.
const clamp=(v,lo,hi)=>Math.max(lo,Math.min(hi,v))
const mix=(a,b,k)=>a+(b-a)*k
const center=17
const course=[[0,17],[2.53,17],[3.0,13],[3.38,8],[3.8,1],[4.25,0],[5.875,39],[6.8,39],[7.15,36],[7.72,29],[8.02,23],[8.56,19],[9.4,17],[10.05,17]]
function natural(t){
 for(let i=1;i<course.length;i++){
   const [a,from]=course[i-1],[b,to]=course[i]
   if(t<=b)return mix(from,to,clamp((t-a)/(b-a),0,1))
 }
 return center
}
async function sheet(name){
 const img=new Image()
 img.src=new URL(`./assets/fish-${name}.webp`,import.meta.url).href
 await img.decode()
 return img
}
export async function fishRig(canvas,pixels,profile){
 const [poses,blink,pitches]=await Promise.all([sheet('turns'),sheet('blink'),sheet('pitch')])
 canvas.width=canvas.height=pixels
 const ctx=canvas.getContext('2d',{alpha:true})
 if(!ctx)throw Error('Canvas unavailable')
 ctx.imageSmoothingEnabled=true;ctx.imageSmoothingQuality='high'
 let current=null,session=-1,last=0,index=center,frame=center,heldSince=0,opening=false
 let pitch=0,pitching=false
 const unit=pixels*profile.scale/640,diameter=344*unit
 function stamp(source,cols,n){
   const left=(n%cols)*344,top=Math.floor(n/cols)*344
   ctx.drawImage(source,left,top,344,344,-diameter*.5,-diameter*.5,diameter,diameter)
 }
 const native=v=>ctx.drawImage(v,-320*unit,-180*unit,640*unit,360*unit)
 return {
   render(type,t,g,v){
      const now=performance.now(),dt=clamp((now-last)*.001,0,.05)
      last=now
      const original=natural(t)
      if(v!==current||session!==g.session){
        current=v;session=g.session;heldSince=now;index=original;frame=Math.round(index)
        pitch=0;pitching=false
        opening=t>1.46&&t<2.42
      }
      const elapsed=(now-heldSince)*.001
      ctx.clearRect(0,0,pixels,pixels)
      ctx.save()
      ctx.translate(pixels*.5,pixels*(.5+profile.lift))
      try{
        if(g.care&&type==='pat'){
          const {intensity:k,t:clock}=g.care
          ctx.translate(pixels*.019*g.rub*k,pixels*(.385-.008*k*Math.sin(6.6*clock)))
          ctx.rotate((.047*g.rub+.028*Math.sin(5.8*clock))*k)
          ctx.translate(0,-pixels*.385)
          native(v)
          return
        }
        if(type!=='idle'){native(v);return}
        const attention=clamp(g.attention,0,1)
        // Follow the live phase when disengaging, never seek or restart it.
        // A vertical turn travels via the front pose. Each bank contains the
        // actual head, fringe, eye and foot motion from a single continuous take.
        // Hysteresis prevents hunting when describing a diagonal with the mouse.
        const lead=clamp(g.headX,-1,1),vertical=clamp(g.headY,-1,1)
        const focusY=.32*vertical+.68*g.eyeY
        const ax=Math.abs(.38*lead+.62*g.eyeX),ay=Math.abs(focusY)
        if(!pitching&&ay>.235&&ay>ax*1.38)pitching=true
        else if(pitching&&(ay<.135||ay<ax*1.09))pitching=false
        const lifting=opening&&elapsed<.15
        const wantsLift=pitching&&!lifting
        const target=wantsLift||Math.abs(pitch)>.2||lifting?center:
          clamp(center+(original-center)*(1-attention)+lead*(lead<0?17:22),0,39)
        const rate=dt*49
        index+=clamp(target-index,-rate,rate)
        if(Math.abs(index-frame)>.59)frame=clamp(Math.round(index),0,39)
        const wanted=wantsLift&&Math.abs(index-center)<.75?Math.sign(focusY)*16:0
        const pace=dt*(wanted*pitch<=0?76:65)
        pitch+=clamp(wanted-pitch,-pace,pace)
        const degree=Math.round(Math.abs(pitch))
        const breath=Math.sin(elapsed*3.58)*.0032
        ctx.translate(0,pixels*(vertical*.008+breath*attention))
        ctx.rotate(-.022*vertical*lead)
        if(degree){
          stamp(pitches,8,(pitch<0?0:16)+degree-1)
        }
        else if(lifting)stamp(blink,6,Math.max(0,Math.round(6-40*elapsed)))
        else if(attention<.04&&Math.abs(index-original)<1.1)native(v)
        else if((t<2.58||t>9.47)&&frame===center)native(v)
        else if(t>7.02&&t<7.96&&Math.abs(frame-original)<1)native(v)
        else stamp(poses,8,frame)
      }finally{ctx.restore()}
   },
   dispose(){current=null}
 }
}
