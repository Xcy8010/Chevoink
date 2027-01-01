import {walkLayer,preloadTurn} from './walk.js'
import {alignEffects,wideClips} from './framing.js'
import {headResponse} from './touch.js'
import {observeGaze} from './gaze.js'
import {lookForSkin,skinIds} from './skins'
import {motionSchedule} from './schedule.js'
import {frameSurface} from './frame-surface.js'
// Painted transparent clips, one visible decoder at a time. Each loop has its own seam.
// Each number is the last meaningful pose plus 2–4 settling frames (24 fps).
// The fish transitions return to the matching rest pose at these frames.
const settleFrame={pat:223,write:238,doze:130,dream:169,wake:220,walk:220,wave:214,
  wish:196,think:232,salute:213,shy:214,whale:221,bubble:215,dance:230,stretch:223,
  peek:229,present:235,snack:122,letter:227,sparkle:239,spin:215}
const show = ['idle','pat','write','doze','dream','wake','walk']
const extras=["salute","shy","whale","bubble","dance","stretch","peek","present","snack","letter","sparkle","spin"]
export const repertoire=[...show,...extras,'wave','think','wish']
export const clipURL=(id,name)=>{
  const dir=lookForSkin(id)
  // Short, independently encoded lead-ins end in each character's rest
  // pose. No seeking into a long walk or waiting for its turn-around.
  if(name==='arrival')return new URL(`./arrivals/${dir}.webm`,import.meta.url).href
  return dir&&dir!=='ink'?new URL(`./assets/${dir}/${name}.webm`,import.meta.url).href:
    new URL(`./assets/${name}.webm`,import.meta.url).href
}
// Calibrated from the opaque bounds across each clip, not the file's padded frame.
// New skins supply the same framing and eye landmarks for every display context.
export const profiles={
  0:{driver:"ink",head:.62,hug:{start:.42,hold:1.15,exit:3.5,speed:1},scale:1,lift:0,focus:[.483,.63]},
  3:{driver:"fish",head:.60,hug:{start:7.06,hold:7.65,exit:7.83,speed:1.48},scale:1.855,lift:-.045,focus:[.47,.48]},
}
// These clips share a square stage, the same touch cue and gaze grid.
for(const [driver,id] of Object.entries(skinIds)){
  if(!profiles[id])profiles[id]={driver,head:.59,hug:{start:.16,hold:.92,exit:8.72,speed:1.37},
    scale:1,lift:0,focus:driver==='qivi'?[.526,.475]:driver==='whale'?[.48,.46]:[.49,.45]}
}
export const framing=id=>{
  const {scale,lift}=profiles[id]||profiles[0]
  return 'scale:'+scale+';translate:0 '+(lift*100)+'%;pointer-events:none;'+(scale>1?'clip-path:inset(23% 22% 22%);':'')
}
export const still = new URL('./assets/master.png',import.meta.url).href
export function portraitStill(id) {
  const dir=lookForSkin(id)
  if(dir&&dir!=='ink'&&dir!=='fish')return {
    background:'url("'+new URL(`./assets/${dir}/front.webp`,import.meta.url).href+'") center / contain no-repeat',
    translate:'0 0%',scale:'1'
  }
  const fish=id===3,p=profiles[fish?3:0]
  return {
    background:fish?
      'url("'+new URL('./assets/fish-turns.webp',import.meta.url).href+'") 14.285714% 50% / 800% 500% no-repeat':
      'url("'+still+'") center / contain no-repeat',
    translate:'0 '+(p.lift*100)+'%',
    scale:fish?String(344*p.scale/640):'1'
  }
}
export function player(host, change = ()=>{}, travel = ()=>{}, initial=0, preview=false) {
  let who=profiles[initial]?.driver?initial:0
  // Until a decoded frame is available, use the same artwork as the idle
  // clip. Fish frame 17 is the forward-facing pose in the 8 by 5 gaze atlas.
  const poster=document.createElement('span')
  poster.setAttribute('aria-hidden','true')
  poster.style.cssText='position:absolute;inset:0;pointer-events:none'
  function showStill(){
    Object.assign(poster.style,portraitStill(who))
    poster.hidden=false
  }
  host.append(poster)
  showStill()
  const videos = new Map()
  const surface = frameSurface(host)
  let front, ticket = 0, current = '', background = 'idle', frozen = true
  let appearance, pendingLook
  function cancelLook(){
    clearTimeout(pendingLook?.timer)
    pendingLook=undefined
  }
  function cancelAppearance(){
    appearance?.cancel()
    appearance=undefined
  }
  function revealAppearance(){
    if(!host.animate||window.matchMedia('(prefers-reduced-motion: reduce)').matches)return
    cancelAppearance()
    // The outgoing decoder stays visible until the new one is ready. Animate
    // the surface only, preserving video framing, route and gesture transforms.
    appearance=host.animate([
      {opacity:.78}, {opacity:1}
    ],{duration:140,easing:'ease-out'})
  }
  // In Chromium even a primed video can be transparent on the first paint
  // after play(). Keep the outgoing layer until a frame has reached display.
  let pendingFrame, sample, deadline
  function cancelPreviewFrame(){
    clearTimeout(deadline)
    if(pendingFrame){pendingFrame.video.cancelVideoFrameCallback?.(pendingFrame.id);pendingFrame=null}
  }
  function releaseVideo(video){
    video.onended=video.onerror=null
    video.pause()
    video.removeAttribute('src')
    video.load()
    video.remove()
  }
  function retirePrevious(){
    if(front&&![...videos.values()].includes(front)){
      releaseVideo(front)
      front=null
    }
  }
  function previewFrame(video, valid, present){
    const fallback=()=>{
      cancelPreviewFrame()
      if(!preview){video.onerror?.();return}
      video.pause()
      surface.reset()
      retirePrevious()
      if(front){front.pause();front.classList.remove('front');front=null}
      showStill()
    }
    if(typeof video.requestVideoFrameCallback!=='function'){
      if(preview)fallback()
      else present()
      return
    }
    if(!sample){
      const canvas=document.createElement('canvas')
      canvas.width=canvas.height=16
      sample={ctx:canvas.getContext('2d',{willReadFrequently:true})}
    }
    if(!sample.ctx){fallback();return}
    let attempts=0
    const check=()=>{
      if(!valid())return
      cancelPreviewFrame()
      const {ctx}=sample
      try{
        if(video.readyState>=2&&!video.seeking){
          ctx.clearRect(0,0,16,16)
          ctx.drawImage(video,0,0,16,16)
          if(ctx.getImageData(0,0,16,16).data.some((channel,i)=>i%4===3&&channel>8)){
            present()
            return
          }
        }
      }catch{/* Keep the last visible artwork during decoder recovery. */}
      if(++attempts<6)next()
      else fallback()
    }
    const next=()=>{
      pendingFrame={video,id:video.requestVideoFrameCallback(check)}
      // Some WebViews suppress callbacks for layers with zero opacity.
      deadline=setTimeout(function probe(){
        if(!valid())return
        // A pending download isn't a transparent decoded frame.
        if(video.readyState<2||video.seeking){deadline=setTimeout(probe,250);return}
        check()
      },250)
    }
    next()
  }
  let sequence = null, frame = 0, quiet = false
  let schedule=motionSchedule(profiles[who].driver)
  const cuddle=headResponse(host)
  const legs=walkLayer(host,travel)
  const gaze=observeGaze(host,()=>profiles[who],()=>front,()=>!frozen&&front?.dataset.skinId===String(who)&&front.dataset.action===host.dataset.clip,()=>cuddle.live)
  function get(name) {
    if(who===3&&name==='walk')preloadTurn()
    if(videos.has(name))return videos.get(name)
    const v = document.createElement('video')
    v.muted = true
    v.playsInline = true
    v.preload = 'auto'
    v.disablePictureInPicture = true
    v.disableRemotePlayback = true
    v.setAttribute('aria-hidden','true')
    v.dataset.skinId=String(who)
    v.dataset.action=name
    // The arrival includes the approach and final framing, even for fish.
    if(name!=='arrival')v.style.cssText=framing(who)
    if(who===3&&wideClips[name])v.style.clipPath='none'
    v.src = clipURL(who,name)
    host.append(v)
    videos.set(name,v)
    return v
  }
  const action = n => n==='doze'||n==='dream'?'sleep':n
  function update() {
    host.dataset.clip = current
    host.dataset.skinId=String(who)
    change(action(current),sequence!==null)
  }
  function follow(v) {
    if(v!==front||frozen)return
    const clip=v.dataset.action
    if(clip==='walk')legs.render(v,who,profiles[who])
    else if(who===3&&wideClips[clip])alignEffects(host,v,clip)
    surface.align(v)
    if(who===3&&settleFrame[clip]&&!v.paused&&!v.seeking&&v.readyState>=3&&!v.loop&&clip===current&&v.currentTime*24>=settleFrame[clip]){
       v.onended?.()
       return
    }
    frame = requestAnimationFrame(()=>follow(v))
  }
  function play(name,petting=false,retrying=false) {
    cancelPreviewFrame()
    cuddle.stop()
    if(name!=='arrival'&&!repertoire.includes(name))return
    const id = ++ticket
    const v = get(name)
    current = name
    if(frozen){update();return}
    if(!sequence&&!retrying&&name!=='arrival')schedule.playing(name)
    const after = sequence?.[0] || (name==='doze'?'dream':name==='dream'?'wake':background)
    const loop = !sequence&&(name==='dream'||(name==='idle'&&quiet)||(['write','think'].includes(name)&&background===name))
    v.loop = loop
    v.onended = ()=>{
      if(id!==ticket||frozen)return
      if(!sequence&&name==='idle'&&host.dataset.motion==='look'){schedule.reset();v.currentTime=0;v.play().catch(()=>{});return}
      if(sequence){
        if(sequence.length){play(sequence.shift());return}
        sequence = null
      }
      if(name==='doze'){play('dream');return}
      if(name==='idle'&&!quiet&&background==='idle'&&!document.hidden){
        const parent=host.parentElement
        const scene=preview?'preview':parent?.matches('.landing,.profilepic')?'chat':'pet'
        if(host.isConnected&&!parent?.dataset.contact&&!parent?.hidden){
          const next=schedule.idle(scene,v.duration)
          if(next){play(next);return}
        }
      }
      play(background)
    }
    v.onerror = ()=>{
      if(id!==ticket||frozen)return
      if(name==='arrival'){
        v.onended=v.onerror=null
        v.pause()
        play(background)
        return
      }
      ++ticket
      cancelPreviewFrame()
      surface.reset()
      retirePrevious()
      showStill()
      videos.forEach(x=>{x.classList.remove('front');x.pause()})
      front = null
      cancelAnimationFrame(frame);legs.reset()
      sequence = null
      cuddle.stop()
      host.dataset.error = name
      if(!retrying){
        const failed=ticket
        setTimeout(()=>{if(failed===ticket&&!frozen)play(background,false,true)},180)
      }else change('error',false)
    }
    const swap = ()=>{
      if(id!==ticket||frozen)return
      const changed=front&&front.dataset.skinId!==v.dataset.skinId
      if(front&&front!==v){
        front.pause()
        // Swap fully decoded frames atomically. Cross-fades draw two faces mid-turn.
        front.style.transition = 'none'
        front.classList.remove('front')
        if(![...videos.values()].includes(front)){
          const retired=front;setTimeout(()=>{retired.removeAttribute('src');retired.load();retired.remove()},140)
        }
      }
      poster.hidden = true
      delete host.dataset.error
      cancelAnimationFrame(frame);legs.reset()
      // The outgoing gaze stays on its last live, fully decoded source until
      // the incoming clip has a real frame. Commit all three in the same paint.
      front = v
      v.style.transition = 'none'
      v.classList.add('front')
      surface.show(v)
      if(changed)revealAppearance()
      update()
      gaze.refresh()
      if(name==='walk'||(who===3&&(wideClips[name]||!loop&&settleFrame[name])))follow(v)
      // Do not accumulate a decoder for every one-shot during long runs.
      for(const [id,old] of videos){
        if(videos.size<=5)break
        if(old===front||!old.paused||id===after||id==='idle'||id==='pat')continue
        videos.delete(id)
        old.onended=old.onerror=null
        setTimeout(()=>{old.removeAttribute('src');old.load();old.remove()},150)
      }
      if(after!==name){
        const next=get(after)
        if(next.paused&&next.currentTime>0)next.currentTime=0
      }
    }
    v.playbackRate=1
    if(petting){
      const profile=profiles[who]
      if(Math.abs(v.currentTime-profile.hug.start)>.008)v.currentTime=profile.hug.start
      cuddle.start(profile,v)
    }
    else if(v.currentTime>0||v.ended)v.currentTime=0
    if(v.error)v.load()
    // Register before play so even the very first decoded frame is eligible.
    const valid=()=>id===ticket&&!frozen
    const early=!preview&&typeof v.requestVideoFrameCallback==='function'
    if(early)previewFrame(v,valid,swap)
    v.play().then(()=>{
      if(id!==ticket){if(v!==front&&v!==videos.get(current))v.pause();return}
      if(!early)previewFrame(v,valid,swap)
    }).catch(()=>{if(id===ticket)v.onerror?.()})
  }
  function resume(){
    if(frozen||cuddle.live||!host.isConnected)return
    const v=videos.get(current)
    if(!v||v.error||host.dataset.error){play(background,false,true);return}
    if(v.paused&&!v.ended){
      if(v!==front){play(current);return}
      const id=ticket
      v.play().catch(()=>{if(id===ticket)v.onerror?.()})
    }
  }
  function act(a) {
    if(a==='show'){
      schedule.reset()
      if(sequence){sequence=null;play(background);return}
      sequence = [...repertoire]
      play(sequence.shift())
      return
    }
    sequence = null
    if(a==='sleep')a=action(current)==='sleep'?'wake':'doze'
    if(a==='idle'&&current==='dream')a='wake'
    play(a==='chat'?'wave':a)
  }
  return {
    // Include the fringe when looking down and the lowered head in sleep.
    get head(){return action(front?.dataset.action)==='sleep' ? .66 : profiles[who].head},
    primeStroke(){
      // The fish reaction starts seven seconds into its clip. Seek during the
      // hold, without touching the current decoder or an upcoming playlist.
      if(frozen||sequence||current==='pat'||front?.dataset.action==='pat')return
      const v=get('pat'),to=profiles[who].hug.start
      if(v.paused&&Math.abs(v.currentTime-to)>.008)v.currentTime=to
    },
    get attentive(){return !!sequence||!!host.dataset.motion||!!cuddle.live},
    get touching(){return !!cuddle.live},
    stroke(x){
      if(frozen)return
      if(!cuddle.live||cuddle.live.release){sequence=null;play('pat',true)}
      cuddle.rub(x)
    },
    endStroke(){
      if(!cuddle.live)return
      cuddle.release(profiles[who],videos.get('pat'))
      if(!quiet&&background==='idle')schedule.patted()
    },
    perform(){
      if(!frozen&&!cuddle.live)act(schedule.perform())
    },
    dispose(){
      cancelLook()
      cancelAppearance()
      cuddle.stop()
      gaze.enable(false)
      frozen=true;++ticket;cancelPreviewFrame();cancelAnimationFrame(frame);legs.reset()
      surface.reset()
      retirePrevious()
      videos.forEach(releaseVideo)
      videos.clear();poster.remove()
    },
    act,resume, get action(){return action(current)},
    select(id,settled=false){
      const next=profiles[id]?.driver?id:0
      cancelLook()
      if(next===who)return
      // Keep the previous actor playing while the user is flicking through
      // cards. Only the last choice gets a decoder, never a queue of cameos.
      if(preview&&front&&!frozen&&!settled){
        pendingLook={next,timer:setTimeout(()=>this.select(next,true),110)}
        return
      }
      cancelAppearance()
      cuddle.stop()
      ++ticket;cancelPreviewFrame();sequence=null;cancelAnimationFrame(frame);legs.reset()
      if(front)surface.align(front)
      surface.cancel()
      schedule=motionSchedule(profiles[next].driver)
      const old=front
      videos.forEach(v=>{
        v.onended=v.onerror=null;v.pause()
        if(v!==old){v.removeAttribute('src');v.load();v.remove()}
      })
      videos.clear();who=next;current='';gaze.refresh()
      if(frozen){surface.reset();retirePrevious()}
      if(!front)showStill()
      if(!frozen)play(background==='idle'&&!window.matchMedia('(prefers-reduced-motion: reduce)').matches?'arrival':background)
    },
    base(a){
      const next=['write','think'].includes(a)?a:'idle'
      if(!quiet&&!frozen&&!sequence)schedule.base(background,next)
      background=next
      if(current==='arrival'&&next==='idle')return
      if(!cuddle.live&&!sequence&&current!=='doze'&&current!=='dream'&&current!==background)play(background)
    },
    calm(b){if(quiet!==b)schedule.reset();quiet=b;if(front&&current==='idle'&&!sequence)front.loop=b},
    pause(b){
      if(b===frozen)return
      frozen=b
      gaze.enable(!b)
      if(b){
        schedule.reset()
        cuddle.stop()
        ++ticket;cancelPreviewFrame();sequence=null;cancelAnimationFrame(frame);legs.reset()
        if(front)surface.align(front)
        surface.cancel()
        videos.forEach(v=>v.pause())
        if(pendingLook)this.select(pendingLook.next,true)
      }else play(background)
    }
  }
}
