// Only interaction metadata is needed. No text, coordinates or timer events leave this page.
export function behavior(model,{quiet=()=>false,blocked=()=>false,canWalk=()=>false,chat=()=>false}={}){
  let last=performance.now(),typed=0,busy='',rest='idle',sleeping=false,automatic=0,nextStep=last+39000
  function pause(){return document.hidden||blocked()}
  function apply(){
    const now=performance.now()
    const state=busy||(now<typed?'write':'idle')
    if(state!==rest){
      rest=state
      if(model.action==='sleep'&&rest!=='idle'){model.act('wake');sleeping=false}
      model.base(rest)
    }
  }
  function touch(){
    last=performance.now()
    if(sleeping){sleeping=false;if(model.action==='sleep')model.act('wake')}
  }
  function type(){
    touch()
    typed=last+3100
    if(!pause())apply()
  }
  function event(kind){
    touch()
    if(kind==='typing'){type();return}
    if(kind==='file'){
      if(!quiet()&&!busy&&!model.touching&&model.action!=='sleep')model.act('letter')
      return
    }
    if(kind==='thinking'||kind==='writing'){
      busy=kind==='thinking'?'think':'write';typed=0
      apply();return
    }
    if(kind==='finish'||kind==='reply'||kind==='cancel'){
      busy='';typed=0
      apply()
      if(!quiet()&&!model.touching&&kind!=='cancel')model.act(kind==='finish'?'wish':'wave')
      return
    }
    if(kind==='open'){
      if(model.action==='sleep'){model.act('wake');return}
      if(model.action==='walk')model.act('idle')
      return
    }
    if(kind==='pat'&&!busy&&rest==='idle'&&model.action!=='sleep'&&model.action!=='pat')model.act('pat')
  }
  let resumeAt=0
  function tick(){
    if(pause())return
    apply()
    if(quiet()||chat()||rest!=='idle')return
    const now=performance.now()
    // Don't steal the landing frame of a gesture or an explicit playlist
    // when an automatic walk or nap became due during its playback.
    if(model.attentive){resumeAt=now+1200;return}
    if(now<resumeAt)return
    if(!sleeping&&model.action==='idle'&&now-last>=120000){
      sleeping=true;model.act('sleep')
    }else if(!sleeping&&now>nextStep&&model.action==='idle'&&now-last>12000&&canWalk()){
      nextStep=now+57000
      model.act('walk')
    }
  }
  const onDocInput=e=>{
    if(e.composedPath().some(x=>x?.matches?.('textarea,[contenteditable="true"],[role="textbox"]')))type()
  }
  function onActivity(e){
    if(e.type==='pointermove'&&(!sleeping||e.buttons>0))return
    if(!blocked())touch()
  }
  const events=['keydown','pointerdown','pointermove','wheel']
  const controller=new AbortController()
  for(const k of events)document.addEventListener(k,onActivity,{passive:true,capture:true,signal:controller.signal})
  document.addEventListener('input',onDocInput,{capture:true,signal:controller.signal})
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)touch()},{signal:controller.signal})
  automatic=setInterval(tick,350)
  return {event,touch,dispose(){clearInterval(automatic);controller.abort()}}
}
