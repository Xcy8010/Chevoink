import {tracks} from './eye-tracks.js'

// Keep the actual idle frame, including its hands, ears and any small companions.
// Only sample inside the painted eyes. The edge of each socket is stationary.
function trackEyes(ctx,track,time,g){
  const frame=Math.min(track.length-1,Math.max(0,time*8))
  const a=track[Math.floor(frame)],b=track[Math.ceil(frame)]
  const at=i=>a[i]+(b[i]-a[i])*(frame%1)
  const open=at(4)
  if(open<.05)return
  const dx=2.45*open*(g.eyeX??0),dy=1.15*open*(g.eyeY??0)
  if(Math.abs(dx)+Math.abs(dy)<.04)return
  for(const i of [0,2]){
    const cx=Math.round(at(i)),cy=Math.round(at(i+1))
    const area=ctx.getImageData(cx-12,cy-9,25,19)
    const out=area.data,src=out.slice()
    for(let y=-5;y<=6;y++)for(let x=-9;x<=9;x++){
      const r=Math.min(1,2.2*(1-x*x/100-y*y/(y<0?27:45)))
      if(r<=0)continue
      const k=r*r*(3-2*r)
      const u=x+12-dx*k,v=y+9-dy*k
      const p=4*(Math.floor(u)+25*Math.floor(v)),q=4*(x+12+25*(y+9))
      const fx=u%1,fy=v%1
      for(let j=0;j<3;j++){
        out[q+j]=(src[p+j]*(1-fx)+src[p+j+4]*fx)*(1-fy)
          +(src[p+j+100]*(1-fx)+src[p+j+104]*fx)*fy
      }
    }
    ctx.putImageData(area,cx-12,cy-9)
  }
}

// The complete pose grid also works before a decoded source is available.
export async function companionRig(canvas,driver,width){
  // Skip downloading and decoding the large fallback atlas for calibrated clips.
  let sheet,size=352
  if(width!==352||!tracks[driver]){
    sheet=new Image()
    sheet.src=new URL(`./assets/${driver}/gaze.webp`,import.meta.url).href
    await sheet.decode()
    size=sheet.naturalWidth/9
    if(!Number.isInteger(size)||size<=0||sheet.naturalHeight!==21*size)throw Error('Invalid gaze sheet')
  }
  // Keep the idle clip's blink timing as the pointer enters and leaves.
  const blinks=driver==='catBoy'?[1.35,4.84,5.19,8.3]:
    driver==='catGirl'?[1.93,5.3,8.18]:[1.76,5.44,8.53]
  canvas.width=canvas.height=size
  const ctx=canvas.getContext('2d',{alpha:true,willReadFrequently:true})
  if(!ctx)throw Error('Canvas unavailable')
  ctx.imageSmoothingQuality='high'
  return {
    render(type,time,g,video){
      if(type!=='idle'&&type!=='pat')return false
      if(type==='idle'&&video?.videoWidth===352&&tracks[driver]){
        if(video.readyState<2)return
        if(canvas.width!==352)canvas.width=canvas.height=352
        ctx.clearRect(0,0,352,352)
        ctx.drawImage(video,0,0,352,352)
        trackEyes(ctx,tracks[driver],time,g)
        return
      }
      if(type==='idle'&&!sheet)return false
      if(canvas.width!==size)canvas.width=canvas.height=size
      ctx.clearRect(0,0,size,size)
      ctx.save()
      try{
        if(type==='pat'){
          if(!g.care)return false
          const {intensity:k,t}=g.care
          ctx.translate(size*.5,size*(.85+.004*k*Math.sin(6*t)))
          ctx.rotate(k*(g.rub*.036+.009*Math.sin(5*t)))
          ctx.drawImage(video,-size*.5,-size*.85,size,size)
          return
        }
        const x=4*(g.eyeX??g.headX),y=3*(g.eyeY??g.headY)
        const col=Math.round(x)+4
        const blink=blinks.reduce((distance,t)=>Math.min(distance,Math.abs(time-t)),Infinity)
        const row=Math.round(y)+3+(blink<.055?14:blink<.11?7:0)
        ctx.drawImage(sheet,col*size,row*size,size,size,0,0,size,size)
      }finally{ctx.restore()}
    }
  }
}
