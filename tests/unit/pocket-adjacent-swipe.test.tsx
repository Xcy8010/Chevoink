// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useLayoutEffect, useRef, useState } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { usePocketNavigation } from '@/features/studio/use-pocket-navigation'
import { useMoreDrag } from '@/features/studio/MoreDrag'
import { useStudioMobileSwipe } from '@/features/studio/components/use-studio-mobile-swipe'

let native = true
let ownerSequence=0
vi.mock('@/lib/native-app', () => ({ isNativeApp: () => native }))
vi.mock('@/features/studio/mobile/use-android-studio-surface', () => ({ useAndroidStudioSurface: vi.fn() }))

let frames: Map<number, FrameRequestCallback>, nextFrame: number
let captures: ReturnType<typeof vi.fn>
beforeEach(() => {
  native=true;vi.stubGlobal('innerWidth',400);frames=new Map();nextFrame=0;captures=vi.fn()
  vi.stubGlobal('requestAnimationFrame',(f:FrameRequestCallback)=>{frames.set(++nextFrame,f);return nextFrame})
  vi.stubGlobal('cancelAnimationFrame',(id:number)=>frames.delete(id))
  vi.stubGlobal('matchMedia',()=>({matches:false}))
  vi.spyOn(navigator,'userAgent','get').mockReturnValue('Mozilla/5.0 (Linux; Android 16) ChevoinkApp/1.0.22')
  vi.stubGlobal('screen',{width:400,height:800,orientation:{type:'portrait-primary'}})
  Object.defineProperties(HTMLElement.prototype,{
    setPointerCapture:{configurable:true,value:captures},
    getAnimations:{configurable:true,value:()=>[]},
    animate:{configurable:true,value:vi.fn(()=>({finished:Promise.resolve(),cancel:vi.fn()}))},
  })
})
afterEach(()=>{cleanup();vi.restoreAllMocks();vi.unstubAllGlobals();delete (HTMLElement.prototype as Partial<HTMLElement>).setPointerCapture;delete (HTMLElement.prototype as Partial<HTMLElement>).getAnimations;delete (HTMLElement.prototype as Partial<HTMLElement>).animate})
function paint(){act(()=>{const pending=[...frames.values()];frames.clear();pending.forEach(f=>f(performance.now()))})}
function pointer(target:Element,type:string,x:number,y=300,at=10,id=1,isPrimary=true){
 const e=new MouseEvent(type,{bubbles:true,cancelable:true,composed:true,clientX:x,clientY:y})
 Object.defineProperties(e,{pointerType:{value:'touch'},pointerId:{value:id},isPrimary:{value:isPrimary},timeStamp:{value:at}})
 fireEvent(target,e);return e
}
function InkBody(){
 const host=useRef<HTMLDivElement>(null)
 useLayoutEffect(()=>{
  const shadow=host.current!.attachShadow({mode:'open'})
  const section=document.createElement('section');section.className='sheet wide';section.innerHTML='<div class="thread"><div class="history"><div class="paper" data-message>message</div><pre>code</pre><div data-scroll style="overflow-x:auto">wide</div></div><textarea></textarea></div>'
  shadow.append(section)
  Object.defineProperties(shadow.querySelector('[data-scroll]')!,{clientWidth:{value:100},scrollWidth:{value:250}})
 },[])
 return <div id="ink-studio-outlet"><div id="ink-dialog-layer" ref={host}/></div>
}
function setup(initial:'assistant'|'editor'='editor',opts:{full?:boolean;width?:number;settings?:boolean;edge?:boolean}={}){
 const width=opts.width??400
 const owner='owner-'+ ++ownerSequence
 const commits=vi.fn()
 function Studio(){
  useLayoutEffect(()=>{commits()})
  const [view,setView]=useState<'assistant'|'editor'>(initial)
  const [full,setFull]=useState(!!opts.full)
  const [drawer,setDrawer]=useState(false)
  const nav=usePocketNavigation({owner,view,select:setView,ink:{full,open:()=>setFull(true),leave:()=>setFull(false),unread:0},drawer,menu:setDrawer,settings:!!opts.settings})
  const primary=useStudioMobileSwipe(nav.swipePanes,view,drawer,setDrawer,setView,{enabled:nav.adjacentEnabled,page:nav.active,blocked:nav.adjacentBlocked,change:nav.change})
  const drag=useMoreDrag(['chapter','cover'],owner,nav.active==='tools')
  return <div ref={primary.workspace} className="studio-workspace" data-pocket-adjacent={nav.adjacentEnabled||undefined} data-testid="outer" data-active={nav.active} data-drawer={drawer} data-adjacent={nav.adjacentEnabled} {...(nav.adjacentEnabled?primary.handlers:{})}>
   {(['assistant','editor','ink','tools'] as const).map(key=><button key={key} data-testid={'tap-'+key} onClick={()=>nav.change(key)}/>)}
   {(full||nav.adjacentEnabled)&&<InkBody/>}
   {(nav.adjacentEnabled||!full&&nav.route==="tools")&&<section className="ink-tools" data-mode="tools" data-phase={nav.active==="tools"?"open":"parked"}><div className="ink-browser" data-testid="more"><div className="ink-grid" ref={drag.grid} onClickCapture={drag.captureClick}>{drag.order.map(key=><button key={key} data-tile={key}>{key}</button>)}</div><input/></div></section>}
   <div ref={primary.root} className="studio-mobile-motion" data-mobile-page={view} {...(!nav.adjacentEnabled?primary.handlers:{})}>
    <div ref={nav.content} className="studio-mobile-motion-main"><div className="studio-mobile-tab-pages"><div className="studio-mobile-tab-page" data-page="assistant" data-testid="agent"><div data-studio-ignore-swipe>deck</div></div><div className="studio-mobile-tab-page" data-page="editor" data-testid="editor"><textarea/></div></div></div>
    <div className="studio-mobile-push-navigation" data-state={drawer?"open":"closed"}><div className="studio-mobile-drawer" id="studio-mobile-navigation" role="dialog" data-quick="yes">sidebar</div></div>
   </div>
  </div>
 }
 render(<MemoryRouter><Studio/></MemoryRouter>)
 const outer=screen.getByTestId('outer'),primary=outer.querySelector<HTMLElement>('.studio-mobile-motion')!
 const bounds={left:0,right:width,width,top:0,bottom:850,height:850,x:0,y:0,toJSON:()=>({})}
 Object.assign(outer,{getBoundingClientRect:()=>bounds});Object.assign(primary,{getBoundingClientRect:()=>bounds})
 Object.defineProperty(primary.querySelector('.studio-mobile-tab-pages'),'clientWidth',{value:width})
 return {commits,outer,active:()=>outer.dataset.active,drawer:()=>outer.dataset.drawer,ink:()=>outer.querySelector<HTMLElement>('#ink-dialog-layer')!.shadowRoot!,more:()=>screen.getByTestId('more'),editor:()=>screen.getByTestId('editor')}
}
function swipe(target:Element,dir:-1|1,width=400){const start=dir===1?width*.35:width*.8,end=dir===1?width*.96:width*.2;pointer(target,'pointerdown',start,300,10);pointer(target,'pointermove',end,300,115);paint();pointer(target,'pointerup',end,300,240);paint();paint()}

