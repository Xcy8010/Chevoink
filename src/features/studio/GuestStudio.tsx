import { useComposerHeight } from './use-composer-height'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ArrowUp, ArrowUpRight, BookOpen, CircleHelp, LifeBuoy, Maximize2, Menu, Minimize2, PanelLeftClose, PanelLeftOpen, Plus, Settings2, SquarePen, X } from 'lucide-react'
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
  const field = useRef<HTMLTextAreaElement>(null)
  const ruler = useRef<HTMLSpanElement>(null)
  const [wraps, setWraps] = useState(false)
  const [enlarged, setEnlarged] = useState(false)
  const multiline = draft.includes('\n') || (!!draft && wraps)
  const expanded = multiline && enlarged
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
      <textarea ref={field} rows={1} aria-label="Agent 提示词" placeholder="描述任务，或粘贴原文" value={draft}
        onChange={event => setDraft(event.target.value)} onKeyDown={event => {
          if (event.nativeEvent.isComposing) return
          if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); promptLogin() }
          if (event.key === 'Escape' && expanded) { event.preventDefault(); setEnlarged(false) }
        }} />
      {multiline && <button type="button" className="gs-expand" aria-label={expanded ? '收起输入框' : '展开输入框'} aria-expanded={expanded}
        onMouseDown={event => event.preventDefault()} onClick={() => { setEnlarged(!expanded); field.current?.focus({ preventScroll: true }) }}>
        {expanded ? <Minimize2 /> : <Maximize2 />}
      </button>}
    </div>
    <button type="submit" className="gs-send" aria-label="发送"><ArrowUp /></button>
  </form>
}

export default function GuestStudio() {
  const { pathname, search } = useLocation()
  const [guestDraft, setGuestDraft] = useState(readGuestDraft)
  const returnPath = guestStudioReturnPath(pathname, search, guestDraft)
  const redirect = encodeURIComponent(returnPath)
  const [gate, setGate] = useState(false)
  const [collapsed, setCollapsed] = useState(false)
  const [drawer, setDrawer] = useState(false)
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
  function promptLogin() {
    setDrawer(false)
    setGate(true)
  }

  function navigation() {
    return <>
      <nav aria-label="创作区导航">
        <button onClick={promptLogin}><SquarePen />新对话</button>
        <button onClick={promptLogin}><BookOpen />我的作品</button>
        <AccountExternalLink href="/account/docs?doc=faq" onClick={() => setDrawer(false)}><LifeBuoy />帮助<ArrowUpRight /></AccountExternalLink>
        <AccountExternalLink href="/account/docs" onClick={() => setDrawer(false)}><CircleHelp />用户指南<ArrowUpRight /></AccountExternalLink>
        <button onClick={promptLogin}><Settings2 />创作区设置</button>
      </nav>
      <div className="gs-account">
        <strong>我的创作空间</strong>
        <p>登录后即可使用墨域写作助手，保存作品、章节和对话记录。</p>
        <Link onClick={() => setDrawer(false)} to={'/login?redirect=' + redirect}>登录</Link>
      </div>
    </>
  }

  return <section className="gs studio-workspace" aria-label="访客创作区" data-collapsed={collapsed}>
    <aside className="gs-aside">
      <header><span>启创墨域</span><button aria-label={collapsed ? '展开侧栏' : '收起侧栏'} onClick={() => setCollapsed(!collapsed)}>{collapsed ? <PanelLeftOpen /> : <PanelLeftClose />}</button></header>
      {!collapsed && navigation()}
    </aside>
    <main className="gs-main" data-chat={demo !== 'idle'}>
      <header className="gs-top">
        <button className="gs-menu" aria-label="打开导航" onClick={() => setDrawer(true)}><Menu /></button>
        <div><Link to={'/login?redirect=' + redirect}>登录</Link><Link to={'/register?redirect=' + redirect}>免费注册</Link></div>
      </header>
      {demo !== 'idle' && <div className="gs-thread" role="log" aria-live="polite">
        <div className="gs-question">{question}</div>
        {demo === 'thinking' ? <div className="gs-thinking" role="status" aria-label="墨域写作助手正在思考"><i /><i /><i /></div> :
          <GuestReply animate={demo !== 'restored'} />}
      </div>}
      <div className="gs-compose-wrap">
        {demo === 'idle' && <div className="gs-intro">
          <h1>你好，我是墨域写作助手</h1>
          <button className="gs-example" onClick={showIntroduction}>{question}</button>
        </div>}
        <GuestComposer draft={draft} setDraft={setDraft} promptLogin={promptLogin} />
      </div>
    </main>
    <dialog ref={mobileNav} className="gs-drawer" aria-label="创作区导航菜单" onCancel={() => setDrawer(false)}>
      <header><strong>启创墨域</strong><button aria-label="关闭导航" onClick={() => setDrawer(false)}><X /></button></header>{navigation()}
    </dialog>
    <AuthPromptDialog studioLabels redirectPath={returnPath} open={gate} onClose={() => setGate(false)} title="登录后使用墨域写作助手" description="登录后即可创建作品、保存稿件和对话。" />
  </section>
}
