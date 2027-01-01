import sheet from './welcome.css?inline'
import playerSheet from './player.css?inline'
export const inkMark='M8.5 3.2C10.1 1.6 13 1.75 13 4c0 2.85-10.2 3.1-10.2 9.8 0 4.65 3.9 7.5 8.8 7.5 5.65 0 9.55-3.2 9.9-8.3-1.65 2.85-4.15 4.4-7.5 4.6M13 4.8c1.15 1.8 4.65 2.35 6 5.15 M7 13.4q1.3-2.2 2.65 0m3.1 0q1.35-2.2 2.65 0'
import {clipURL,framing,player,portraitStill} from './player.js'
import {inkLookIds,inkLookLabel} from '../../../../shared/ink-profile-look.js'
import {skinIds} from './skins'
import {endLookSlide,prepareLookSlide,selectLook} from './look-transition'
const names=Object.fromEntries(inkLookIds.map(look=>[skinIds[look],inkLookLabel(look)]))
const ids=inkLookIds.map(look=>skinIds[look])
const scenes=["查看创作进度","交办创作任务","核对前后文","设置定时提醒","自定义汇报方式"];
  const icons={
    back:"M15 5l-7 7 7 7",forward:"M9 5l7 7-7 7",next:"M4 12h16m-7-7 7 7-7 7",
    check:"M4 12l5 5L20 6",previous:"M20 12H4m7-7-7 7 7 7",
    edit:"M15 5l3-3 4 4-3 3M15 5 6 14l-1 5 5-1 9-9zM10 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-5",
    pet:inkMark,
    clock:"M21 12a9 9 0 1 0-18 0 9 9 0 1 0 18 0M12 6v6l4 2"
  };
  const ic=k=>'<svg aria-hidden="true" viewBox="0 0 24 24"><path d="'+icons[k]+'"/></svg>';
  const esc=s=>String(s).replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;").replaceAll('"',"&quot;");
  const btn=(act,label,css="",aria="")=>'<button type="button" data-a="'+act+'" class="'+css+'"'+(aria?' aria-label="'+esc(aria)+'"':"")+'>'+label+'</button>';
  const detail=label=>btn("open-detail",esc(label),"im-jump");
  const bubble=(s,user=false)=>'<div class="im-bubble'+(user?' im-own':'')+'">'+s+'</div>';
  const slot='<div class="im-slot"></div>';
