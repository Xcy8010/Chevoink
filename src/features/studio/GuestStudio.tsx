import { useShortcuts } from './studio-shortcuts'
import { usePocketNavigation } from './use-pocket-navigation'
import { useAccountField } from '@/app/navigation-type'
import {Mark,PhoneTabs,PocketTools} from './PocketTools'
import {GuestPhoneComposer} from './GuestPhoneComposer'
import {useStudioGreeting} from '@/features/studio/LocalGreeting'
import { ComposerExpansion } from './ComposerExpansion'
import { useComposerExpansion } from './use-composer-expansion'
import { useComposerHeight } from './use-composer-height'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ArrowUp, ArrowUpRight, BookOpen, CircleHelp, LifeBuoy, Menu, PanelLeftClose, PanelLeftOpen, Plus, Settings2, SquarePen, X } from 'lucide-react'
import { SiteLink as Link } from '@/components/EmbeddedRouteLink'
import { useLocation } from 'react-router-dom'
import AuthPromptDialog from '@/components/ui/AuthPromptDialog'
import AccountExternalLink from '@/features/account/AccountExternalLink'
import { guestStudioReturnPath, readGuestDraft, writeGuestDraft } from './guest-composer-draft'
import './guest-studio.css'
import { AgentMarkdownText } from './agent/components/AgentMarkdownText'
import { useStreamingTextState } from './components/use-streaming-text'
import './agent/components/activity-tool-motion.css'

const question = '墨域写作助手能帮我做什么？'

const introCacheKey = 'chevoink:guest-studio:introduction'
const introduction = `我是墨域写作助手，能帮你构思情节、起草章节，也能对照原稿查找漏洞。

比如，故事里有个替父翻案的小捕快。他终于找到了证据，却把卷宗扔进了火里。

### 构思大纲
他为什么烧掉卷宗？假如真凶是养大他的师父，我会把这份两难写进大纲。第一卷，师父救了他。第二卷，他发现师父在说谎。到了第三卷，那把火才有了分量。

### 梳理人物和线索
师父在哪一章得知他在查案？我会对照前文，列出两人见面的场景和当时各自知道的事，标出对应章节。

### 起草和改稿
想让师父露出破绽，又不让小捕快立刻察觉，我会从一句对白下手。小捕快只说找到了父亲的遗物，师父却问：“那份卷宗，你给谁看过了？”

### 核对前后文
如果第三十章又出现了烧掉的卷宗，我会找出两段原文，查前面有没有提过副本。只想审稿时，我会把疑点列在对话里，原文保留不动。`

function GuestReply({ animate }: { animate: boolean }) {
  const { text, pending } = useStreamingTextState(introduction, animate, 'guest-intro', animate)
  return <article aria-busy={pending}><AgentMarkdownText text={text} identity="guest-intro" replyInk={animate} /></article>
}

