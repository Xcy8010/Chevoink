import { previewMail } from './admin-preview-mail'
import { plans, planOrder } from '../../shared/membership'
import { useShellStore } from '../../src/store/useShellStore'
import type { AdminAppRelease, AdminAppReleaseIndex, AppReleaseExecute, AppReleasePreview, AppReleaseReceipt } from '../../shared/contracts/app-release'
import { adminYunshuOperationsFixture } from './admin-yunshu-operations'
import { createRoot } from 'react-dom/client'
import { HashRouter, Routes, Route } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { ToastProvider } from '../../src/components/ui/Toast'
import AdminContentPage, { AdminSiteSettingsPage } from '../../src/features/admin/pages/AdminContentPage'
import AdminAppReleasesPage from '../../src/features/admin/pages/AdminAppReleasesPage'
import AdminUserDetailPage from '../../src/features/admin/pages/AdminUserDetailPage'
import {defaultSiteSettings} from '../../src/features/site-content/defaults'
import AdminLoginPage from '../../src/features/admin/pages/AdminLoginPage'
import AdminOrdersPage from '../../src/features/admin/pages/AdminOrdersPage'
import AdminEmailPage from '../../src/features/admin/pages/AdminEmailPage'
import AdminNovelDetailPage from '../../src/features/admin/pages/AdminNovelDetailPage'
import AdminNovelPreviewPage from '../../src/features/admin/pages/AdminNovelPreviewPage'
import AdminPostDetailPage from '../../src/features/admin/pages/AdminPostDetailPage'
import AdminUserFollowersPage from '../../src/features/admin/pages/AdminUserFollowersPage'
import AdminUserFavoriteNovelsPage from '../../src/features/admin/pages/AdminUserFavoriteNovelsPage'
import AdminGovernance from '../../src/features/admin/governance/AdminGovernance'
import AdminLayout from '../../src/features/admin/AdminLayout'
import AdminDashboardPage from '../../src/features/admin/pages/AdminDashboardPage'
import AdminModelsPage from '../../src/features/admin/pages/AdminModelsPage'
import AdminUsersPage from '../../src/features/admin/pages/AdminUsersPage'
import AdminNovelsPage from '../../src/features/admin/pages/AdminNovelsPage'
import AdminPostsPage from '../../src/features/admin/pages/AdminPostsPage'
import AdminCommentsPage from '../../src/features/admin/pages/AdminCommentsPage'
import AdminMessagesPage from '../../src/features/admin/pages/AdminMessagesPage'
import AdminFeedbackPage from '../../src/features/admin/pages/AdminFeedbackPage'
import AdminCreditsManagementPage from '../../src/features/admin/pages/AdminCreditsManagementPage'
import AdminTokenManagementPage from '../../src/features/admin/pages/AdminTokenManagementPage'
import AdminCreationRecordsPage from '../../src/features/admin/pages/AdminCreationRecordsPage'
import AdminCraftLibraryPage from '../../src/features/admin/pages/AdminCraftLibraryPage'
import AdminAgentEvalsPage from '../../src/features/admin/pages/AdminAgentEvalsPage'
import AdminLogsPage from '../../src/features/admin/pages/AdminLogsPage'
import AdminSettingsPage from '../../src/features/admin/pages/AdminSettingsPage'
import '../../src/index.css'
const now = '2026-11-04T10:00:00.000Z'
const user = { id: 'public-fixture-user', nickname: '示例创作者', membership: {plan: 'free', remainingDays: null}, avatarUrl: null, phone: null, email: null, role: 'author', isSuperAdmin:false,tester:{enabled:true,effective:true,revision:1,expiresAt:null,reason:'公开合成预览'}, bannedAt: null, createdAt: now, lastActiveAt: now, isOnline: false, novelCount: 2, postCount: 1, followerCount: 0 }
const models = [
 ['speed','轻量','text','relay-text'],['builtin_0123456789abcdef','标准','text','relay-standard'],['builtin_1111111111111111','性能','text','relay-performance'],['tool_search','联网搜索 Search','web_search','deepseek-search'],['tool_fetch','网页抓取 Fetch','web_fetch','deepseek-fetch'],['tool_image','图片生成','image_generation','image-relay'],['tool_vision','图片理解','vision','vision-relay'],
].map(([tier,displayName,modelKind,modelName],i)=>({ id:`model-${i}`,tier,displayName,modelKind,modelName,sortOrder:i,provider:'演示中转',baseUrl:modelKind==='web_search'?'https://relay.example.com/v1/tools/search':modelKind==='web_fetch'?'https://relay.example.com/v1/tools/fetch':'https://relay.example.com/v1',webToolProtocol:modelKind.startsWith('web_')?'deepseek':undefined,multiplier:1,enabled:i!==2,selectable:modelKind==='text',testerSelectable:modelKind==='text',isDefault:i===0,apiKeyConfigured:i!==2,configurationReady:i!==2,requestCount:12,requestTokens:12000,responseTokens:4000,reasoningEfforts:['high'],defaultReasoningEffort:'high',visionEnabled:modelKind==='vision',contextWindowTokens:128000,updatedAt:now,revision:1,archivedAt:null,archiveReason:null,routes:[],weightedRoutes:{primaryWeight:100,candidates:[]} }))
const params = new URLSearchParams(location.search)
const systemTheme = matchMedia('(prefers-color-scheme: dark)')
function applyTheme(theme: string) {
  document.documentElement.classList.toggle('dark', theme === 'dark' || theme === 'system' && systemTheme.matches)
}
applyTheme(params.get('theme') ?? useShellStore.getState().theme)
useShellStore.subscribe((state, previous) => {
  if (previous.theme !== state.theme) applyTheme(state.theme)
})
const pagination = { page:1,pageSize:10,total:1,totalPages:1 }
const empty = { items:[],pagination:{...pagination,total:0} }
const settings={...defaultSiteSettings,about:'用于布局审查的公开合成站点介绍。',footer:'公开合成预览',contact:{label:'联系支持',url:'https://example.com/support',details:'此处仅为合成展示。'}}
const contentRows=[{id:'layout-notice',kind:'announcement',key:'layout-notice',payload:{title:'公开合成公告',body:'这是用于检查后台列表与编辑弹层的合成公告。',scope:'both',startsAt:null,endsAt:null,dismissal:{mode:'version'}},revision:1,deletedAt:null,withdrawn:false,status:'draft',published:null,history:[]},{id:'layout-settings',kind:'settings',key:'main',payload:settings,revision:2,deletedAt:null,withdrawn:false,status:'active',published:{id:'settings-version',contentVersion:1,hash:'a'.repeat(64),payload:settings,publishedAt:now},history:[]}]
const release:AdminAppRelease={id:'layout-version-1',label:'公开合成版本 1.0',sourceSha:'a'.repeat(40),artifactSha256:'b'.repeat(64),publicNotes:{features:['公开合成新增功能'],fixes:['公开合成修复说明'],changes:['公开合成改进说明']},validationState:'draft',verifiedAt:null,compatibility:{api:1,schema:1,task:1,legalConsentUi:true},capabilities:['siteContent'],ciRunId:null,createdAt:now}
// Synthetic state only: no original CI or deployment acceptance is asserted by this preview.
const releaseIndex:AdminAppReleaseIndex={
 releases:[['layout-stable','合成当前稳定版'],['layout-test','合成当前测试版'],['layout-candidate','合成下一候选版'],['layout-previous','合成历史稳定版']].map(([id,label])=>({...release,id,label,validationState:'verified',verifiedAt:now,ciRunId:'synthetic-ui-preview-only'})),
 stable:{releaseId:'layout-stable',revision:3,enabled:true},test:{releaseId:'layout-test',revision:2,enabled:true},
 operations:[{operationId:'00000000-0000-4000-8000-000000000010',status:'applied',action:'full_release',releaseId:'layout-stable',previousReleaseId:'layout-previous',revision:3,appliedAt:now}],
}
const simulatedOperations=new Map<string,AppReleaseReceipt>()
if(params.get('retention')==='two'){
 releaseIndex.releases=releaseIndex.releases.slice(0,2).map((item,index)=>({...item,lifecycle:'retained',createdAt:'2026-11-06T21:06:48Z',effectivePeriods:[{channel:index?'test':'stable',startsAt:index?'2026-11-06T21:07:21Z':'2026-11-06T20:03:34Z',endsAt:null}]}))
 releaseIndex.retention={limit:2,pending:0,failed:0}
 if(params.has('candidate'))releaseIndex.releases.push({...release,id:'layout-pending',label:'合成待分配候选',validationState:'verified',lifecycle:'candidate'})
}
const feedbackAttachment='data:image/svg+xml;charset=utf-8,'+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="440" height="320"><rect width="100%" height="100%" fill="#222"/><g fill="white" font-size="22"><text x="24" y="52">导入预览</text><text x="24" y="116">第一章</text><text x="24" y="176">第十章</text><text x="24" y="236">第二章</text></g></svg>')
const feedback={id:'layout-feedback',kind:'bug',status:'pending',excerpt:'导入后章节顺序异常',imageCount:1,contact:'合成联系说明',source:'studio-mobile',createdAt:now,handledAt:null,user,content:'导入整卷后，第十章排在第二章前面。请帮忙核实章节顺序。',imageUrls:[feedbackAttachment],pageUrl:'/studio',clientInfo:{userAgent:'Synthetic browser / layout preview',platform:'Synthetic platform',language:'zh-CN',viewport:{width:390,height:844},online:true,languages:['zh-CN','en'],extra:null},handledByNickname:null,updatedAt:now}
const suite={id:'layout-suite',name:'章节衔接对比',datasetVersion:'layout-fixture-v1',rubricVersion:'layout-rubric-v1',status:'draft',sampleCount:2,reviewCount:0,createdAt:now,updatedAt:now}
const order = {
  id: 'DEMO-20261104-001', userId: user.id, nickname: user.nickname, productId: 'pro149', product: '创作会员 · 月付',
  status: 'paid', amountFen: 2900, paymentId: 'DEMO-PAY-001', createdAt: now, paidAt: now, expiresAt: now, refund: null,
}
const novel = {
  id: 'public-fixture-novel', title: '山海之间', displayTitle: null, status: 'published', visibility: 'public',
  categoryName: '幻想', wordCount: 12400, chapterCount: 8, commentCount: 2, favoriteCount: 0, publishedAt: now,
  updatedAt: now, author: user, summary: '灯塔熄灭后的第三天，一封来自海上的信改变了小镇的命运。', coverUrl: null,
}
const chapters = Array.from({ length: 8 }, (_, i) => ({
  id: 'chapter-' + i, orderIndex: i + 1, title: ['雾港','归信','旧地图','远山','暗潮','风暴','灯塔','破晓'][i],
  status: 'published', wordCount: 1550, publishedAt: now, updatedAt: now,
}))
const post = {
  id: 'fixture-post', excerpt: '如何建立清晰的人物关系？', author: user, createdAt: now,
  updatedAt: now, imageUrls: [], imageCount: 0, commentCount: 0, likeCount: 3, topicTitle: '写作交流',
}
const writers = ['林知夏','江屿','南风','沈青川','白露','墨池','云帆','山月','初弦','陆遥','明澈','海棠']
  .map((nickname, i) => ({ ...user, id: user.id + '-' + i, nickname, role: i % 5 === 4 ? 'admin' : 'user',
    membership: { plan: planOrder[(i+1) % planOrder.length], remainingDays: i % 6 === 5 ? null : i+5 },
    bannedAt: i % 6 === 1 ? now : null, createdAt: new Date(Date.parse(now) - i * 86400000).toISOString(),
    lastActiveAt: new Date(Date.parse(now) - (i % 4) * 86400000).toISOString(),
    isOnline: i % 4 === 0, novelCount: i % 3 ? i : 0, postCount: i, email: 'writer' + i + '@example.com' }))