it.each(['release','cancel'] as const)('retains a held tile through a non-cancelable WebView move until %s',finish=>{
 const h=setup('editor',{full:true})
 fireEvent.click(screen.getByTestId('tap-tools'))
 const grid=h.more().querySelector('.ink-grid')!
 const [card,next]=grid.querySelectorAll('button')
 Object.defineProperty(next,'offsetLeft',{value:160})
 vi.useFakeTimers({toFake:['setTimeout','clearTimeout']})
 try {
  pointer(card,'pointerdown',125)
  fireEvent.touchStart(card,{touches:[{identifier:5,clientX:125,clientY:300}]})
  act(()=>vi.advanceTimersByTime(425))
  expect(card.dataset.held).toBe('true')
  pointer(card,'pointermove',285,300,450)
  fireEvent.touchMove(card,{cancelable:false,touches:[{identifier:5,clientX:285,clientY:300}]})
  paint()
  expect(card.dataset.held).toBe('true')
  expect(card.style.order).toBe('1')
  if(finish==='cancel')fireEvent.touchCancel(card)
  else fireEvent.touchEnd(card,{touches:[]})
  expect(grid.firstElementChild).toBe(finish==='release'?next:card)
  expect(grid.hasAttribute('data-sorting')).toBe(false)
  expect(h.active()).toBe('tools')
 }finally{vi.useRealTimers()}
})
it('preserves Agent ↔ writing and navigates every next/previous pocket destination in physical order',()=>{
 const h=setup('assistant');swipe(screen.getByTestId('agent'),-1);expect(h.active()).toBe('editor')
 swipe(h.editor(),-1);expect(h.active()).toBe('ink')
 swipe(h.ink().querySelector('[data-message]')!,-1);expect(h.active()).toBe('tools')
 swipe(h.more(),1);expect(h.active()).toBe('ink')
 swipe(h.ink().querySelector('[data-message]')!,1);expect(h.active()).toBe('editor')
 swipe(h.editor(),1);expect(h.active()).toBe('assistant');expect(h.drawer()).toBe('false')
})
it('keeps the painted deck opaque through all six swipe commits, including tools cleanup',()=>{
 const h=setup('assistant')
 swipe(screen.getByTestId('agent'),-1)
 swipe(h.editor(),-1)
 swipe(h.ink().querySelector('[data-message]')!,-1)
 swipe(h.more(),1)
 swipe(h.ink().querySelector('[data-message]')!,1)
 swipe(h.editor(),1)
 expect(h.active()).toBe('assistant')
 expect(HTMLElement.prototype.animate).not.toHaveBeenCalled()
})
it('uses the original short tap animations even immediately after a swipe',()=>{
 const h=setup('editor')
 swipe(h.editor(),-1)
 fireEvent.click(screen.getByTestId('tap-tools'))
 expect(h.outer.dataset.swipeMoving).toBeUndefined()
 expect(h.outer.hasAttribute('data-pocket-tap')).toBe(true)
 expect(h.more().animate).toHaveBeenLastCalledWith([expect.objectContaining({opacity:.72}),expect.objectContaining({opacity:1})],expect.objectContaining({id:'pocket',duration:155}))
 fireEvent.click(screen.getByTestId('tap-ink'))
 const entrance=vi.mocked(HTMLElement.prototype.animate).mock.results.at(-1)
 if(entrance?.type!=='return')throw new Error('Expected the Ink entrance animation')
 const cancel=entrance.value.cancel,other=vi.fn()
 vi.spyOn(h.outer.querySelector<HTMLElement>('#ink-studio-outlet')!,'getAnimations').mockReturnValue([{id:'pocket',cancel},{id:'other',cancel:other}] as Animation[])
 fireEvent.click(screen.getByTestId('tap-assistant'))
 expect(cancel).toHaveBeenCalledOnce()
 expect(other).not.toHaveBeenCalled()
 paint();paint()
 expect(h.outer.hasAttribute('data-pocket-tap')).toBe(false)
 expect(HTMLElement.prototype.animate).toHaveBeenCalledTimes(3)
 expect(HTMLElement.prototype.animate).toHaveBeenLastCalledWith([expect.objectContaining({opacity:.12}),expect.objectContaining({opacity:1})],expect.objectContaining({id:'pocket',duration:85}))
 expect(h.active()).toBe('assistant')
})
it('does not let an earlier queued release override a newer tab tap',()=>{
 const h=setup('editor')
 pointer(h.editor(),'pointerdown',320);pointer(h.editor(),'pointermove',110,300,100);paint()
 pointer(h.editor(),'pointerup',110,300,220)
 fireEvent.click(screen.getByTestId('tap-tools'))
 paint();paint()
 expect(h.active()).toBe('tools')
 expect(h.outer.dataset.swipeDestination).toBeUndefined()
})
it.each([320,820])('uses the same original push drawer quarter for all eligible pages and follows phone/tablet portrait width %s',width=>{
 vi.stubGlobal('innerWidth',width);vi.stubGlobal('screen',{width,height:width===820?1180:800,orientation:{type:'portrait-primary'}})
 const h=setup('editor',{width})
 swipe(h.editor(),-1,width);expect(h.active()).toBe('ink')
 const message=h.ink().querySelector('[data-message]')!
 pointer(message,"pointerdown",width*.22,300,10);pointer(message,"pointermove",width*.93,300,115);paint();expect(h.outer.dataset.swipeDragging).toBe("drawer");pointer(message,"pointerup",width*.93,300,240);paint();paint();expect(h.drawer()).toBe("true")
 const panel=h.outer.querySelector("#studio-mobile-navigation")!;pointer(panel,"pointerdown",width*.7,300,10);pointer(panel,"pointermove",20,300,115);paint();pointer(panel,"pointerup",20,300,240);paint();paint();expect(h.drawer()).toBe("false")
 swipe(message,-1,width);expect(h.active()).toBe('tools')
 const more=h.more();pointer(more,"pointerdown",width*.22,300,10);pointer(more,"pointermove",width*.93,300,115);paint();pointer(more,"pointerup",width*.93,300,240);paint();paint();expect(h.drawer()).toBe("true")
})
it('leaves vertical drags, focused editors, horizontal scrollers, selection, overlays, cancel and long presses alone',()=>{
 const h=setup('editor');const editor=h.editor(),textarea=editor.querySelector('textarea')!
 act(()=>textarea.focus());swipe(editor,-1);expect(h.active()).toBe('editor');act(()=>textarea.blur())
 pointer(editor,'pointerdown',300,300,10);pointer(editor,'pointermove',280,420,50);pointer(editor,'pointerup',100,420,200);expect(h.active()).toBe('editor')
 pointer(editor,'pointerdown',300,300,10);pointer(editor,'pointermove',200,300,50);pointer(editor,'pointercancel',200,300,60);expect(h.active()).toBe('editor')
 swipe(editor,-1);expect(h.active()).toBe('ink')
 const shadow=h.ink(),message=shadow.querySelector('[data-message]')!
 swipe(shadow.querySelector('textarea')!,-1);swipe(shadow.querySelector('pre')!,-1);swipe(shadow.querySelector('[data-scroll]')!,-1);expect(h.active()).toBe('ink')
 const sheet=shadow.querySelector('.sheet')!;sheet.classList.add('split');swipe(message,-1);expect(h.active()).toBe('ink');sheet.classList.remove('split')
 vi.spyOn(window,'getSelection').mockReturnValue({isCollapsed:false} as Selection);swipe(message,-1);expect(h.active()).toBe('ink');vi.restoreAllMocks()
 // Restore Android marker after the selection spy is removed.
 vi.spyOn(navigator,'userAgent','get').mockReturnValue('Mozilla/5.0 (Linux; Android 16) ChevoinkApp/1.0.22')
 swipe(message,-1);expect(h.active()).toBe('tools')
 const grid=h.more().querySelector('.ink-grid')!;const card=grid.querySelector('button')!;pointer(card,'pointerdown',100,300,10);grid.setAttribute('data-sorting','true');pointer(card,'pointermove',300,300,500);pointer(card,'pointerup',300,300,600);expect(h.active()).toBe('tools')
})
it.each([true, false])('keeps all four panes connected on an unfolded landscape window (app=%s)', app=>{
 native=app
 vi.stubGlobal('innerWidth',890)
 vi.stubGlobal('screen',{width:890,height:626,orientation:{type:'landscape-primary'}})
 const h=setup('editor',{width:890})
 expect(h.outer.dataset.adjacent).toBe('true')
 swipe(h.editor(),-1,890)
 expect(h.active()).toBe('ink')
 swipe(h.ink().querySelector('.paper')!,-1,890)
 expect(h.active()).toBe('tools')
 swipe(h.more(),1,890)
 expect(h.active()).toBe('ink')
 swipe(h.ink().querySelector('.paper')!,1,890)
 expect(h.active()).toBe('editor')
})
it.each(['web','tablet-landscape','desktop'])('does not install adjacent gestures for %s',mode=>{
 native=mode==='tablet-landscape'
 vi.stubGlobal('innerWidth',mode==='web'?390:1180)
 if(mode!=='web')vi.stubGlobal('screen',{width:1180,height:820,orientation:{type:'landscape-primary'}})
 const h=setup('editor');expect(h.outer.dataset.adjacent).toBe('false');swipe(h.editor(),-1);expect(h.active()).not.toBe('ink')
})
it('moves both actual adjacent surfaces one pixel per finger pixel and returns on cancellation',()=>{
 const h=setup('editor'),editor=h.editor(),main=h.outer.querySelector<HTMLElement>('.studio-mobile-motion-main')!,ink=h.outer.querySelector<HTMLElement>('#ink-studio-outlet')!
 pointer(editor,'pointerdown',320,300,10);pointer(editor,'pointermove',220,300,100);paint()
 expect(main.style.transform).toBe('translate3d(-100px, 0px, 0)')
 expect(ink.style.transform).toBe('translate3d(300px, 0px, 0)')
 pointer(editor,'pointercancel',220,300,105);expect(main.style.transform).toBe('');expect(ink.style.transform).toBe('');expect(h.active()).toBe('editor')
})
it('aligns both sides of the writing pane to device pixels without changing the physical release threshold',()=>{
 vi.stubGlobal('devicePixelRatio',2.5)
 const h=setup('assistant'),agent=screen.getByTestId('agent'),editor=h.editor()
 pointer(agent,'pointerdown',300);pointer(agent,'pointermove',199,300,400);paint()
 const x=(el:HTMLElement)=>parseFloat(el.style.transform.slice('translate3d('.length))
 expect(Number.isInteger(x(editor)*2.5)).toBe(true)
 expect(x(editor)-x(agent)).toBeCloseTo(400)
 pointer(agent,'pointerup',172.1,300,520);paint();paint()
 expect(h.active()).toBe('assistant')
 swipe(agent,-1)
 pointer(editor,'pointerdown',300);pointer(editor,'pointermove',199,300,400);paint()
 const main=h.outer.querySelector<HTMLElement>('.studio-mobile-motion-main')!,ink=h.outer.querySelector<HTMLElement>('#ink-studio-outlet')!
 expect(Number.isInteger(x(main)*2.5)).toBe(true)
 expect(x(ink)-x(main)).toBeCloseTo(400)
 expect(h.more().parentElement!.style.transform).toBe('')
})
it('moves only Ink and More without querying animation lists or committing the workspace twice',()=>{
 const h=setup('assistant',{full:true})
 const lists=vi.spyOn(HTMLElement.prototype,'getAnimations')
 const message=h.ink().querySelector('[data-message]')!
 pointer(message,'pointerdown',300);pointer(message,'pointermove',100,300,400);paint()
 expect(h.outer.dataset.swipeMoving).toBe('tools')
 expect(h.outer.querySelector<HTMLElement>('.studio-mobile-motion')!.dataset.swipeMoving).toBe('tools')
 expect(h.outer.querySelector<HTMLElement>('.studio-mobile-motion-main')!.style.transform).toBe('')
 expect(h.more().parentElement!.style.transform).toBe('translate3d(200px, 0px, 0)')
 expect(lists).not.toHaveBeenCalled()
 h.commits.mockClear()
 pointer(message,'pointerup',100,300,520);paint();paint()
 expect(h.active()).toBe('tools')
 expect(h.commits).toHaveBeenCalledTimes(1)
 fireEvent.click(screen.getByTestId('tap-assistant'))
 expect(h.active()).toBe('assistant')
 expect(h.outer.dataset.swipeMoving).toBeUndefined()
})
it('activates the already mounted tools in one commit and enters Ink without a forced animation lookup',()=>{
 const h=setup('assistant',{full:true})
 const lists=vi.spyOn(HTMLElement.prototype,'getAnimations')
 h.commits.mockClear()
 fireEvent.click(screen.getByTestId('tap-tools'))
 expect(h.commits).toHaveBeenCalledTimes(1)
 fireEvent.click(screen.getByTestId('tap-ink'))
 expect(h.active()).toBe('ink')
 expect(lists).not.toHaveBeenCalled()
})
it('uses the real Android pointerup coordinate when the final motion sample was coalesced',()=>{
 const h=setup('editor'),editor=h.editor()
 pointer(editor,'pointerdown',324,300,10);pointer(editor,'pointermove',209,300,380);paint()
 expect(h.active()).toBe('editor')
 pointer(editor,'pointerup',66,300,405);paint();paint();expect(h.active()).toBe('ink')
 const message=h.ink().querySelector('[data-message]')!
 pointer(message,'pointerdown',324,300,10);pointer(message,'pointermove',209,300,380);paint()
 pointer(message,'pointerup',66,300,405);paint();paint();expect(h.active()).toBe('tools')
})
it('keeps the original 768px body release distance within a complete 820px tablet page',()=>{
 vi.stubGlobal('innerWidth',820);vi.stubGlobal('screen',{width:820,height:1180,orientation:{type:'portrait-primary'}})
 const h=setup('assistant',{width:820}),editor=h.editor()
 editor.setAttribute('data-studio-tab-body','');Object.defineProperty(editor,'clientWidth',{value:768})
 const agent=screen.getByTestId('agent')
 pointer(agent,'pointerdown',680,300,10);pointer(agent,'pointermove',428,300,400);paint()
 expect(editor.style.transform).toBe('translate3d(568px, 0px, 0)')
 pointer(agent,'pointerup',428,300,550);paint();paint();expect(h.active()).toBe('editor')
 pointer(editor,'pointerdown',680,300,10);pointer(editor,'pointermove',428,300,400);paint()
 pointer(editor,'pointerup',428,300,550);paint();paint();expect(h.active()).toBe('ink')
})