function GuestComposer({ draft, setDraft, promptLogin }: {
  draft: string; setDraft: (text: string) => void; promptLogin: () => void
}) {
  const { modEnter } = useShortcuts()
  const field = useRef<HTMLTextAreaElement>(null)
  const composing = useRef(false)
  const ruler = useRef<HTMLSpanElement>(null)
  const [wraps, setWraps] = useState(false)
  const [enlarged, setEnlarged] = useState(false)
  const multiline = draft.includes('\n') || (!!draft && wraps)
  const expanded = multiline && enlarged
  const toggleExpansion = useComposerExpansion(field, expanded, setEnlarged)
  const shell = useComposerHeight<HTMLFormElement>(expanded ? 'expanded' : multiline ? 'multiline' : 'inline')
  useLayoutEffect(() => {
    const node = ruler.current
    if (!node) return
    const measure = () => setWraps(node.scrollWidth > node.clientWidth)
    measure()
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure)
    observer?.observe(node)
    return () => observer?.disconnect()
  }, [draft])
  useLayoutEffect(() => { if (!multiline) setEnlarged(false) }, [multiline])

  return <form ref={shell} className="gs-compose" data-multiline={multiline || undefined} data-expanded={expanded || undefined}
    onSubmit={event => { event.preventDefault(); promptLogin() }}>
    <span ref={ruler} aria-hidden="true" className="gs-draft-ruler">{draft}</span>
    <button type="button" className="gs-attach" aria-label="添加创作资料" onClick={promptLogin}><Plus /></button>
    <div className="gs-draft-field">
      <textarea ref={field} enterKeyHint={modEnter?'enter':'send'} rows={1} aria-label="Agent 提示词" placeholder="描述任务，或粘贴原文" value={draft}
        onCompositionStart={() => { composing.current = true }} onCompositionEnd={() => { composing.current = false }}
        onChange={event => setDraft(event.target.value)} onKeyDown={event => {
          if (composing.current || event.nativeEvent.isComposing || event.keyCode===229) return
          if (event.key === 'Enter' && !event.shiftKey && (!modEnter || event.ctrlKey || event.metaKey)) {
            event.preventDefault()
            if (!event.repeat && draft.trim()) promptLogin()
          }
          if (event.key === 'Escape' && expanded) { event.preventDefault(); toggleExpansion() }
        }} />
      {multiline && <ComposerExpansion className="gs-expand" expanded={expanded} toggle={toggleExpansion}/>}
    </div>
    <button type="submit" className="gs-send" aria-label="发送"><ArrowUp /></button>
  </form>
}

