import {useLayoutEffect,useState,useEffect,useRef,type ReactNode} from 'react'
import {BookOpen,Paperclip,Globe2,Image,Smile,PenLine,BookMarked,Wrench,Bot,Target,ChevronLeft,Library,Settings2,FileText,Layers,NotebookPen,Sparkles,Check,Search,X,type LucideIcon} from 'lucide-react'
import {studioInert,useStudioPresence} from './components/use-studio-presence'
import {fetchContextOptions} from './agent/agentApi'
import type {ContextRefPage} from '../../../shared/contracts/context-refs'
import type {ContextComposer} from './use-context-composer'

type Row = {label:string; icon:LucideIcon; hint?:string; disabled?:boolean; action:()=>void; group?:string; color?:string;alias?:string}
type Props = {
  control:ContextComposer; novelId?:string; composing:boolean; ink?:boolean; busy?:boolean
  emojis?:()=>Promise<string[][]>;renderEmoji?:(face:string)=>ReactNode;file:()=>void; image:()=>void; goal?:()=>void
  blockWeb?:boolean; blockSubagent?:boolean; imageFull?:boolean; fileFull?:boolean
}

export function ContextPalette(props:Props){
  // Keep one surface through an interrupted close. A new conversation gets
  // a new instance so previous results never linger across account changes.
  const {rendered,phase}=useStudioPresence(props.control.menu||props.control.confirm?props:null,180)
  return rendered?<PaletteBody {...rendered} closing={phase==='closing'}/>:null
}

