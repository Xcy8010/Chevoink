import { useEffect, useId, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { CheckCheck, ChevronDown, ArrowUpRight, NotebookText, X } from 'lucide-react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { requestJson } from '@/app/api-client'
import { useShellStore } from '@/store/useShellStore'
import { useStudioDismiss } from '@/features/studio/components/use-studio-presence'
import { useDialogFocusTrap } from '@/features/studio/components/use-dialog-focus-trap'
import AccountExternalLink from '@/features/account/AccountExternalLink'
import { useDesktopNoticeLayer } from './desktop-notice-layer'
import { releaseActivationKey, type PublicAppReleaseActivation, type ReleaseInbox, type ReleaseInboxRead } from '../../../shared/contracts/app-release'
import { formatAppReleaseTime } from '../../../shared/app-release-periods'
import './announcements.css'
import './release-inbox.css'

const endpoint='/api/app-releases/changelog'
const groups=[['features','新增功能'],['changes','体验改进'],['fixes','问题修复']] as const
type Anchor={top:number;right:number;bottom:number;left?:number}
type Control={hasUnread:boolean;open:(trigger:HTMLButtonElement)=>void;dialogId:string;expanded:boolean}
export function ReleaseInboxControl({children,placement='studio-rail'}:{children:(control:Control)=>ReactNode;placement?:'studio-rail'|'studio-mobile'}) {
  const viewerId=useShellStore(s=>s.authStatus==='authenticated'?s.sessionUser?.id:null)
  const client=useQueryClient()
  const key=['app-release','inbox',viewerId] as const
  const [anchor,setAnchor]=useState<Anchor|null>(null)
  const returnFocus=useRef<HTMLButtonElement|null>(null)
  const dialogId=useId()
  const query=useQuery({queryKey:key,enabled:Boolean(viewerId),queryFn:async({signal})=>{
    const data=await requestJson<ReleaseInbox>(endpoint+'/inbox',{signal,cache:'no-store'})
    if(data.viewerId!==viewerId) throw new Error('账号已变化')
    return data
  },refetchInterval:60_000,staleTime:60_000,refetchOnWindowFocus:'always'})
  const mark=useMutation({mutationFn:async(input:ReleaseInboxRead)=>{const results:string[]=[];for(let i=0;i<input.keys.length;i+=500){const receipt=await requestJson<{readKeys:string[]}>(endpoint+'/read',{method:'POST',body:JSON.stringify({...input,keys:input.keys.slice(i,i+500)})});results.push(...receipt.readKeys)}return {readKeys:results}},onSuccess:async({readKeys},input)=>{
    const ownerKey=['app-release','inbox',input.viewerId] as const
    await client.cancelQueries({queryKey:ownerKey})
    client.setQueryData<ReleaseInbox>(ownerKey,current=>current&&({...current,unreadKeys:current.unreadKeys.filter(id=>!readKeys.includes(id))}))
    await client.invalidateQueries({queryKey:ownerKey})
  },onError:(_error,input)=>{void client.invalidateQueries({queryKey:['app-release','inbox',input.viewerId]})}})
  const unread=query.data?.unreadKeys??[]
  const markRead=(keys:string[])=>{if(viewerId&&keys.length)mark.mutate({viewerId,keys})}
  function open(trigger:HTMLButtonElement) {
    const rect=trigger.getBoundingClientRect()
    returnFocus.current=trigger
    setAnchor({top:placement==='studio-rail'?rect.top:rect.bottom+8,right:Math.max(12,window.innerWidth-rect.right),bottom:window.innerHeight-rect.top+8,left:placement==='studio-rail'?(trigger.closest('aside')?.getBoundingClientRect().right??rect.right)+3:undefined})
    mark.reset()
    if(viewerId)void query.refetch()
  }
  const releases=query.data?[...(query.data.test?[query.data.test]:[]),...query.data.stable]:[]
  return <>{children({hasUnread:Boolean(unread.length),open,dialogId,expanded:Boolean(anchor)})}
    {anchor&&<ReleaseInboxDialog key={viewerId} id={dialogId} placement={placement} anchor={anchor} returnFocus={returnFocus.current} releases={releases} unread={unread}
      loading={query.isFetching&&!query.data} error={query.isError&&!query.data} retry={()=>void query.refetch()} readPending={mark.isPending} readError={mark.isError}
      onMark={markRead} onClose={()=>setAnchor(null)}/>}
  </>
}

function ReleaseInboxDialog({id,placement,anchor,returnFocus,releases,unread,loading,error,retry,readPending,readError,onMark,onClose}:{
  id:string;placement:'studio-rail'|'studio-mobile';anchor:Anchor;returnFocus:HTMLElement|null;releases:PublicAppReleaseActivation[];unread:string[];
  loading:boolean;error:boolean;retry:()=>void;readPending:boolean;readError:boolean;onMark:(keys:string[])=>void;onClose:()=>void
}) {
  const dialog=useRef<HTMLDialogElement>(null)
  const titleId=useId()
  const [expanded,setExpanded]=useState<string[]>([])
  const {dismiss,phase}=useStudioDismiss(onClose)
  const {desktop,layer}=useDesktopNoticeLayer()
  useEffect(()=>{
    const node=dialog.current!
    if(desktop) node.show();else node.showModal()
    return ()=>{node.close();if(returnFocus?.isConnected)returnFocus.focus({preventScroll:true})}
  },[desktop,returnFocus])
  useDialogFocusTrap({panel:dialog,open:desktop,onClose:dismiss})
  const markOne=(key:string)=>{if(unread.includes(key))onMark([key])}
  const toggle=(key:string)=>{setExpanded(items=>items.includes(key)?items.filter(item=>item!==key):[...items,key]);markOne(key)}
  return layer(<dialog ref={dialog} id={id} aria-labelledby={titleId} data-native-back-dismiss data-announcement-inbox data-release-inbox
    data-desktop-notice={desktop||undefined} aria-modal={desktop||undefined} data-phase={phase}
    className={'site-announcement-inbox studio-popover-glass '+(placement==='studio-rail'?'site-announcement-inbox--rail studio-workspace':'site-announcement-inbox--mobile')}
    style={{'--announcement-top':anchor.top+'px','--announcement-right':anchor.right+'px','--announcement-bottom':anchor.bottom+'px','--announcement-left':anchor.left===undefined?undefined:anchor.left+'px'} as CSSProperties}
    onCancel={event=>{event.preventDefault();dismiss()}} onClick={event=>{if(event.target!==event.currentTarget)return;const rect=event.currentTarget.getBoundingClientRect();if(event.clientX<rect.left||event.clientX>rect.right||event.clientY<rect.top||event.clientY>rect.bottom)dismiss()}}>
    <div className="site-announcement-inbox-frame"><header className="site-announcement-inbox-header">
      <NotebookText aria-hidden="true" size={18} className="shrink-0 text-[var(--text-secondary)]"/>
      <h2 id={titleId} className="mr-auto text-sm font-semibold">更新日志</h2>
      {unread.length>0&&<span className="site-announcement-inbox-count">{unread.length} 条未读</span>}
      <button type="button" className="site-announcement-inbox-action" disabled={!unread.length||readPending} onClick={()=>onMark(unread)}><CheckCheck aria-hidden="true" size={16}/>全部已读</button>
      <button type="button" className="site-announcement-dialog-close" aria-label="关闭更新日志" onClick={dismiss}><X aria-hidden="true" size={18}/></button>
    </header>
    {readError&&<p role="alert" className="site-announcement-inbox-error">未能更新已读状态，请重试。</p>}
    <div className="site-announcement-inbox-scroll">
      {loading&&<p role="status" className="site-announcement-inbox-empty">正在读取更新日志…</p>}
      {error&&<div className="site-announcement-inbox-empty"><p role="alert">暂时无法加载更新日志</p><button type="button" className="site-announcement-inbox-action mt-2" onClick={retry}>重试</button></div>}
      {!loading&&!error&&!releases.length&&<div className="site-announcement-inbox-empty"><NotebookText aria-hidden="true" size={23} className="mx-auto mb-2 opacity-60"/>暂无发布记录</div>}
      <ul className="release-inbox-list">{releases.map(release=>{
        const key=releaseActivationKey(release)
        const open=expanded.includes(key)
        const isUnread=unread.includes(key)
        const link='/account/docs?doc=changelog#doc-'+key
        const summary=groups.flatMap(([kind])=>release.notes[kind]).at(0)
        return <li key={key} className="release-inbox-entry" data-unread={isUnread||undefined}>
          <div className="release-inbox-meta"><span className="release-inbox-dot" aria-hidden="true"/><time dateTime={release.releasedAt}>{formatAppReleaseTime(release.releasedAt)}</time>
            {release.action==='assign_test'&&<span className="release-inbox-tag">测试版</span>}
            {release.action==='rollback'&&<span className="release-inbox-tag">恢复稳定版</span>}
            {isUnread&&<span className="sr-only">未读</span>}
          </div>
          <div className="release-inbox-heading"><AccountExternalLink href={link} onClick={()=>markOne(key)}>{release.label}<ArrowUpRight size={14} aria-hidden="true"/></AccountExternalLink>
            <button type="button" aria-label={(open?'收起':'展开')+release.label+'更新内容'} aria-expanded={open} aria-controls={titleId+'-'+key} onClick={()=>toggle(key)}><ChevronDown aria-hidden="true" size={17}/></button>
          </div>
          {!open&&summary&&<p className="release-inbox-summary">{summary.trim().replace(/[。.…]+$/u,'')+'...'}</p>}
          <div id={titleId+'-'+key} hidden={!open} className="release-inbox-details">
            {groups.map(([kind,label])=>release.notes[kind].length>0&&<section key={kind}><h3>{label}</h3><ul>{release.notes[kind].map((note,i)=><li key={i}>{note}</li>)}</ul></section>)}
            <AccountExternalLink href={link} onClick={()=>markOne(key)} className="release-inbox-full-link">查看完整更新日志<ArrowUpRight size={14} aria-hidden="true"/></AccountExternalLink>
          </div>
        </li>
      })}</ul>
    </div></div>
  </dialog>,dismiss)
}
