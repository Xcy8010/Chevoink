import {useLayoutEffect,useState,useRef,type KeyboardEvent} from 'react'
import type {ContextRefOption} from '../../../shared/contracts/context-refs'
import type {ComposerReference} from './agent/agentStore'
import {atomText,positions,replaceSpan,selectedSpan,restoreSpan,type Span,type ComposerField} from './composer-atoms'
import {contextChip,querySelection,prepareContext,type SearchSelection,type ContextDocument} from './composer-context'

type Snapshot = {doc:ContextDocument;span:Span;search:SearchSelection|null}
type Change = {before:Snapshot;after:Snapshot}
type Menu = {scope:string;initial:Snapshot;section:string;prefix:string;suffix:string}
const same=(a:ContextDocument,b:ContextDocument)=>a.draft===b.draft && a.references.length===b.references.length &&
  a.references.every((r,i)=>r.id===b.references[i].id&&r.offset===b.references[i].offset&&r.text===b.references[i].text&&JSON.stringify(r.context)===JSON.stringify(b.references[i].context)&&JSON.stringify(r.source)===JSON.stringify(b.references[i].source))

export function useContextComposer({scope,doc,getField,write,warn,locked,binding}:{
  scope:string;binding:string;doc:ContextDocument;getField:()=>ComposerField|null
  write:(next:ContextDocument)=>void;warn:(message:string)=>void;locked:boolean
}){
  const [storedMenu,setMenu]=useState<Menu|null>(null)
  const menu=storedMenu?.scope===scope?storedMenu:null
  const [pendingConfirm,setConfirm]=useState<{scope:string;binding:string;question:string;doc:ContextDocument;send:()=>void}|null>(null)
  const confirm=pendingConfirm?.scope===scope&&pendingConfirm.binding===binding?pendingConfirm:null
  const panel=useRef<HTMLDivElement>(null)
  const caret=useRef<Span>()
  const range=useRef<SearchSelection|null>(null)
  const undo=useRef<Change[]>([])
  const redo=useRef<Change[]>([])
  const text=atomText(doc)
  const span=()=>{const input=getField();return input?selectedSpan(input,text.length):{start:text.length,end:text.length}}
  const current=():Snapshot=>({doc,span:span(),search:range.current})
  function close(){setMenu(null);setConfirm(null)}
  function reset(){
    close()
    undo.current=[]
    redo.current=[]
    range.current=null
    caret.current=undefined
  }
  useLayoutEffect(reset,[scope])
  useLayoutEffect(()=>{setConfirm(null)},[binding])
  useLayoutEffect(()=>{
    if(locked)close()
    if(confirm&&!same(confirm.doc,doc))setConfirm(null)
    const field=getField()
    if(caret.current&&field&&!locked){restoreSpan(field,caret.current);caret.current=undefined}
  },[locked,confirm,doc,getField])
  const valid=menu && text.startsWith(menu.prefix)&&text.endsWith(menu.suffix)&&text.length>=menu.prefix.length+menu.suffix.length
  const edited=menu&&!same(menu.initial.doc,doc)
  const query=menu&&valid&&edited?text.slice(menu.prefix.length,text.length-menu.suffix.length):''
  useLayoutEffect(()=>{
    if(menu&&(!valid||edited&&menu.section==='emoji')) setMenu(null)
  },[menu,valid,edited])
  useLayoutEffect(()=>{
    if(!menu&&!confirm)return
    const outside=(event:PointerEvent)=>{
      if(event.composedPath().some(n=>n===panel.current||n===getField()||n instanceof HTMLElement&&n.hasAttribute('data-context-trigger')))return
      close()
    }
    document.addEventListener('pointerdown',outside,true)
    return ()=>document.removeEventListener('pointerdown',outside,true)
  })
  function open(selection=span(),section=''){
    if(locked)return
    setConfirm(null)
    const field=getField()
    if(field)restoreSpan(field,selection)
    setMenu({scope,initial:{...current(),span:selection},prefix:text.slice(0,selection.start),suffix:text.slice(selection.end),section})
  }
  function apply(next:Snapshot){
    close()
    caret.current=next.span
    range.current=next.search
    write(next.doc)
  }
  function commit(before:Snapshot,after:Snapshot){
    undo.current=[...undo.current.slice(-19),{before,after}]
    redo.current=[]
    apply(after)
  }
  function setSection(section:string){
    if(!menu)return
    if(!section)caret.current=menu.initial.span
    if(edited) {
      write(menu.initial.doc)
    }
    setMenu({...menu,section})
  }
  useLayoutEffect(()=>{
    if(menu?.section)panel.current?.querySelector<HTMLInputElement>('.context-search input')?.focus({preventScroll:true})
  },[menu?.section])
  function action(run:()=>void){
    if(menu&&edited){caret.current=menu.initial.span;write(menu.initial.doc)}
    close()
    run()
  }
  function insert(option:ContextRefOption|ComposerReference,selection?:Span){
    if(locked||menu&&!valid)return
    const before=selection?{...current(),span:selection}:menu?.initial??current()
    const ref='offset' in option?option:contextChip(option)
    const kind=ref.context?.kind
    const items=before.doc.references.filter(r=>r.context)
    if(items.some(r=>(kind==='web'&&r.context?.kind==='subagent')||(kind==='subagent'&&r.context?.kind==='web')))
      return warn('联网思考和指定子 Agent 不能同时使用，请先移除另一项。')
    if(items.some(r=>r.id===ref.id))return warn('这项引用已经在输入框中。')
    if(items.length>=12)return warn('每次最多添加 12 项引用。')
    if(kind==='skill'&&items.filter(r=>r.context?.kind==='skill').length>=3)return warn('最多指定 3 个技能。')
    if((kind==='style'||kind==='subagent'||kind==='web')&&items.some(r=>r.context?.kind===kind))
      return warn('请先移除已选的同类引用。')
    const web=kind==='web'
    const replace=web?{start:before.span.start,end:before.span.start}:before.span
    const {draft,references,caret:position}=replaceSpan(before.doc,replace,ref)
    const search=web?querySelection(before.doc,before.span):before.search
    commit(before,{doc:{draft,references},span:{start:position,end:position},search})
  }
  function emoji(glyph:string){
    if(!menu||!valid||locked)return
    const before=menu.initial
    const {draft,references,caret:at}=replaceSpan(before.doc,before.span,glyph)
    if(draft.length>4000)return warn('消息不能超过 4000 字。')
    const after={doc:{draft,references},span:{start:at,end:at},search:before.search}
    const raw=atomText(after.doc)
    commit(before,after)
    setMenu({...menu,initial:after,prefix:raw.slice(0,at),suffix:raw.slice(at)})
  }
  function replaceText(text:string,selection:Span){
    const {draft,references,caret:at}=replaceSpan(doc,selection,text)
    commit(current(),{doc:{draft,references},span:{start:at,end:at},search:range.current})
  }
  function command(option:ContextRefOption,selection:Span){
    const before=current()
    const preceding=positions(doc).filter(a=>a.item.offset<=selection.start).length
    const {draft,references,caret:at}=replaceSpan(doc,{start:selection.start+preceding,end:selection.end+preceding},contextChip(option))
    const search={before:draft.slice(0,selection.start),after:draft.slice(selection.start)}
    commit(before,{doc:{draft,references},span:{start:at,end:at},search})
  }
  function remove(id:string){
    const atom=positions(doc).find(a=>a.item.id===id)
    if(!atom)return
    erase({start:atom.at,end:atom.at+1})
  }
  function erase(selection:Span){
    const {draft,references,caret:at}=replaceSpan(doc,selection,'')
    commit(current(),{doc:{draft,references},span:{start:at,end:at},search:range.current})
  }
  function bindSearch(){
    const selection=span()
    if(selection.start===selection.end)return warn('先选中允许公开检索的文字，再点联网思考。')
    const next=querySelection(doc,selection)
    if(!next)return warn('公开检索词中不能包含引用。')
    range.current=next
    warn('已选定公开检索范围，发送时请核对原文。')
  }
  function authorize(send:()=>void){
    const data=prepareContext(doc,range.current)
    if('error' in data){warn(data.error);return false}
    if(!data.question)return true
    setConfirm({scope,binding,question:data.question,doc,send})
    return false
  }
  function approve(){
    if(!confirm||locked||!same(confirm.doc,doc))return
    setConfirm(null)
    confirm.send()
  }
  function key(event:KeyboardEvent){
    if(event.nativeEvent.isComposing||event.keyCode===229)return false
    const {key}=event
    if(menu?.section==='emoji'&&event.currentTarget===getField()&&key==='Enter'){close();return false}
    if(menu||confirm){
      if(key==='Escape'){event.preventDefault();event.stopPropagation();close();return true}
      if(key==='ArrowDown'||key==='ArrowUp'||key==='Enter'&&!event.shiftKey){
        event.preventDefault()
        if(!confirm&&!event.repeat&&!event.ctrlKey&&!event.metaKey)
          panel.current?.dispatchEvent(new CustomEvent('composer-key',{detail:key}))
        return true
      }
    }
    if((event.ctrlKey||event.metaKey)&&!event.altKey&&['z','y'].includes(key.toLowerCase())){
      const back=key.toLowerCase()==='z'&&!event.shiftKey
      const stack=back?undo:redo
      const change=stack.current.at(-1)
      if(!change||!same(doc,back?change.after.doc:change.before.doc))return false
      stack.current.pop()
      const dest=back?redo:undo
      dest.current.push(change)
      event.preventDefault()
      apply(back?change.before:change.after)
      return true
    }
    if(!doc.references.some(r=>!r.excerpt))return false
    if(key!=='Backspace'&&key!=='Delete')return false
    let {start,end}=span()
    if(start===end){if(key==='Backspace')start--;else end++}
    if(!positions(doc).some(a=>a.at>=start&&a.at<end))return false
    event.preventDefault()
    erase({start,end})
    return true
  }
  return {scope,emoji,kinds:doc.references.map(r=>r.context?.kind),open,replaceText,reset,command,menu,query,setSection,close,panel,key,action,insert,remove,bindSearch,authorize,confirm,approve,range,span}
}
export type ContextComposer=ReturnType<typeof useContextComposer>
