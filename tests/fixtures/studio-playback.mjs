import {createServer} from 'node:http'
import {readFile, stat} from 'node:fs/promises'
import {resolve, sep, extname} from 'node:path'
import {fileURLToPath} from 'node:url'
import {randomUUID} from 'node:crypto'
import {studioApi} from './studio-loading-api.mjs'

const host = '127.0.0.1'
const base = fileURLToPath(new URL('../../node_modules/.tmp/fiction-ab-1221/',import.meta.url))
const dist = resolve(base, process.argv[3]==='v2' ? 'studio-static-2' : 'studio-static')
const port = Number(process.argv[2] || '41738')
const origin = 'http://' + host + ':' + port
const types = {'.js':'text/javascript', '.html':'text/html', '.css':'text/css', '.svg':'image/svg+xml', '.png':'image/png', '.webp':'image/webp', '.woff2':'font/woff2', '.ico':'image/x-icon'}
const shell = (await readFile(resolve(dist, 'index.html'),'utf8')).replace('<head>', '<head><script>localStorage.setItem("chevoink-shell",JSON.stringify({state:{themePreference:"dark",theme:"dark",fullscreenPromptSeen:true},version:0}))</script>')
const monitor = await readFile(new URL('./studio-playback.html',import.meta.url))
const send = (res,data)=>{res.setHeader('Content-Type','application/json; charset=utf-8');res.end(JSON.stringify(data))}
const api = (res,data)=>send(res, {success:true,data})
const missing = res=>{res.statusCode=404;send(res,{success:false,error:{code:'READ_ONLY_FIXTURE'}})}
function local(handler, parent) {
  return createServer((req,res)=>{
    if(req.headers.host !== host+':'+req.socket.localPort || req.method!=='GET') return missing(res)
    const self='http://'+req.headers.host
    if(req.headers.origin && req.headers.origin!==self) return missing(res)
    res.setHeader('Cache-Control','no-store')
    res.setHeader('Referrer-Policy','same-origin')
    res.setHeader('Cross-Origin-Resource-Policy','same-origin')
    res.setHeader('Content-Security-Policy',"default-src 'self'; connect-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; worker-src 'self' blob:; font-src 'self' data:; form-action 'none'; base-uri 'none'; "+(parent?"frame-ancestors 'none'; frame-src http://127.0.0.1:*":"frame-ancestors "+origin))
    Promise.resolve(handler(new URL(req.url,self),res)).catch(()=>{if(!res.headersSent) missing(res);else res.end()})
  })
}
function demo() {
  const body = '早上六点，老周把摊子支到了球馆门口。\n\n“明早还练接发？”\n\n“练。”\n\n转盘停了。最后一只锅贴，正好转到老周跟小许中间。\n\n俩人筷子都伸了一半，又都缩了回去。\n\n隔壁桌的教练站起来了。\n\n“这一个你俩要是再让，我可就……”\n\n“我的！”\n\n小许一筷子扎进锅贴里。\n\n“行。”教练坐下了，“明早就这么大声。”'
  const nextPrompt='继续写第二章，两人重新练习接发球。'
  const events=[],startedAt=Date.now(),runId='run-demo',messageId='assistant-demo',chapterId='demo-chapter'
  let seq=0
  const push=(ms,type,fields={})=>events.push({ms,event:{type,runId,ts:new Date(startedAt+ms).toISOString(),seq:type==='tool.delta'?0:++seq,...fields}})
  const tool={callId:'demo-tool',messageId,toolName:'chapter_write'}
  push(120,'run.started',{agent:{type:'orchestrator',title:'测试',model:'demo'},mode:'build',title:'第一章'})
  push(360,'message.start',{role:'assistant',messageId})
  push(660,'execution.progress',{stage:'model',revision:1})
  push(850,'text.final',{messageId,text:'我会从赛后的晚饭写起，把那一分留到饭桌上再说。'})
  for(let i=1;i<=16;i++) push(1600+i*460,'tool.delta',{...tool,previewOnly:'live',draft:{toolName:tool.toolName,kind:'chapter',targetId:chapterId,content:body.slice(0,Math.ceil(body.length*i/16))}})
  push(9700,'tool.call',{...tool,args:{chapterId,content:body},title:'写入正文'})
  push(10000,'tool.result',{...tool,ok:true,summary:'已保存第一章',display:{kind:'chapterDiff',chapterId,chapterTitle:'最后一只锅贴',before:'',after:body,appliedDirectly:true,revision:2}})
  push(11100,'message.start',{messageId:'conclusion',role:'assistant'})
  push(11600,'text.final',{messageId:'conclusion',text:'第一章《最后一只锅贴》已保存。'})
  push(12100,'run.finished',{status:'succeeded',outputSummary:'第一章已保存',artifacts:[],usage:{promptTokens:0,completionTokens:0,totalTokens:0},nextPrompt})
  return {startedAt,runId,chapterId,novelId:'novel-demo',volumeId:'volume-demo',sessionId:'session-demo',chapterTitle:'最后一只锅贴',novelTitle:'双打搭档',sessionTitle:'赛后晚饭',prompt:'写第一章。最后一个球落在两人中间，谁都没接。写他们晚饭时商量明早的训练，轻松点。',events,body,nextPrompt,status:'completed'}
}
const capture={demo:demo()}
const version={}
async function refresh(kind){
  const file=resolve(base,kind==='dry'?'studio-dry.json':'studio.json')
  try{
    const key=(await stat(file)).mtimeMs
    if(key===version[kind])return
    const data=JSON.parse((await readFile(file,'utf8')).replace(/^\uFEFF/,''))
    if(!data.runId || !Array.isArray(data.events))return
    capture[kind]=data
    version[kind]=key
  }catch{/* A running producer can be between writes. */}
}
await Promise.all([refresh('live'),refresh('dry')])
setInterval(()=>{void refresh('live');void refresh('dry')},320).unref()
const endOf=d=>d?.events.at(-1)?.ms??0
const publicEvent=e=>['run.started','text.final','activity.title','tool.call','tool.delta','tool.result','tool.deferred','run.finished','run.paused','error'].includes(e.type)
function details(d,player){
  const list=d.events.filter(item=>item.ms<=player.ms)
  const seen=list.filter(item=>publicEvent(item.event)).at(-1)?.event
  const tools=list.filter(({event:e})=>e.type==='tool.call').map(({event:e,ms})=>{
    const result=list.find(({event:r})=>r.type==='tool.result'&&r.callId===e.callId&&r.messageId===e.messageId)
    return {seq:e.seq,name:e.toolName,title:e.title,ms,done:result?.ms,ok:result?.event.ok}
  })
  return {tools,skills:d.skills?.filter(s=>typeof s==='string')??[],nextPrompt:player.ended?d.nextPrompt:null,
    recoveredFrom:d.reconnectedAfter,hasPreview:d.events.some(({event:e})=>e.type==='tool.delta'&&e.draft?.kind==='chapter'),
    seq:seen?.seq,publicType:seen?.type}
}
function history(player,d){
  const time = new Date(d.startedAt).toISOString()
  const messages=[{id:'initial-user',runId:d.runId,role:'user',createdAt:time,parts:[{type:'text',text:d.prompt}]}]
  if(player.ended){
    for(const {event:e} of d.events){
      if(!e.messageId || !['message.start','text.final','tool.call','tool.result'].includes(e.type))continue
      let msg=messages.find(item=>item.id===e.messageId)
      if(!msg){msg={id:e.messageId,createdAt:e.ts,role:'assistant',runId:d.runId,parts:[]};messages.push(msg)}
      if(e.type==='text.final' && e.text)msg.parts.push({type:'text',text:e.text})
      if(e.type==='tool.call'||e.type==='tool.result'){
        let part=msg.parts.find(p=>p.callId===e.callId)
        if(!part){part={type:'tool-call',toolName:e.toolName,callId:e.callId,args:null,title:e.title||e.toolName,status:'running'};msg.parts.push(part)}
        if(e.type==='tool.result')Object.assign(part,{status:e.ok?'success':'failed',summary:e.summary,display:e.display})
      }
    }
  }
  return {messages,activeRunId:player.ended?null:d.runId,runGoalId:null,observerIndependent:true,activeRunLastSeq:0,activeRunReplayAfterSeq:0,
    ...(player.ended && d.nextPrompt?{nextPrompt:{runId:d.runId,text:d.nextPrompt}}:{}),pagination:{hasMore:false,earliestRunStartedAt:time}}
}
function fixture(player,d,url){
  const path=url.pathname
  const time=new Date(d.startedAt).toISOString()
  const user=studioApi(new URL('/api/users/me',origin)).user
  const body=player.saved?.after??(player.ended?d.body:'')
  const chapter={id:d.chapterId,novelId:d.novelId,volumeId:d.volumeId,title:player.saved?.chapterTitle||d.chapterTitle||'第一章',content:body,
    revision:player.saved?.revision??(body?2:1),wordCount:body?.replace(/\s/g,'').length||0,authorId:user.id,orderIndex:1,orderInVolume:1,status:'draft',visibility:'private',commentCount:0,createdAt:time,updatedAt:time}
  const novel={id:d.novelId,title:d.novelTitle||'创作实测',authorId:user.id,author:user,status:'draft',visibility:'private',tags:[],createdAt:time,updatedAt:time,summary:'',chapterCount:1,wordCount:chapter.wordCount}
  const session={id:d.sessionId,novelId:d.novelId,userId:user.id,title:d.sessionTitle||'章节创作',novelTitle:novel.title,status:'active',pinnedAt:null,lastRunAt:time,hasAgentHistory:true,createdAt:time,updatedAt:time}
  if(path==='/api/users/me')return {...studioApi(url),authoredNovels:[novel]}
  if(path==='/api/credits/summary')return {...studioApi(url),dailyAllowance:1000,dailyRemaining:1000,totalRemaining:1000,models:studioApi(url).models.map(m=>({...m,available:true,label:m.tier==='ultimate'?(d.modelLabel||'极致X旗舰'):m.label}))}
  if(path==='/api/site-content')return {serverNow:time,nextBoundaryAt:null,announcements:[],settings:null,help:{},legal:{terms:null,privacy:null,registrationAvailable:false}}
  if(path==='/api/users/me/interaction-badges')return {interactionsUnseen:0,interactionsSeenAt:null,followersUnseen:0,followersSeenAt:null}
  if(path==='/api/credits/models')return {models:[]}
  if(path==='/api/agent/sessions/run-status')return {statuses:{}}
  if(path==='/api/agent/goal-capabilities'||path.endsWith('/imports/capabilities'))return {enabled:false}
  if(path==='/api/conversations'||path==='/api/users/me/reading-progress'||path==='/api/agent/plans'||path==='/api/site-content/announcements')return {items:[],total:0,page:1,pageSize:30}
  if(path==='/api/agent/sessions')return {items:[session]}
  if(path==='/api/novels/'+d.novelId+'/studio')return {novel,draftChapter:chapter,chapters:[chapter],volumes:[{id:d.volumeId,novelId:d.novelId,orderIndex:1,title:d.volumeTitle||'第一卷'}],coverAssets:[],featureFlags:{dualWorkspace:true}}
  if(path.endsWith('/chapters/'+d.chapterId))return {chapter}
  const root='/api/agent/sessions/'+d.sessionId
  if(path===root+'/messages')return history(player,d)
  if(path===root+'/configuration')return {sessionId:d.sessionId,novelId:d.novelId,title:session.title,revision:1,configuration:{model:{modelTier:'ultimate',reasoningEffort:'high'},creativeFreedom:'balanced'},source:'saved',modelSelectionSource:'explicit'}
  if(path.endsWith('/next-prompt'))return {nextPrompt:player.ended?d.nextPrompt??null:null}
  if(path.endsWith('/questions/pending'))return {question:null}
  if(path.endsWith('/skills'))return {items:[],totalCount:0,enabledCount:0,recentRuns:[]}
  if(path.startsWith(root+'/')||path.endsWith('/queue'))return {items:[]}
  return studioApi(url)
}
function stream(player,d,url,res){
  res.writeHead(200,{'Content-Type':'text/event-stream','X-Accel-Buffering':'no','Cache-Control':'no-store'})
  res.flushHeaders()
  const write=(type,obj,seq=0)=>res.write((seq?'id: '+seq+'\n':'')+'event: '+type+'\ndata: '+JSON.stringify(obj)+'\n\n')
  if(url.searchParams.has('sync'))write('stream.sync',{runId:d.runId,events:[],done:true})
  if(!player.ready){
    player.ready=true
    player.last=performance.now()
  }
  let i=0,after=Number(url.searchParams.get('since')||0),heartbeat=Date.now()
  let prefix='',key=''
  const tick=()=>{
    const file=capture[player.kind]
    if(!file||file.runId!==d.runId||res.destroyed||res.writableEnded)return res.end()
    if(res.writableNeedDrain)return
    while(i<file.events.length && file.events[i].ms<=player.ms) {
      const {event:e}=file.events[i++]
      if(e.type==='agent_wait'){write('agent_wait',{runId:d.runId,reason:e.reason});continue}
      if(e.type==='tool.delta'&&e.draft?.kind==='chapter'&&(!e.seq||e.previewOnly)){
        const id=JSON.stringify([e.messageId,e.callId])
        const next=e.draft.content
        const offset=key===id&&next.startsWith(prefix)?prefix.length:0
        if(next.length>offset)write('chapter.preview',{runId:d.runId,messageId:e.messageId,callId:e.callId,restored:after>0&&!offset,offset,draft:{...e.draft,content:next.slice(offset)}})
        prefix=next;key=id
        continue
      }
      if(e.seq<=after)continue
      if(e.type==='tool.result'&&e.ok&&e.display?.kind==='chapterDiff'&&e.display.chapterId===d.chapterId)player.saved=e.display
      const final=e.type==='run.finished'||e.type==='run.paused'||(e.type==='error'&&!e.recoverable)
      if(final && file.status==='running' && e.type==='run.finished') { i--; break }
      if(final)player.ended=true
      write(e.type,e.type==='run.finished'&&file.nextPrompt?{...e,nextPrompt:file.nextPrompt}:e,e.seq)
      if(final)return res.end()
      if(res.writableNeedDrain)break
    }
    if(Date.now()-heartbeat>=10000){res.write(': ping\n\n');heartbeat=Date.now()}
  }
  const timer=setInterval(tick,32)
  res.on('close',()=>clearInterval(timer))
  tick()
}
const players=new Map()
function stop(player){
  player.server.closeAllConnections()
  player.server.close()
  players.delete(player.id)
}
async function open(kind){
  const d=capture[kind]
  const player={kind,runId:d.runId,id:randomUUID(),ms:0,speed:1,paused:false,last:performance.now(),seen:Date.now()}
  const server=local(async(url,res)=>{
    const data=capture[kind]
    if(!data||data.runId!==player.runId)return missing(res)
    if(url.pathname==='/api/agent/runs/'+data.runId+'/stream')return stream(player,data,url,res)
    if(res.req.headers.accept?.includes('text/event-stream')){
      res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-store'})
      res.write(': read-only\n\n')
      return
    }
    if(url.pathname.startsWith('/api/')){
      const result=fixture(player,data,url)
      if(result===undefined)return missing(res)
      return api(res,result)
    }
    if(url.pathname.startsWith('/studio/')){res.setHeader('Content-Type','text/html; charset=utf-8');return res.end(shell)}
    const file=resolve(dist,decodeURIComponent(url.pathname.slice(1)))
    const mime=types[extname(file)]
    if(!mime||!file.startsWith(dist+sep))return missing(res)
    res.setHeader('Content-Type',mime)
    res.end(await readFile(file))
  })
  player.server=server
  await new Promise((ok,fail)=>{server.once('error',fail);server.listen(0,host,ok)})
  player.url='http://'+host+':'+server.address().port+'/studio/novel/'+encodeURIComponent(d.novelId)+'?session='+encodeURIComponent(d.sessionId)
  players.set(player.id,player)
  return player
}
setInterval(()=>{
  for(const player of players.values()){
    const d=capture[player.kind]
    if(Date.now()-player.seen>180000 || d?.runId!==player.runId){stop(player);continue}
    const now=performance.now()
    if(player.ready&&!player.paused&&!player.ended){
      const cap=d.status==='running'?Math.max(endOf(d),Date.now()-d.startedAt):endOf(d)
      player.ms=Math.min(cap,player.ms+(now-player.last)*player.speed)
    }
    player.last=now
  }
},32).unref()
local(async(url,res)=>{
  if(url.pathname==='/'){res.setHeader('Content-Type','text/html; charset=utf-8');return res.end(monitor)}
  if(url.pathname!=='/watch'||!url.searchParams.has('mode'))return missing(res)
  const query=url.searchParams
  const kind=['demo','dry'].includes(query.get('mode'))?query.get('mode'):'live'
  const d=capture[kind]
  if(!d)return send(res,{waiting:true})
  let player=players.get(query.get('id'))
  if(player && (query.has('restart')||player.kind!==kind||player.runId!==d.runId)){stop(player);player=null}
  if(!player){
    if(players.size>=12)return send(res,{waiting:true})
    player=await open(kind)
  }
  player.seen=Date.now()
  if(query.has('pause'))player.paused=query.get('pause')==='1'
  if(query.has('step')&&!player.ended&&player.ready){
    const next=d.events.find(({ms,event})=>ms>player.ms&&publicEvent(event))
    if(next){player.paused=true;player.ms=next.ms}
  }
  const speed=Number(query.get('speed'))
  if([.5,1,2,4,8,16].includes(speed))player.speed=speed
  send(res,{...details(d,player),id:player.id,url:player.url,ms:player.ms,ready:!!player.ready,paused:player.paused,speed:player.speed,ended:!!player.ended,
    duration:endOf(d),status:d.status,synthetic:d.synthetic===true||kind!=='live',stage:d.events.filter(e=>e.ms<=player.ms).at(-1)?.event?.type})
},true).listen(port,host,()=>console.log(origin))
