// 320 x 180 alpha envelopes of the original 24 fps clips. Keep the soles on
// their usual line, even where a small window cannot accommodate the effects.
export const wideClips={
  wish:   [1.63,2.39,4.68,5.38,1.75],
  whale:  [1.46,2.44,7.51,8.50,1.56],
  bubble: [1.95,3.39,7.54,8.66,1.46],
  sparkle:[5.03,6.96,10.10,10.95,1.33]
}
function ease(k){k=Math.min(1,Math.max(0,k));return k*k*(3-2*k)}
export function fitClip(name,t,factor=1){
 const [start,rise,fall,end,size]=wideClips[name]
 const amount=1.855-(1.855-size)*factor*ease((t-start)/(rise-start))*(1-ease((t-fall)/(end-fall)))
 return {scale:amount,lift:-.045+(1.855-amount)*74/320}
}
export function alignEffects(host,video,name){
 const r=host.getBoundingClientRect()
 // Use the free margin around a floating companion. Other surfaces are bounded.
 const fraction=r.width>0&&host.parentElement?.id==='buddy'
   ?Math.min(r.left/(r.width*.14),(innerWidth-r.right)/(r.width*.19),r.top/(r.width*.065)):0
 const {scale,lift}=fitClip(name,video.currentTime,1-ease(fraction))
 if(video.style.scale!==String(+scale.toFixed(5))){
   video.style.scale=String(+scale.toFixed(5));video.style.translate='0 '+(lift*100).toFixed(4)+'%'
 }
}