const users = [user, ...writers]
const staff=params.get('role')==='staff'
const owner=staff?'reviewer':'super'
const operator=staff?'林溪':'陈墨'
const ok=(data:unknown)=>Response.json({success:true,data})
const previewStart=Date.now()
const ago=(minutes:number)=>new Date(previewStart-minutes*60000).toISOString()
const refund={...order,id:'refund-1',orderId:order.id,nickname:'北岸',createdAt:ago(57),status:'requested',reason:'重复购买',approvalEligible:true,quote:{fullFen:2900,proratedFen:2100}}
const report={id:'report-1',kind:'report',targetKind:'comment',targetId:'layout-comment',category:'fraud',status:'pending',statement:'同一条广告在多个章节重复出现。',createdAt:ago(93),acknowledgeBy:ago(-132),events:[],safetyEvents:[],snapshot:null}
const failures=[
 {id:'cover',stage:'生成作品封面',reason:'图像服务超时',name:'云舟',source:'cover',model:'封面生图',createdAt:ago(6)},
 {id:'chapter',stage:'续写章节',reason:'服务连接中断',name:'木南',source:'agent',model:'标准',createdAt:ago(112)},
 {id:'import',stage:'导入作品',reason:'解析超时',name:'初夏',source:'import',model:null,createdAt:ago(1520)}
]
const reviewKey=(id:string)=>'admin-preview:checked:'+id
const previewReview=(id:string)=>JSON.parse(localStorage.getItem(reviewKey(id))??'null')
window.fetch = async (input, init) => {
 const url=new URL(typeof input==='string'?input:input instanceof Request?input.url:input.href,location.origin)
 const matchesFilter=(key:string,value:string)=>!url.searchParams.get(key)||url.searchParams.get(key)!.split(',').includes(value)
 const list = <T,>(items:T[])=>({items,pagination:{...pagination,total:items.length}})
 const method=init?.method??'GET'
 if(url.pathname.startsWith('/api/admin/email/')) return previewMail(url,init)
 const model=models.find(item=>url.pathname.startsWith('/api/admin/models/'+item.id+'/'))
 if(params.get('simulate')==='releases'&&url.pathname.startsWith('/api/admin/app-releases/')){
  const body=JSON.parse(String(init?.body??'{}'))
  if(url.pathname.endsWith('/preview')){
   const selected=releaseIndex.releases.find(item=>item.id===body.releaseId)!
   const value:AppReleasePreview={action:body.action,release:selected,stable:releaseIndex.stable,test:releaseIndex.test,expectedRevision:(body.action==='assign_test'||body.action==='withdraw_test'?releaseIndex.test:releaseIndex.stable)?.revision??0,previewHash:'c'.repeat(64),blockers:[],impact:'纯合成界面预览：仅更新当前页面内存中的渠道状态，不执行真实发布。'}
   return Response.json({success:true,data:value})
  }
  if(url.pathname.endsWith('/execute')){
   const operation=body as AppReleaseExecute
   let receipt=simulatedOperations.get(operation.operationId)
   if(!receipt){
    const channel=operation.action==='assign_test'||operation.action==='withdraw_test'?'test':'stable',previous=releaseIndex[channel]
    receipt={operationId:operation.operationId,status:'applied',action:operation.action,releaseId:operation.releaseId,previousReleaseId:previous?.releaseId??null,revision:operation.expectedRevision+1,appliedAt:now}
    releaseIndex[channel]={releaseId:operation.releaseId,revision:receipt.revision,enabled:operation.action!=='withdraw_test'}
    if(operation.action==='full_release'&&releaseIndex.test)releaseIndex.test={...releaseIndex.test,enabled:false,revision:releaseIndex.test.revision+1}
    simulatedOperations.set(operation.operationId,receipt);releaseIndex.operations.unshift(receipt)
   }
   if(params.get('outcome')==='unknown')throw Error('合成响应丢失；没有访问真实服务器')
   return Response.json({success:true,data:receipt})
  }
  if(url.pathname.includes('/operations/'))return Response.json({success:true,data:{status:simulatedOperations.has(url.pathname.split('/').at(-1)!)?'applied':'not_applied',receipt:simulatedOperations.get(url.pathname.split('/').at(-1)!)??null}})
  if(url.pathname.endsWith('/import')){releaseIndex.releases.unshift({...releaseIndex.releases[2],id:body.releaseId,label:'合成登记版本'});return Response.json({success:true,data:releaseIndex.releases[0]})}
 }
 if(model&&method==='POST'&&url.pathname.endsWith('/diagnostics')) {
  const body=JSON.parse(String(init?.body??'{}'))
  return Response.json({success:true,data:{id:'synthetic-diagnostic',requestKey:body.requestKey,modelConfigId:model.id,configRevision:String(model.revision),modelName:model.modelName,provider:model.provider,modelKind:model.modelKind,mode:body.mode,status:'configuration_passed',stale:false,createdAt:now,finishedAt:now,failure:null,checks:[{field:'baseUrl',passed:true,message:'公开合成端点通过静态检查，未请求上游。'}],metrics:{responseHeadersMs:null,firstEventMs:null,firstThinkingMs:null,firstTextMs:null,totalMs:null,outputTokens:null,tokensPerSecond:null},fee:{identity:'synthetic-platform-only',owner:'platform',status:'not_requested',currency:'CNY',amountMicros:null,maximumMicros:null},livePolicy:{enabled:false,maximumCostMicros:null,blockedReason:'真实请求尚未开放。'}}})
 }
 if(url.pathname==='/api/site-content') return Response.json({success:true,data:{serverNow:now,nextBoundaryAt:null,settings,help:{},announcements:[],legal:{terms:null,privacy:null,registrationAvailable:false}}})
 if (!url.pathname.startsWith('/api/admin')) throw Error('Preview blocks all non-admin requests')
 if(url.pathname==='/api/admin/me/shortcuts'){
   const key='admin-preview:shortcuts:'+owner
   const saved=JSON.parse(localStorage.getItem(key)??'null')??{version:0,pages:['/admin?category=failure','/admin/orders?tab=refunds']}
   if(method==='PUT'){
     const body=JSON.parse(String(init?.body))
     if(saved.version!==body.version)return Response.json({success:false,error:{code:'SHORTCUT_CONFLICT',message:'已被另一设备修改'}},{status:409})
     saved.pages=body.pages;saved.version++;localStorage.setItem(key,JSON.stringify(saved))
   }
   return ok(saved)
 }
 if(url.pathname==='/api/admin/workbench'){
   const kind=url.searchParams.get('category'),q=url.searchParams.get('q')??''
   const items=[
    ...failures.map(f=>({...f,category:'failure',title:f.stage+' · '+f.reason,reviewed:!!previewReview(f.id)})),
    ...(feedback.status==='pending'?[{category:'feedback',id:feedback.id,name:'半夏',title:feedback.excerpt,createdAt:ago(31),reviewed:false}]:[]),
    {category:'refund',id:refund.id,name:refund.nickname,title:'会员退款申请',createdAt:refund.createdAt,reviewed:false},
    ...(report.status==='pending'?[{category:'report',id:report.id,name:'—',title:'社区评论举报',createdAt:report.createdAt,reviewed:false}]:[])
   ].filter(i=>params.get('state')!=='empty'&&(i.title+i.name).includes(q))
   const counts=Object.fromEntries(['feedback','report','refund','failure'].map(k=>[k,params.get('state')===k?null:items.filter(i=>!i.reviewed&&i.category===k).length]))
   return ok({items:items.filter(i=>counts[i.category]!==null&&(!kind||i.category===kind)&&i.reviewed===(kind==='failure'&&url.searchParams.get('history')==='yes')).sort((a,b)=>b.createdAt.localeCompare(a.createdAt)),counts,next:null})
 }
 if(url.pathname.startsWith('/api/admin/creation-failures/')){
   const id=url.pathname.split('/')[4]
   if(method==='POST'&&!previewReview(id))localStorage.setItem(reviewKey(id),JSON.stringify({reviewedAt:ago(0),reviewer:operator}))
   return ok({...failures.find(f=>f.id===id),operationId:id,...previewReview(id)})
 }
 if(method==='POST'&&url.pathname==='/api/admin/governance/reports/'+report.id){report.status=JSON.parse(String(init?.body)).status;return ok(report)}
 if(method==='POST' && url.pathname==='/api/admin/feedback/'+feedback.id+'/status'){
   feedback.status=JSON.parse(String(init?.body)).status
   return Response.json({success:true,data:{ok:true}})
 }
 if (init?.method && init.method!=='GET') return Response.json({success:false,error:{code:'PREVIEW_READ_ONLY',message:'合成预览仅用于只读审阅。'}},{status:409})
 let data: unknown = empty
 if(url.pathname==='/api/admin/me') data={...user,id:owner,nickname:operator,role:'admin',isSuperAdmin:!staff,avatarUrl:staff?null:'/favicon.png'}
 else if(url.pathname==='/api/admin/models') data={models:models.filter(item=>url.searchParams.get('view')==='archived'?item.archivedAt!==null:item.archivedAt===null),trend:[]}
 else if(model&&url.pathname.endsWith('/lifecycle')) data={id:model.id,displayName:model.displayName,revision:model.revision,archivedAt:null,modelKind:model.modelKind,isDefault:model.isDefault,systemRoles:model.id==='model-0'?['speed']:[],impact:{queued:1,running:1,paused:1,historicalCalls:12,assignments:0,queuedRequests:0,goals:0,schedules:0,imports:0},historyAttribution:'tier',candidates:models.filter(item=>item.id!==model.id&&item.modelKind===model.modelKind).map(item=>({id:item.id,displayName:item.displayName,revision:item.revision,modelKind:item.modelKind,eligible:item.enabled,reasons:item.enabled?[]:['服务未启用']})),previewHash:'synthetic-preview-only'}
 else if(url.pathname.startsWith('/api/admin/operations/')) {
  const context={source:url.searchParams.get('source')??'provider_attempts',coverage:['仅公开合成数据，无真实调用或账务'],snapshotAt:now,window:{from:'2026-10-31T16:00:00.000Z',to:'2026-11-01T16:00:00.000Z',timeZone:'UTC+8',boundary:'created_at'}}
  if(url.pathname.endsWith('/calls'))return ok({...context,pagination,items:[{id:'call-1',model:'封面生图',source:'provider_attempts',provider:'图像服务',outcome:'failure',status:'failed',createdAt:ago(6),errorCategory:'known_failure',durationMs:30000,chargedCreditsMilli:null,requestTokens:null,responseTokens:null,cacheHitTokens:null,cacheMissTokens:null,runId:'cover'}].filter(r=>context.source===r.source&&matchesFilter('status',r.status)&&matchesFilter('errorCategory',r.errorCategory))})
  data=url.pathname.endsWith('/health')?{...context,observation:'no_samples',counts:{total:0,success:0,failure:0,pending:0,cancelled:0,unknown:0},lastSampleAt:null,firstTextMs:null,p50Ms:null,p95Ms:null,tokensPerSecond:null}:{...context,...empty}
 }
 else if(url.pathname==='/api/admin/site-content') data=contentRows
 else if(url.pathname==='/api/admin/app-releases') data=releaseIndex
 else if(url.pathname==='/api/admin/governance/summary') data={pending:0,appeals:0,review:0,overdue:0}
 else if(url.pathname==='/api/admin/governance/safety-events') data={items:[],nextCursor:null,policy:{mode:'observe',windowDays:7,banDays:1},canConfigure:false}
 else if(url.pathname==='/api/admin/governance/restrictions') data={items:[],nextCursor:null,legacyOnly:false}
 else if(url.pathname==='/api/admin/governance/mail-status') data={items:[],expiring:0}
 else if(url.pathname==='/api/admin/governance/reconciliation') data={
   state:'partial',paginationComplete:true,message:'本地模拟对账',observedAt:now,page:1,hasMore:false,fixedFees:[],
   rows:['requestId','userId','actionId'].some((key,i)=>url.searchParams.get(key)&&url.searchParams.get(key)!==['fixture-request',user.id,'fixture-action'][i])?[]:[
     {state:'difference',upstreamId:'fixture-request',actionId:'fixture-action',userId:user.id,observedAt:now,expectedMilli:1000,chargedMilli:1200,refundMilli:null,reason:'模拟账本差异'}]}
 else if(url.pathname==='/api/admin/governance/cases') data={items:[report].filter(r=>matchesFilter('kind',r.kind)&&matchesFilter('status',r.status)&&matchesFilter('target',r.targetKind)&&matchesFilter('category',r.category)),next:null}
 else if(url.pathname==='/api/admin/governance/cases/'+report.id)data=report
 else if(url.pathname==='/api/admin/membership-orders') { const items=[order].filter(row=>matchesFilter('status',row.status)&&matchesFilter('productId',row.productId)); data={items,total:items.length} }
 else if(url.pathname==='/api/admin/membership-orders/'+order.id) data=order
 else if(url.pathname==='/api/admin/membership-refunds') { const items=[refund].filter(row=>matchesFilter('status',row.status)&&matchesFilter('productId',row.productId)); data={items,total:items.length} }
 else if(url.pathname==='/api/admin/membership-refunds/'+refund.id)data=refund
 else if(url.pathname==='/api/admin/users') {
   const get=(key:string)=>url.searchParams.get(key)
   const matches = (key:string, value:string) => !get(key) || get(key)!.split(',').includes(value)
   const registeredStart = get('registeredSince') && new Date(get('registeredSince') + 'T00:00:00+08:00')
   const registeredEnd = get('registeredBefore') && new Date(get('registeredBefore') + 'T23:59:59.999+08:00')
   const activeSince = get('activeWithinDays') && new Date(Date.parse(now) - Number(get('activeWithinDays')) * 86400000)
   const filtered = users.filter(row =>
     [row.nickname,row.email,row.id,row.phone].join(' ').toLowerCase().includes((get('search') ?? '').toLowerCase()) &&
     matches('role', row.role) && matches('plan', row.membership.plan) &&
     (matches('status', String(Boolean(row.bannedAt))) || (row.isOnline && matches('status','online'))) &&
     (!registeredStart || new Date(row.createdAt) >= registeredStart) &&
     (!registeredEnd || new Date(row.createdAt) <= registeredEnd) &&
     (!activeSince || new Date(row.lastActiveAt) >= activeSince) &&
     (!get('online') || row.isOnline) && matches('banned', String(Boolean(row.bannedAt))))
   const page=Number(get('page')||1), pageSize=Number(get('pageSize')||10)
   data={items:filtered.slice((page-1)*pageSize,page*pageSize),pagination:{page,pageSize,total:filtered.length,hasMore:page*pageSize<filtered.length}}
 }
 else if(url.pathname.startsWith('/api/admin/users/')) {
   const row=users.find(item=>item.id===url.pathname.split('/')[4])??user
   data={user:{...row,bio:'在山海之间，记录生活。'},stats:{novels:row.novelCount,posts:row.postCount,comments:0,favorites:0,totalTokens:100,webSearchCalls:0,imageCalls:0},items:[],total:0,novels:[]}
 }
 else if(url.pathname==='/api/admin/novels') data=list([novel].filter(row=>matchesFilter('status',row.status)))
 else if(url.pathname==='/api/admin/novels/'+novel.id) data={novel,chapters,usage:{totalTokens:12900,requestTokens:9800,responseTokens:3100}}
 else if(url.pathname.startsWith('/api/admin/novels/'+novel.id+'/chapters/')) data={...chapters.find(row=>url.pathname.endsWith('/'+row.id)),content:'清晨，海雾漫上了堤岸。远处传来渡船的汽笛声，邮差停在了灯塔下。'}
 else if(url.pathname==='/api/admin/posts/'+post.id) data={post:{...post,content:post.excerpt},comments:[]}
 else if(url.pathname==='/api/admin/comments') data=list([{id:'layout-comment',content:'公开合成评论：人物目标清晰，章节衔接需要保留悬念。',targetType:'novel',paragraphIndex:null,targetTitle:'公开合成作品',likeCount:2,replyCount:1,createdAt:now,author:user,targetHref:'/novel/public-fixture-novel'}].filter(row=>matchesFilter('category',row.targetType)))
 else if(url.pathname==='/api/admin/conversations') data={items:[{id:'layout-conversation',type:'direct',title:'公开合成会话',lastMessagePreview:'用于检查窄屏列表与详情切换。',lastMessageAt:now,messageCount:1,members:[user]}],pagination}
 else if(url.pathname==='/api/admin/conversations/layout-conversation/messages') data={messages:[{id:'layout-message',content:'公开合成消息正文，仅用于当前本地布局审查。',type:'text',createdAt:now,sender:user}]}
 else if(url.pathname==='/api/admin/logs') data=list([{id:'layout-audit',adminId:'public-fixture-admin',adminNickname:'合成管理员',action:'user.set_identity',targetType:'user',targetId:user.id,detail:{role:'user',tester:{enabled:true,expiresAt:null},revision:1},ip:null,createdAt:now}].filter(row=>matchesFilter('targetType',row.targetType)))
 else if(url.pathname==='/api/admin/posts') data={items:[post],pagination}
 else if(url.pathname==='/api/admin/feedback') {
   const visible=matchesFilter('kind',feedback.kind)&&feedback.status===(url.searchParams.get('status')||'pending')
   data={items:visible?[feedback]:[],pagination:{...pagination,total:Number(visible)},counts:{pending:0,accepted:0,ignored:0,[feedback.status]:1}}
 }
 else if(url.pathname==='/api/admin/feedback/'+feedback.id) data={feedback}
 else if(url.pathname==='/api/admin/captcha') data={captchaId:'synthetic-preview',imageBase64:'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIxNDAiIGhlaWdodD0iNTAiPjx0ZXh0IHg9IjMwIiB5PSIzNSIgZm9udC1zaXplPSIyOCI+YWJjZDwvdGV4dD48L3N2Zz4=',expiresInSeconds:120}
 else if(url.pathname==='/api/admin/credits/batches/pending') data=[]
 else if(url.pathname==='/api/admin/credits') {
   const accounts={pagination:{page:1,pageSize:20,total:3,hasMore:false},snapshotAt:now,summaryScope:'global',summary:{globallyPaused:false,publicBetaEnabled:true,publicBetaRevision:1,users:3,dailyAllowance:1350,dailyUsed:584.5,bonusBalance:325.75,exhaustedUsers:0},users:[{user,planLabel:'公测版',dailyAllowance:450,dailyUsed:132.5,dailyRemaining:317.5,bonusBalance:125.75,totalRemaining:443.25,usedPercent:29.4,resetsAt:now,suspended:false},{user:{...user,id:'public-fixture-user-2',nickname:'示例写作者'},planLabel:'公测版',dailyAllowance:450,dailyUsed:450,dailyRemaining:0,bonusBalance:200,totalRemaining:200,usedPercent:100,resetsAt:now,suspended:false},{user:{...user,id:'public-fixture-user-3',nickname:'示例读者'},planLabel:'公测版',dailyAllowance:450,dailyUsed:2,dailyRemaining:448,bonusBalance:0,totalRemaining:448,usedPercent:0.4,resetsAt:now,suspended:true}]}
   const search=(url.searchParams.get('search')??'').trim().toLowerCase()
   const ids=['free','pro149','ultra'] as const
   const selected=accounts.users.map((item,i)=>({...item,planLabel:plans[ids[i]].name}))
     .filter((row,i)=>matchesFilter('plan',ids[i])&&[row.user.nickname,row.user.id].join(' ').toLowerCase().includes(search))
   data={...accounts,users:selected,pagination:{...accounts.pagination,total:selected.length}}
 }
 else if(url.pathname==='/api/admin/analytics') {
  const period=url.searchParams.get('period')??'day', scope=url.searchParams.get('scope')??'dashboard'
  const labels=period==='day'?Array.from({length:19},(_,i)=>`2026-11-04 ${String(i).padStart(2,'0')}:00`):['2026-11-02','2026-11-03','2026-11-04']
  const base=labels.map((_,i)=>[2,1,0,0,1,3,5,8,13,9,17,14,10,12,18,14,9,7,5][i])
  const definitions=scope==='dashboard'?[['users','新增用户',1],['novels','新建作品',2],['published','作品发布',1],['invites','邀请兑换',1]]:[['completed','执行完成',3],['failed','执行异常',0.2],['tools','工具返回',7],['toolSuccess','工具成功',6.8],['toolFailed','工具未成功',0.2]]
  data={period,from:labels[0],to:now,labels,metrics:definitions.map(([key,label,multiplier])=>{const values=base.map(value=>Math.round(value*Number(multiplier)));return {key,label,total:values.reduce((sum,value)=>sum+value,0),values}}),tools:[],imports:null,cost:scope==='cost'?{knownCalls:88,unknownCalls:2,estimated:12.5,models:[]}:null}
 }
 else if(url.pathname==='/api/admin/yunshu-operations') {
   const snapshot=adminYunshuOperationsFixture({period:(url.searchParams.get('period')??'today') as 'today'|'week'|'month',view:(url.searchParams.get('view')??'records') as 'records'|'health'|'cost',page:Number(url.searchParams.get('page')??1),kind:(url.searchParams.get('kind')??'all') as 'all'|'consume'|'error'|'refund'})
   data={...snapshot,modelHealth:[{...snapshot.health,modelName:snapshot.records.items[0].modelName,group:'platform'}]}
 }
 else if(url.pathname==='/api/admin/yunshu-model-usage') data={source:'yunshu_admin_logs',scope:'configured_platform_tokens',period:url.searchParams.get('period')??'today',window:{from:'2026-11-03T16:00:00.000Z',to:now},observedAt:now,state:'partial',coverage:'partial',paginationComplete:true,message:'仅覆盖已配置的平台令牌。',lastAttemptAt:now,sources:{configured:2,verified:2,unresolved:0},models:[{modelName:'synthetic-model-alpha',group:'platform',requestCount:42,requestTokens:128000,responseTokens:32000,cacheHitTokens:64000,cacheWriteTokens:null,errorCount:1,refundCount:0},{modelName:'synthetic-model-beta',group:null,requestCount:12,requestTokens:null,responseTokens:2400,cacheHitTokens:null,cacheWriteTokens:null,errorCount:0,refundCount:1}]}
 else if(url.pathname==='/api/admin/token-usage') data={period:'today',periodStartedAt:now,summary:{totalTokens:1840000,requestTokens:1420000,responseTokens:420000,cacheHitTokens:800000,cacheMissTokens:620000,cacheObservedTokens:1420000,users:28,webSearchCalls:124,imageCalls:16},users:[],actions:[],models:[],runs:[],runTurns:[],trend:Array.from({length:7},(_,i)=>({date:`2026-10-${25+i}`,requestTokens:[12000,28000,16000,38000,32000,55000,48000][i],responseTokens:[4000,8000,6000,10000,9000,18000,15000][i]}))}
 else if(url.pathname==='/api/admin/creation-records') data={items:[],total:0,page:1,pageSize:20,hasMore:false}
 else if(url.pathname==='/api/admin/craft/sources') data={sources:[{id:'layout-source',name:'叙事节奏与对白',sourceClass:'internal',rightsHolder:'合成权利人',sourceUrl:null,license:'合成内部资料',rightsEvidence:'公开合成授权证据，仅作布局审查。',commercialUse:true,redistribution:false,modification:true,rawStorageAllowed:true,indexAllowed:true,rightsStatus:'approved',expiresAt:null,auditedAt:null,auditNote:null,createdAt:now,updatedAt:now,_count:{documents:2,techniqueCards:3,styleProfiles:1}}]}
 else if(url.pathname==='/api/admin/evals/suites') data={suites:[suite]}
 else if(url.pathname==='/api/admin/agent3/operations') data={research:{queryBudgetViolations:0,builds:0,reuses:0,reuseRate:0,averageSearchesPerBuild:0,averageInputTokensPerBuild:0},prototypes:{completed:0,total:0,completionRate:0},privacy:{analyticsOptOut:0},sharing:{accepted:0}}
 else if(url.pathname==='/api/admin/integrations/status') data={source:'yunshu_read_only',observedAt:now,resources:['model_metadata','usage','gateway_charges','gateway_health'].map(resource=>({resource,state:'blocked',canRead:false,blockingReasons:['未核实只读权限、墨域专属来源及请求标识映射；没有发起外部读取。'],lastAttemptAt:null,lastSuccessAt:null,failureReason:null,snapshot:null,retention:'process_memory'})),mappings:[],system:{applicationName:'启创墨域',releaseVersion:null,releaseVersionSource:'not_available',checkedAt:now,coverage:['仅公开合成预览']},deferred:[]}
 else if(url.pathname==='/api/admin/supplier-balances') data=[]
 return Response.json({success:true,data})
}
const pages: Record<string,React.ReactNode> = {
  orders:<AdminOrdersPage/>, email:<AdminEmailPage/>, 'governance/:section?':<AdminGovernance/>,
  'novels/:novelId':<AdminNovelDetailPage/>, 'novels/:novelId/preview':<AdminNovelPreviewPage/>, 'posts/:postId':<AdminPostDetailPage/>,
  'users/:userId/followers':<AdminUserFollowersPage/>, 'users/:userId/favorites':<AdminUserFavoriteNovelsPage/>,
  'users/:userId/creation-records':<AdminCreationRecordsPage/>, content:<AdminContentPage/>,'site-settings':<AdminSiteSettingsPage/>,'app-releases':<AdminAppReleasesPage/>,'users/:userId':<AdminUserDetailPage/>,'':<AdminDashboardPage/>,models:<AdminModelsPage/>,users:<AdminUsersPage/>,novels:<AdminNovelsPage/>,posts:<AdminPostsPage/>,comments:<AdminCommentsPage/>,messages:<AdminMessagesPage/>,feedback:<AdminFeedbackPage/>,credits:<AdminCreditsManagementPage/>,tokens:<AdminTokenManagementPage/>, 'creation-records':<AdminCreationRecordsPage/>,craft:<AdminCraftLibraryPage/>,evals:<AdminAgentEvalsPage/>,logs:<AdminLogsPage/>,settings:<AdminSettingsPage/>}
const page=params.get('page')??''; const routeParams=new URLSearchParams(); for(const key of ['model','tab','period'])if(params.get(key))routeParams.set(key,params.get(key)!); const route='/admin'+(page?'/'+page:'')+(routeParams.size?'?'+routeParams.toString():'')
const client=new QueryClient({defaultOptions:{queries:{retry:false,staleTime:Infinity},mutations:{retry:false}}})
if (!location.hash) history.replaceState(null, '', '#'+route)
createRoot(document.getElementById('root')!).render(<QueryClientProvider client={client}><ToastProvider><HashRouter><Routes><Route path="/admin/login" element={<AdminLoginPage/>}/><Route path="/" element={<a href="#/admin">返回管理后台</a>}/>{Object.entries(pages).map(([path,element])=><Route key={path} path={'/admin'+(path?'/'+path:'')} element={<AdminLayout>{element}</AdminLayout>}/>)}</Routes></HashRouter></ToastProvider></QueryClientProvider>)