export default function GuestStudio() {
  const {greeting,prompt} = useStudioGreeting()
  const { pathname, search } = useLocation()
  const [guestDraft, setGuestDraft] = useState(readGuestDraft)
  const returnPath = guestStudioReturnPath(pathname, search, guestDraft)
  const redirect = encodeURIComponent(returnPath)
  const [gate, setGate] = useState(false)
  const [collapsed, setCollapsed] = useState(false)
  const [drawer, setDrawer] = useAccountField('guestDrawer', false)
  type GateTarget='studio'|'editor'|'ink'|'messages'|'settings'
  const [target,setTarget]=useState<GateTarget>('studio')
  const nav=usePocketNavigation({view:'assistant',select:()=>{},menu:setDrawer,drawer,settings:gate})
  const pocket={...nav,change:(tab:Parameters<typeof nav.change>[0])=>{
    if(tab==='ink'||tab==='editor'){requireSignIn(tab);return}
    nav.change(tab)
  }}
  const prompts={
    studio:['登录后使用墨域写作助手','登录后即可创建作品、保存稿件和对话。'],
    editor:['登录后开始写作','登录后即可打开作品，编辑和保存章节。'],
    ink:['登录后与小墨聊天','登录后即可使用你的私人助理，继续和小墨的对话。'],
    messages:['登录后即可查看消息','登录后，即可查看私聊、互动提醒和更新通知。'],
    settings:['登录后使用创作区设置','登录后即可管理你的账号和创作偏好。'],
  } as const
  const [gateTitle,gateCopy]=prompts[target]
  const destination=target==='messages'?'/messages':target==='ink'?'/studio?assistant=ink':returnPath
  const draft = guestDraft?.text ?? ''
  const setDraft = (text: string) => setGuestDraft(writeGuestDraft(text))
  const [demo, setDemo] = useState<'idle' | 'thinking' | 'answered' | 'restored'>(() => {
    try { return localStorage.getItem(introCacheKey) ? 'restored' : 'idle' } catch { return 'idle' }
  })
  function showIntroduction() {
    try { localStorage.setItem(introCacheKey, 'shown') } catch { /* Still available for this visit. */ }
    setDemo('thinking')
  }
  const mobileNav = useRef<HTMLDialogElement>(null)

  useEffect(() => {
    if (demo !== 'thinking') return
    const timer = window.setTimeout(() => setDemo('answered'), 2000)
    return () => window.clearTimeout(timer)
  }, [demo])
  useEffect(() => {
    const dialog = mobileNav.current
    if (!dialog || !drawer) return
    dialog.showModal()
    return () => dialog.close()
  }, [drawer])
  function promptLogin(){requireSignIn('studio')}
  function requireSignIn(reason:GateTarget) {
    setTarget(reason)
    setDrawer(false)
    setGate(true)
  }

  function navigation() {
    return <>
      <nav aria-label="创作区导航">
        <button onClick={promptLogin}><SquarePen />新对话</button>
        <button onClick={promptLogin}><BookOpen />我的作品</button>
        <AccountExternalLink href="/account/docs?doc=faq" onClick={() => { if (!nav.phone) setDrawer(false) }}><LifeBuoy />帮助<ArrowUpRight /></AccountExternalLink>
        <AccountExternalLink href="/account/docs" onClick={() => { if (!nav.phone) setDrawer(false) }}><CircleHelp />用户指南<ArrowUpRight /></AccountExternalLink>
        <button onClick={()=>requireSignIn(nav.phone?'settings':'studio')}><Settings2 />创作区设置</button>
      </nav>
      <div className="gs-account">
        <strong>我的创作空间</strong>
        <p>登录后即可使用墨域写作助手，保存作品、章节和对话记录。</p>
        <Link onClick={() => setDrawer(false)} to={'/login?redirect=' + redirect}>登录</Link>
      </div>
    </>
  }

  const studio=<section className="gs studio-workspace" aria-label="访客创作区" data-collapsed={collapsed}>
    <aside className="gs-aside">
      <header><span>启创墨域</span><button aria-label={collapsed ? '展开侧栏' : '收起侧栏'} onClick={() => setCollapsed(!collapsed)}>{collapsed ? <PanelLeftOpen /> : <PanelLeftClose />}</button></header>
      {!collapsed && navigation()}
    </aside>
    <main {...(nav.phone&&nav.visible?{inert:'' as const}:{})} className="gs-main" data-chat={demo !== 'idle'}>
      <header className="gs-top">
        <button className="gs-menu ink-round" aria-label="打开导航" onClick={() => setDrawer(true)}>{nav.phone?<Mark name="Menu"/>:<Menu/>}</button>
        <div><Link to={'/login?redirect=' + redirect}>登录</Link><Link to={'/register?redirect=' + redirect}>免费注册</Link></div>
      </header>
      {demo !== 'idle' && <div className="gs-thread" role="log" aria-live="polite">
        <div className="gs-question">{question}</div>
        {demo === 'thinking' ? <div className="gs-thinking" role="status" aria-label="墨域写作助手正在思考"><i /><i /><i /></div> :
          <GuestReply animate={demo !== 'restored'} />}
      </div>}
      <div className="gs-compose-wrap">
        {demo === 'idle' && <div className="gs-intro">
          <h1 className="studio-greeting" aria-label={`墨域写作助手 · ${greeting}${prompt}`}><span>{greeting}</span><span>{prompt}</span></h1>
          <button className="gs-example" onClick={showIntroduction}>{question}</button>
        </div>}
        {nav.phone?<GuestPhoneComposer draft={draft} setDraft={setDraft} promptLogin={promptLogin}/>:
          <GuestComposer draft={draft} setDraft={setDraft} promptLogin={promptLogin}/>}
      </div>
    </main>
    <dialog ref={mobileNav} className="gs-drawer" aria-label="创作区导航菜单" onClick={e=>{
      if(e.target===e.currentTarget && e.clientX>=e.currentTarget.getBoundingClientRect().right)setDrawer(false)
    }} onCancel={() => setDrawer(false)}>
      <header><strong>启创墨域</strong><button aria-label="关闭导航" onClick={() => setDrawer(false)}><X /></button></header>
      {nav.phone&&<PhoneTabs nav={pocket} drawer/>}{navigation()}
    </dialog>
    <AuthPromptDialog studioLabels redirectPath={destination} open={gate} onClose={() => setGate(false)}
      title={gateTitle} description={gateCopy}/>
  </section>
  if(!nav.phone)return studio
  return <div className="guest-pocket">
    <div data-mobile-page="assistant" ref={nav.content}>{studio}</div>
    <PocketTools nav={pocket} actions={[]} title="" operations={promptLogin} settings={()=>requireSignIn('settings')}
      guestInbox={()=>requireSignIn('messages')} voiceSettings={promptLogin}/>
    <PhoneTabs nav={pocket}/>
  </div>
}
