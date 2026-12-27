// A walk is expressed in video progress (0 -> 1 -> 0). A drop changes the
// remaining path without seeking, restarting or halting the video clock.
export function planWalk({x,min,max,distance},phase=0,back=false,direction=-1){
 const clamp=z=>Math.min(max,Math.max(min,z))
 const space=dir=>dir>0?max-x:x-min
 const remaining=back?phase:1-phase
 const turn=back||phase>.9
 const toward=turn?-direction:direction
 const restSpan=back ? .62*phase : Math.max(0,phase-.38)
 const stride=distance*(turn?restSpan:remaining)
 if(space(toward)<stride&&space(-toward)>space(toward))direction*=-1
 const peak=clamp(x+direction*distance*remaining)
 // Normally settle on the drop point. When dropped during the turn or
 // return, leave enough room for the remaining steps in their actual direction.
 const rest=clamp(x-direction*distance*restSpan)
 return {direction,at(p,returning){
    if(back)return rest+(x-rest)*(phase?Math.min(p/phase,1):0)
    if(returning)return rest+(peak-rest)*p
    return x+(peak-x)*Math.max(0,(p-phase)/(1-phase||1))
 }}
}
export function trip(target,surface,geometry,commit,blocked){
 let path,base=0,direction=-1,paused=false,moved=false,phase=0,back=false
 let fromPhase=0,fromBack=false
 function reflow(){
    const area=geometry()
    base=area.x
    path=planWalk(area,fromPhase,fromBack,direction)
    direction=path.direction
    surface.style.transform=direction>0?'scaleX(-1)':''
 }
 function reset(){
    if(!path&&!paused&&!moved)return
    if(moved&&path&&!paused)commit()
    target.style.translate='';surface.style.transform=''
    path=null;paused=moved=false;direction=-1;fromPhase=0;fromBack=false
 }
 function step(p,returning=false){
    phase=p;back=returning
    if(!p){reset();return}
    if(paused||blocked())return
    if(!path)reflow()
    target.style.translate=(path.at(p,back)-base)+'px'
 }
 function pin(){
    if(path)commit()
    target.style.translate=''
    path=null;paused=true
 }
 function resume(){
    paused=false
    if(!phase)return
    moved=true
    fromPhase=phase;fromBack=back
    reflow()
 }
 function resize(){
    if(!path||paused||blocked())return
    reflow()
    step(phase,back)
 }
 return {step,pin,resume,resize}
}