function PaletteBody(props:Props & {closing:boolean}){
  const {closing}=props
  const {control:c,ink,novelId,composing}=props
  const {menu,query,panel,confirm}=c
  const keyboard=useRef(false)
  const [symbols,list]=useState<string[][]>([])
  const [index,select]=useState(0)
  const [retry,refresh]=useState(0)
  const [page,move]=useState(1)
  const [result,setResult]=useState<(ContextRefPage&{key:string})|null>(null)
  const [failed,fail]=useState('')
  const section=menu?.section??''
  const [book,setBook]=useState<string>()
  const [conflict,setConflict]=useState('')
  const [search,change]=useState('')
  const [ime,compose]=useState(false)
  const leaving=useRef(false)
  useLayoutEffect(()=>{
    if(leaving.current&&!closing){
      change('');compose(false);setResult(null);setBook(undefined);fail('');setConflict('')
    }
    leaving.current=closing
  },[closing])
  const keyword=(section?search:query).trim().toLowerCase().slice(0,100)
  const owner=novelId||book
  const chooseBook=!owner&&['book','skill','style','subagent'].includes(section)
  const category=chooseBook?'novel':section
  const groupSearch=category==='book'&&!!keyword
  const emoji=section==='emoji'
  const remote=!emoji&&(groupSearch||category!=='book'&&(!!category||!!keyword))
  const pending=ime||composing
  const part=(next:string)=>{change('');compose(false);c.setSection(next)}
  const back=()=>{
    if(['chapter','catalog','plan','memory'].includes(section))part('book')
    else{setBook(undefined);part('')}
  }
  const key=JSON.stringify([category,owner,keyword,page,ink])
  const load=props.emojis
  useEffect(()=>{
    if(closing||!emoji||!load||symbols.length)return
    let live=true
    void load().then(items=>{if(live)list(items)}).catch(()=>{if(live)fail(key)})
    return ()=>{live=false}
  },[closing,emoji,load,symbols.length,key,retry])
  useLayoutEffect(()=>{
    select(0);move(1)
  },[section,keyword])
  const positioned=useRef(false)
  useLayoutEffect(()=>{
    keyboard.current=false
    if(positioned.current&&panel.current)panel.current.scrollTop=0
    positioned.current=true
  },[section,keyword,page,panel])
  useEffect(()=>{
    if(closing||!remote||pending||confirm)return
    const abort=new AbortController()
    const timer=setTimeout(()=>{
      fail('');setConflict('')
      const fetchPage=(kind:string)=>fetchContextOptions(kind,owner,keyword,page,abort.signal,!!ink)
      const request=groupSearch?Promise.all(['chapter','catalog','plan','memory'].map(fetchPage)).then(pages=>({
        items:pages.flatMap(p=>p.items),hasMore:pages.some(p=>p.hasMore)
      })):fetchPage(category)
      void request.then(data=>{
        if(!abort.signal.aborted)setResult({...data,key})
      }).catch(error=>{
        if(abort.signal.aborted)return
        if(error?.code==='CONTEXT_STYLE_CONFLICT')setConflict(key)
        else fail(key)
      })
    },keyword?220:0)
    return ()=>{clearTimeout(timer);abort.abort()}
  },[closing,key,category,owner,keyword,remote,pending,page,retry,ink,confirm,groupSearch])

  const web=c.kinds.includes('web')
  const helper=c.kinds.includes('subagent')
  const conflictHint='联网思考和指定子 Agent 不能同时使用'
  const root:Row[]=[
    {label:'上传图片',icon:Image,hint:ink?'图片或改图参考':'PNG、JPG、WebP',alias:'image photo',disabled:props.imageFull,action:()=>c.action(props.image)},
    {label:'上传文件',icon:Paperclip,hint:ink?'文本或创作原件':'文档、资料和压缩包',alias:'file upload',disabled:props.fileFull,action:()=>c.action(props.file)},
    {label:'联网思考',icon:Globe2,color:'#398fe8',hint:helper?conflictHint:'发送前核对公开检索词',alias:'web search 联网查证',disabled:helper||props.blockWeb,action:()=>c.insert({kind:'web',id:'web',name:'联网思考'})},
  ]
  if(props.goal)root.push({label:'目标',icon:Target,action:()=>c.action(props.goal!)})
  const option=(label:string,icon:LucideIcon,id:string,hint:string,group:string,alias='',disabled=false):Row=>({
    label,icon,hint,group,alias,disabled,action:()=>part(id)
  })
  if(ink)root.splice(2,0,option('添加表情',Smile,'emoji','选择表情插入消息','添加'))
  const books=[
    option('章节',FileText,'chapter','选择章节','作品内容'),
    option('目录',Layers,'catalog','选择作品目录','作品内容'),
    option('计划',NotebookPen,'plan','选择创作计划','作品内容'),
    option('记忆',BookMarked,'memory','选择记忆卡片','作品内容')
  ]
  root.push(option('引用作品内容',BookOpen,'book','目录、计划、章节和记忆','引用','chapter reference'))
  root.push(option('我的作品',Library,'novel','引用账号中的作品','引用'),
    option('其他站内作品',BookMarked,'published','选择已公开作品','引用'))

  root.push({...option('技能',Wrench,'skill','指定本轮使用的技能','创作','skill'),color:'#2fa78c'},
    {...option('文笔',PenLine,'style','本轮最多选择一个','创作','style'),color:'#a384ee'})
  root.push(option('指定子 Agent',Bot,'subagent',web?conflictHint:'为本轮指定协作助手','创作','agent @',web||props.blockSubagent))
  if(ink)root.push(option('工具',Sparkles,'tool','查看可用能力','创作'))
  for(const kind of ['create_skill','create_style'] as const){
    const skill=kind==='create_skill'
    const name=skill?'创建技能':'创建文笔'
    root.push({label:name,group:'创建',icon:skill?Wrench:PenLine,color:skill?'#2fa78c':'#a384ee',
      hint:skill?'描述需要的能力':'描述想要的写作风格',
      action:()=>c.insert({kind,id:kind,name,novelId})})
  }
  let entries=(section==='book'?books:root).filter(r=>[r.label,r.alias,r.hint].some(t=>t?.toLowerCase().includes(keyword)))
  let notice=''
  if(emoji){
    const filtered=symbols.filter(([glyph,name,keywords])=>!keyword||[glyph,name,keywords].some(x=>x.toLowerCase().includes(keyword)))
    entries=filtered.slice((page-1)*96,page*96).map(([glyph,name])=>({
      label:glyph,icon:Smile,hint:name,action:()=>c.emoji(glyph)
    }))
    if(!entries.length)notice=symbols.length?'没有匹配的表情':failed===key?'表情暂时无法加载':'正在加载…'
    if(page>1)entries.push({label:'上一页',icon:ChevronLeft,action:()=>{move(page-1);select(0)}})
    if(filtered.length>page*96)entries.push({label:'下一页',icon:Layers,action:()=>{move(page+1);select(0)}})
  }else if(remote){
    const data=!pending&&result?.key===key?result:null
    const matches=(data?.items??[]).map((item):Row=>({
      label:(item.kind==='subagent'?'@':'')+item.name,hint:web&&item.kind==='subagent'?conflictHint:item.description,
      group:chooseBook?'先选择所属作品':section?'选择引用':'匹配内容',
      icon:item.kind==='subagent'?Bot:item.kind==='style'?PenLine:item.kind==='skill'?Wrench:BookOpen,
      disabled:item.kind==='subagent'&&(web||props.blockSubagent),
      action:()=>{
        if(chooseBook){setBook(item.id);part(section);move(1);return}
        c.insert(item)
      }
    }))
    entries=section&&!groupSearch?matches:[...entries,...matches]
    if(conflict===key)notice='已有启用的文笔，请先在文笔库中停用后再选择。'
    else if(failed===key)entries.push({label:'加载失败，重试',icon:Settings2,action:()=>refresh(v=>v+1)})
    else if(!entries.length)notice=data?'没有匹配的内容':composing?'正在输入…':'正在加载…'
    if(page>1)entries.push({label:'上一页',icon:ChevronLeft,action:()=>{move(page-1);select(0)}})
    if(data?.hasMore)entries.push({label:'下一页',icon:Layers,action:()=>{move(page+1);select(0)}})
  }else if(!entries.length)notice='没有匹配的内容'
  if(confirm)entries=[{label:'确认公开检索并发送',icon:Check,action:c.approve},{label:'取消',icon:ChevronLeft,action:c.close}]
  const enabled=entries.filter(row=>!row.disabled)
  const selected=enabled[index%Math.max(enabled.length,1)]
  useLayoutEffect(()=>{
    const node=panel.current
    if(!node||closing)return
    const moveKey=(event:Event)=>{
      const k=(event as CustomEvent<string>).detail
      if(k==='Enter'){if(!pending)selected?.action();return}
      keyboard.current=enabled.length>1
      if(enabled.length)select(v=>(v+(k==='ArrowDown'?1:-1)+enabled.length)%enabled.length)
    }
    node.addEventListener('composer-key',moveKey)
    const active=node.querySelector<HTMLElement>('[data-highlight]')
    if(active&&keyboard.current){
      keyboard.current=false
      const top=active.offsetTop-node.scrollTop
      const sticky=node.querySelector<HTMLElement>('.context-search')?.offsetHeight??0
      if(top<sticky)node.scrollTop+=top-sticky
      else if(top+active.offsetHeight>node.clientHeight)node.scrollTop+=top+active.offsetHeight-node.clientHeight
    }
    return ()=>node.removeEventListener('composer-key',moveKey)
  })
  useLayoutEffect(()=>{
    const node=panel.current
    const anchor=node?.parentElement
    if(!node||!anchor)return
    const layout=()=>{
      const rect=anchor.getBoundingClientRect()
      const top=Math.max(window.visualViewport?.offsetTop||0,anchor.closest('.sheet,[data-agent-body]')?.getBoundingClientRect().top??0)
      node.style.maxHeight=Math.max(60,Math.min(420,rect.top-top-12))+'px'
    }
    const ro=typeof ResizeObserver==='undefined'?null:new ResizeObserver(layout)
    // ResizeObserver delivers its initial size before paint. Avoid flushing
    // the entire menu layout synchronously in the click handler as well.
    if(ro)ro.observe(anchor)
    else layout()
    window.visualViewport?.addEventListener('resize',layout)
    return ()=>{ro?.disconnect();window.visualViewport?.removeEventListener('resize',layout)}
  },[panel])
  const labels:Record<string,string>={book:'作品内容',novel:'我的作品',published:'其他站内作品',skill:'技能',style:'文笔',subagent:'子 Agent',tool:'工具',emoji:'表情',chapter:'章节',catalog:'目录',plan:'计划',memory:'记忆'}
  const placeholder='搜索'+(chooseBook?'所属作品':labels[section])
  return <div className="composer-palette overflow-y-auto" ref={panel} {...studioInert(closing)} data-leaving={closing||undefined} role="region" aria-label={confirm?'公开检索确认':'添加菜单'} onMouseDown={e=>{if(!(e.target instanceof HTMLInputElement))e.preventDefault()}}>
    {section&&<div className="context-search">
      <button type="button" aria-label="返回上级" onClick={back}><ChevronLeft/></button>
      <label><Search aria-hidden/>
        <input type="search" autoComplete="off" enterKeyHint="search" maxLength={100}
          value={search} aria-label={placeholder} placeholder={placeholder}
          onCompositionStart={()=>compose(true)} onCompositionEnd={()=>compose(false)}
          onChange={e=>change(e.currentTarget.value)}
          onKeyDown={e=>{
            e.stopPropagation()
            if(pending||e.nativeEvent.isComposing||e.keyCode===229)return
            if(e.key==='Escape'){e.preventDefault();if(search)change('');else back();return}
            if(e.key==='Enter')e.preventDefault()
            if(['Enter','ArrowDown','ArrowUp'].includes(e.key))c.key(e)
          }}/>
        {search&&<button type="button" aria-label="清空搜索" onClick={()=>change('')}><X/></button>}
      </label>
    </div>}
    {confirm&&<p>仅公开检索以下文字</p>}
    {confirm&&<strong>{confirm.question}</strong>}
    {emoji&&<div className="emoji-choices">{entries.map((r,i)=>
      <button key={i} type="button" title={r.hint} aria-label={r.hint??r.label} data-highlight={selected===r||undefined}
        onClick={()=>{if(!pending)r.action()}}>{r.hint&&props.renderEmoji?props.renderEmoji(r.label):r.label}</button>)}</div>}
    {!emoji&&entries.map((r,i)=>{
      const group=r.group??'添加'
      return <div key={i+'-'+r.label}>
        {!confirm&&(!i||group!==(entries[i-1].group??'添加'))&&<p>{group}</p>}
        <button type="button" disabled={r.disabled||props.busy} data-highlight={selected===r||undefined}
          onPointerMove={e=>{if(!r.disabled&&e.pointerType==='mouse')select(enabled.indexOf(r))}}
          onClick={()=>{if(!pending)r.action()}}>
          <r.icon style={{color:r.color}} aria-hidden/><span>{r.label}</span>{r.hint&&<small>{r.hint}</small>}
        </button>
      </div>
    })}
    {notice&&<p role="status">{notice}</p>}
  </div>
}