function still(id){
  const node=document.createElement('span')
  node.className='im-still'
  Object.assign(node.style,portraitStill(id))
  return node
}
// The tour lives in its own shadow root. Match the editor's keyboard, touch
// and sizing rules, keeping page navigation separate from the saved draft.
function lookPicker(group,selected,choose){
  group.innerHTML=btn('earlier',ic('back'),'im-arrow','上一页形象')
    +'<div class="look-window"><div class="im-look-page look-strip" aria-live="polite" aria-atomic="true"></div></div>'
    +btn('later',ic('forward'),'im-arrow','下一页形象')
  const [left,viewport,right]=group.children
  const page=viewport.firstChild
  let anchor=Math.max(0,ids.indexOf(selected)),count=0,swipe,suppressClick=false
  const index=()=>Math.floor(anchor/count)
  const last=()=>Math.ceil(ids.length/count)-1
  function render(focus){
    const start=index()*count
    left.disabled=index()===0
    right.disabled=index()===last()
    page.innerHTML=ids.slice(start,start+count).map(id=>'<button type="button" class="im-select" aria-pressed="'+(selected===id)+'" data-skin="'+id+'"><span class="im-sprite im-choose" aria-hidden="true"></span><span class="im-skin-label">'+esc(names[id])+'</span><span class="im-tick" aria-hidden="true">'+ic('check')+'</span></button>').join('')
    for(const card of page.children)card.firstChild.append(still(Number(card.dataset.skin)))
    if(focus)page.firstChild.focus({preventScroll:true})
  }
  function browse(next,focus=false){
    if(next<0||next>last()||index()===next)return
    const slide=prepareLookSlide(page,next-index())
    anchor=next*count
    render(focus)
    slide?.()
  }
  group.onclick=e=>{
    e.stopPropagation()
    const b=e.target.closest('button')
    if(!b)return
    if(b===left)return browse(index()-1,!e.detail&&index()===1)
    if(b===right)return browse(index()+1,!e.detail&&index()+1===last())
    if(e.detail&&suppressClick)return
    const changed=selected!==Number(b.dataset.skin)
    selected=Number(b.dataset.skin)
    anchor=ids.indexOf(selected)
    for(const card of page.children)card.setAttribute('aria-pressed',card===b)
    choose(selected)
    if(changed)selectLook(b)
  }
  group.onkeydown=e=>{
    if(e.altKey||e.ctrlKey||e.metaKey||e.isComposing||e.keyCode===229)return
    const next={ArrowLeft:index()-1,ArrowRight:index()+1,Home:0,End:last()}[e.key]
    if(typeof next!=='number')return
    e.preventDefault()
    browse(next,true)
  }
  page.addEventListener('pointerdown',e=>{
    suppressClick=false
    swipe=e.pointerType==='touch'&&e.isPrimary?{id:e.pointerId,x:e.clientX,y:e.clientY}:null
  })
  // A native fling can consume the tap immediately after a page change.
  // Claim horizontal movement only; vertical scrolling and zoom stay native.
  page.addEventListener('touchmove',e=>{
    if(!swipe||!e.cancelable||e.touches.length!==1)return
    const touch=e.touches[0]
    if(Math.abs(touch.clientX-swipe.x)>1.3*Math.abs(touch.clientY-swipe.y))e.preventDefault()
  },{passive:false})
  page.addEventListener('pointercancel',()=>{swipe=null})
  page.addEventListener('pointerup',e=>{
    if(!swipe||swipe.id!==e.pointerId)return
    const dx=e.clientX-swipe.x,dy=e.clientY-swipe.y
    swipe=null
    suppressClick=Math.hypot(dx,dy)>10
    if(Math.abs(dx)>=36&&Math.abs(dx)>Math.abs(dy)*1.3)browse(index()+(dx<0?1:-1))
  })
  return ()=>{
    const width=group.clientWidth
    const size=width&&width<330?1:2
    if(size===count)return
    endLookSlide(page)
    count=size
    group.dataset.count=String(count)
    render(page.contains(page.getRootNode().activeElement))
  }
}
export async function welcome({name,skin,progress,checkpoint,signal,paid,desktop}){
  const host=document.createElement('div')
  host.id='ink-meeting'
  host.dataset.inkUi=desktop?'windows':'studio'
  const root=host.attachShadow({mode:'open'})
  const style=document.createElement('style')
  style.textContent=sheet+'\n'+playerSheet.replace(/\.paint/g,'[data-main] .paint')
  const d=document.createElement('dialog')
  d.className='im-shell'
  d.setAttribute('closedby','none')
  d.setAttribute('aria-label','认识小墨')
  d.innerHTML='<div class="im-top"></div><div class="im-screen"></div><div class="im-sprite" data-main aria-hidden="true"></div><span aria-live="polite" class="announce"></span>'
  root.append(style,d)
  document.body.append(host)
  const find=s=>d.querySelector(s)
  const screen=find('.im-screen'),actor=find('[data-main]')
  const reduced=matchMedia('(prefers-reduced-motion: reduce)')
  const platform=document.documentElement.dataset.bootPlatform
  const onPhone=host.dataset.inkUi!=='windows'&&(platform==='android'||navigator.userAgentData?.mobile||/Android|iPhone|Mobile/i.test(navigator.userAgent))
  d.dataset.device=host.dataset.inkUi==='windows'?'windows':onPhone?'android':'web'

  if(typeof progress?.name==='string')name=progress.name.slice(0,12)
  if(ids.includes(progress?.skin))skin=progress.skin
  const person=()=>name.trim()||'小墨'
  const pane=document.querySelector('#ink-studio-outlet')
  let view=progress?.step??0,changedTime=progress?.changedTime===true,waved=false,frame,finished=false,pan=null
  let showingDetail=progress?.detail===true&&[1,2,3,5].includes(view),clue=progress?.clue===true
  let front=null,clip='',sizePicker,preview
  const motion=(node,keys,duration)=>{if(!reduced.matches)node.animate(keys,{duration,easing:'cubic-bezier(.2,.73,.2,1)'})}
  function sceneBody(){
    const i=view;
    if(showingDetail){
      let info="";
      if(i===1)info='<div class="im-overline">雾港来信　/　第一章</div><h3>灯塔下的信</h3><p class="im-excerpt">最后一班渡轮靠岸时，雨恰好停了。林汐从漏雨的信箱里取出一封信。</p><p class="im-excerpt"><mark>信封是干的。邮戳上的日期，却是明天。</mark></p>';
      if(i===2)info='<h3>灯塔下的信</h3><span class="im-source">'+ic("pet")+'由'+esc(person())+'从伙伴对话发来</span>'+bubble("请核对《雾港来信》前三章的日期，只列疑点，不改正文。",true)+'<p>好，我会按事件发生的顺序对照日期。</p>';
      if(i===3)info='<h3>对照原文</h3><div><span class="im-overline">第二章 · 向北的路</span><p>通告上写着，<mark>周五全天停航</mark>。</p></div><div><span class="im-overline">第五章 · 回声</span><p><mark>周五傍晚</mark>，林汐登上了船。</p></div>';
      if(i===5)info='<h3>《雾港来信》日期核对</h3><p>第一章的信盖着第二天的邮戳。</p><p>第三章说她已经等了三天，航海日志里只过了两天。</p><p class="im-overline">原文没动。</p>';
      return '<div class="im-detail">'+info+btn("return-chat",ic("back")+"回到对话","im-link")+'</div>';
    }
    let content="";
    if(i===1)content=bubble("我上次写到哪儿了？",true)
      +bubble("林汐从漏雨的信箱里取出一封干信。你写到她翻过信封，发现邮戳上的日期是明天。"+detail("打开《雾港来信》"));
    if(i===2)content=bubble("让原会话核对前三章的日期，别改正文。",true)
      +bubble("我已经把要求发到原会话了。等核对完，我把对不上的日期发给你。"+detail("查看「灯塔下的信」"));
    if(i===3)content=bubble("第二章写着周五停航，第五章林汐却在周五上了船。这是你留的伏笔吗？"+detail("对照原文"))
      +(clue?bubble("对，她坐的不是渡轮。",true)+bubble("懂了，停航的通告得留着，读者才会好奇她上了谁的船。"):btn("clue","这是伏笔","im-action"));
    if(i===4)content=bubble("今晚八点提醒我看一眼《雾港来信》的结尾。",true)
      +bubble("好，今晚八点我来提醒你。")
      +(changedTime?bubble("往后推一小时吧。",true)+bubble("好，改到今晚九点了。"):"")
      +btn("change-hour",ic("clock")+(changedTime?"改回晚上八点":"推迟一小时"),"im-action");
    if(i===5)content=bubble("以后先说结论，细节等我问。",true)
      +bubble("记住啦。《雾港来信》前三章有两处日期对不上，正文没动。"+detail("查看核对结果"));
    return '<div class="im-thread">'+content+'</div>';
  }
  function scene(){
    const prev=btn("prev",ic("previous")+"上一步","im-prev");
    const next=btn("next",view===5?"立即体验":"下一步"+ic("next"),"im-cta");
    const footer='<div class="im-footer">'+prev+'<span class="im-count">'+view+' / 5</span>'+next+'</div>';
    return '<section class="im-stage"><div class="im-scene-main"><div class="im-intent">'+slot+'<h2>'+scenes[view-1]+'</h2></div><div class="im-content">'+sceneBody()+'</div></div>'+footer+'</section>';
  }
  function guide(){
    if(view===0)return '<div class="im-hero"><div class="im-figure">'+slot+'</div><div class="im-copy"><h2>你好，我是'+esc(person())+'</h2><p class="im-sub">你在启创墨域的私人助理</p>'+btn('next','看看我能做什么','im-cta')+'</div></div>'
    if(view<=5)return scene()
    if(view===6)return '<div class="im-hero im-free"><div class="im-figure">'+slot+'</div><div class="im-copy"><h2>解锁小墨</h2><p class="im-sub">升级到 Plus、Pro 或 Ultra 即可使用小墨。<br>也可以先免费体验，体验额度仅发放一次。</p><div class="im-free-actions">'+btn('plans','升级套餐','im-cta')+btn('try','免费体验','im-cta im-soft')+'</div></div></div>'
    if(view===8)return '<div class="im-hero im-custom im-naming"><div class="im-figure">'+slot+'</div><div class="im-copy"><h2>给伙伴取个名字</h2><label class="im-field">'+ic('edit')+'<input aria-label="伙伴名字" value="'+esc(name)+'" maxlength="12" spellcheck="false" autocomplete="off" enterkeyhint="next" placeholder="小墨"></label>'+btn('appearance','下一步'+ic('next'),'im-cta')+'</div></div>'
    return '<div class="im-hero im-custom im-look"><div class="im-figure">'+slot+'</div><div class="im-copy"><h2>选择伙伴形象</h2><div class="im-options" role="group" aria-label="伙伴形象"></div>'+btn('identity','开始聊天','im-cta')+'</div></div>'
  }
  function video(id,action='idle'){
    const v=document.createElement('video')
    v.muted=true;v.playsInline=true;v.preload='auto';v.loop=action==='idle'
    v.disablePictureInPicture=true;v.style.cssText=framing(id)
    v.src=clipURL(id,action)
    return v
  }
  function release(){
    preview?.dispose()
    preview=undefined
    if(front){
      front.onplaying=front.onerror=front.onended=null
      front.pause()
      front=null
    }
    clip=''
    actor.replaceChildren()
  }
  function place(before){
    const target=find('.im-slot')
    if(finished||!target){actor.hidden=true;front?.pause();return}
    const r=target.getBoundingClientRect(),b=d.getBoundingClientRect()
    const act=reduced.matches?'still':view===9?'preview':!view&&!waved?'wave':'idle'
    if(act==='preview'){
      if(!preview){
        release()
        const paint=document.createElement('span')
        paint.className='paint'
        actor.append(paint)
        preview=player(paint,undefined,undefined,skin,true)
        preview.pause(false)
      }else if(clip!==skin+act)preview.select(skin)
      clip=skin+act
    }else if(clip!==skin+act){
      release()
      clip=skin+act
      const poster=still(skin)
      actor.append(poster)
      if(act!=='still'){
        const v=front=video(skin,act)
        v.style.visibility='hidden'
        actor.append(v)
        v.onplaying=()=>{poster.hidden=true;v.style.visibility=''}
        v.onerror=()=>{poster.hidden=false;v.style.visibility='hidden'}
        if(act==='wave')v.onended=()=>{if(front===v&&!finished){waved=true;place()}}
      }
    }
    actor.hidden=false
    actor.style.cssText='width:'+r.width+'px;left:'+(r.left-b.left-d.clientLeft)+'px;top:'+(r.top-b.top+d.scrollTop-d.clientTop)+'px'
    front?.play().catch(()=>{})
    if(before?.width){
      actor.getAnimations().forEach(a=>a.cancel())
      const dx=before.x+before.width/2-r.x-r.width/2,dy=before.y+before.height/2-r.y-r.height/2
      if(Math.abs(dx)+Math.abs(dy)>1||Math.abs(before.width-r.width)>1)motion(actor,[{transform:'translate('+dx+'px,'+dy+'px) scale('+before.width/r.width+')'},{transform:'none'}],440)
    }
  }
  const snapshot=()=>({step:view,paid,changedTime,clue,detail:showingDetail,name,skin})
  const saveProgress=()=>checkpoint(snapshot())
  function draw(focus){
    const before=!actor.hidden&&clip?actor.getBoundingClientRect():null
    const prior=root.activeElement?.dataset.a
    if(sizePicker)endLookSlide(find('.im-look-page'))
    screen.innerHTML=guide()
    find('.im-top').innerHTML=view>=6?btn('back',ic('back'),'im-back','上一步'):''
    saveProgress()
    sizePicker=view===9?lookPicker(find('.im-options'),skin,id=>{skin=id;saveProgress();place()}):null
    d.scrollTop=0
    d.dataset.step=String(view)
    center()
    place(before)
    const layer=find('.im-content')||screen.firstElementChild
    const thread=find('.im-thread')
    if(thread&&!reduced.matches){
      const start=view===3&&prior==='clue'?1:view===4&&prior==='change-hour'?2:0
      Array.from(thread.children).slice(start).forEach((node,i)=>{
        const own=node.classList.contains('im-own')
        node.animate([{opacity:0,transform:'translateY(5px)'},{opacity:1,transform:'none'}],
          {duration:own?150:210,delay:85*i,fill:'backwards',easing:'cubic-bezier(.2,.73,.2,1)'})
      })
    }else motion(layer,[{opacity:0,transform:'translateY(5px)'},{opacity:1,transform:'none'}],235)
    find('.announce').textContent=(view>=1&&view<=5?view+' / 5，':'')+find('h2').textContent+(showingDetail?'，详情':'')
    if(focus){
      const next=screen.querySelector('input,[data-skin][aria-pressed="true"]')||[...screen.querySelectorAll('button')].find(b=>b.dataset.a===prior)||screen.querySelector('[data-a="next"],[data-a="return-chat"],[data-a="try"],[data-a="identity"]')
      next?.focus({preventScroll:true})
    }
  }

  if(signal?.aborted){host.remove();return {suspended:true}}
  const viewport=window.visualViewport
  function center(){
    const bounds=pane?.getBoundingClientRect()
    const within=bounds?.width>0&&innerWidth>1023
    const max=within?Math.max(684,bounds.width-48):innerWidth-36
    const width=Math.min(innerWidth-24,816,max)
    const desired=within?bounds.x+bounds.width*.5:innerWidth*.5
    const delta=Math.max(0,Math.min(desired-innerWidth*.5,(innerWidth-width)*.5-14))
    d.style.setProperty('--dialog-w',width+'px')
    d.style.left=delta*2+'px'
    sizePicker?.()
    // Some mobile keyboards resize only the visible viewport. Follow it
    // without redrawing the field or interrupting IME composition.
    if(view===8){
      const height=Math.min(innerHeight,viewport?.height||innerHeight)
      const top=Math.max(0,Math.min(viewport?.offsetTop||0,innerHeight-height))
      d.style.setProperty('--im-visible',height+'px')
      d.style.setProperty('--im-offset',top+'px')
      d.toggleAttribute('data-compact',height<516)
      d.toggleAttribute('data-short',height<250)
    }
  }
  const watch=new ResizeObserver(()=>{center();place()})
  function keyboard(){if(view===8&&!finished){center();place()}}
  function changeMotion(){place()}
  return new Promise(resolve=>{
    const suspend=()=>done({suspended:true})
    signal?.addEventListener('abort',suspend,{once:true})
    function done(result){
      if(finished)return
      if(sizePicker)endLookSlide(find('.im-look-page'))
      finished=true
      signal?.removeEventListener('abort',suspend)
      viewport?.removeEventListener('resize',keyboard)
      viewport?.removeEventListener('scroll',keyboard)
      watch.disconnect();cancelAnimationFrame(frame)
      reduced.removeEventListener('change',changeMotion)
      release()
      d.close();host.remove();resolve(result)
    }
    const go=(v,f)=>{showingDetail=false;view=v;draw(f)}
    function action(key,f){
      if(key==='appearance'&&view===8){name=person();return go(9,f)}
      if(key==='identity'&&view===9)return done({skin,name:person()})
      if(key==='prev'){if(view===1)waved=false;return go(view-1,f)}
      if(key==='next')return go(paid&&view===5?8:view+1,f)
      if(key==='try')return go(8,f)
      if(key==='plans')return done({plans:true,progress:snapshot()})
      if(key==='back')return go(view===8?(paid?5:6):view-1,f)
      if(key==='open-detail')showingDetail=true
      if(key==='clue')clue=true
      if(key==='change-hour')changedTime=!changedTime
      if(key==='return-chat')showingDetail=false
      draw(f)
    }
    d.oncancel=e=>e.preventDefault()
    d.oninput=e=>{if(e.target.matches('input')){name=e.target.value;saveProgress()}}
    d.onclick=e=>{
      const b=e.target.closest('button')
      if(!b||finished)return
      action(b.dataset.a,e.detail===0)
    }
    d.onkeydown=e=>{
      e.stopPropagation()
      if(e.isComposing||e.keyCode===229||e.altKey||e.metaKey||e.ctrlKey)return
      if(e.key==='Escape'){e.preventDefault();if(showingDetail)action('return-chat',true);return}
      if(e.target.matches('input')&&e.key==='Enter'){e.preventDefault();action('appearance',true);return}
      if(!showingDetail&&view>=1&&view<=5&&['ArrowLeft','ArrowRight'].includes(e.key)){
        e.preventDefault();go(Math.max(1,Math.min(5,view+(e.key==='ArrowLeft'?-1:1))),true)
      }
    }
    d.ontouchstart=e=>{pan=e.touches.length===1&&!e.target.closest('button,input')?e.touches[0]:null}
    d.ontouchcancel=()=>{pan=null}
    d.ontouchend=e=>{
      if(!pan||showingDetail||view<1||view>5)return
      const dx=pan.clientX-e.changedTouches[0].clientX,dy=pan.clientY-e.changedTouches[0].clientY
      pan=null
      if(Math.abs(dx)>48&&Math.abs(dx)>1.65*Math.abs(dy))go(Math.max(1,Math.min(5,view+(dx>0?1:-1))))
    }
    center();d.showModal();draw(false)
    viewport?.addEventListener('resize',keyboard)
    viewport?.addEventListener('scroll',keyboard)
    watch.observe(d);watch.observe(screen);watch.observe(document.documentElement);if(pane)watch.observe(pane)
    reduced.addEventListener('change',changeMotion)
    frame=requestAnimationFrame(()=>{if(!finished)motion(d,[{opacity:0},{opacity:1}],205)})
  })
}
