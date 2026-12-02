import { useComposerHeight } from './use-composer-height'
import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent } from 'react'
import { ArrowUp, ArrowUpRight, BookOpen, CircleHelp, LifeBuoy, Maximize2, Menu, Minimize2, PanelLeftClose, PanelLeftOpen, Plus, Settings2, SquarePen, X } from 'lucide-react'
import { Link, useLocation } from 'react-router-dom'
import AuthPromptDialog from '@/components/ui/AuthPromptDialog'
import { isNativeApp, openExternalUrl } from '@/lib/native-app'
import { guestStudioReturnPath, readGuestDraft, writeGuestDraft } from './guest-composer-draft'
import './guest-studio.css'
import { AgentMarkdownText } from './agent/components/AgentMarkdownText'
import { useStreamingTextState } from './components/use-streaming-text'
import './agent/components/activity-tool-motion.css'

const question = '小墨能帮我做什么？'

const introCacheKey = 'chevoink:guest-studio:introduction'
const introduction = `我是小墨，陪你写长篇小说。无论你手上只有一句构想，还是已经连载了几十章，我们都可以从你眼下最想解决的那件事开始。

### 从结局倒推全书大纲
假设你想写一个替父翻案的小捕快，我们可以先想清楚，他最后要揭开的真相是什么，又要为此失去什么。再往回排：第一卷让他信错一个人，第二卷迫使他与那个人合作。每一卷都解决一个眼前的问题，也给下一卷留下非写不可的理由。

### 写到几十章，人物也有来处
配角隔了两卷才再次出场，你可以问我：“他上一次见主角时，知道案子的哪一部分？”我可以对照前文，整理人物关系、行踪和关键物件。打开关系网，就能顺着一个人找到和他有牵连的角色，再决定谁适合在这一章露面。

### 把一卷拆成能动笔的章节
你定下这一卷的转折，我可以把它拆成章纲，再接着上一章的结尾起草正文。也可以只改一个场景：比如让证人在盘问中露出破绽，却别让主角当场拆穿他。你可以在编辑器里逐处看改动，留下合人物口吻的那一句。

### 连载途中，回头收伏笔
交稿前，可以让我复查一章，也可以一起查几章。“第八章被烧掉的卷宗，怎么在第三十章又出现了？”遇到这样的衔接问题，我们可以找到对应段落，判断该补一句交代，还是把这个矛盾留成有意埋下的线索。

可以这样开始：“我想写三卷悬疑小说。主角查清父亲的冤案后，却不敢公开真相。先陪我想想，他在怕什么？”`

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
      <textarea ref={field} rows={1} aria-label="Agent 提示词" placeholder="说说你的想法，小墨来帮你实现！" value={draft}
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

  function openPublicPage(event: MouseEvent<HTMLAnchorElement>) {
    setDrawer(false)
    if (isNativeApp()) {
      event.preventDefault()
      openExternalUrl(event.currentTarget.href)
    }
  }

  function navigation() {
    return <>
      <nav aria-label="创作区导航">
        <button onClick={promptLogin}><SquarePen />新对话</button>
        <button onClick={promptLogin}><BookOpen />我的作品</button>
        <a href="/account/docs?doc=faq" target="_blank" rel="noopener noreferrer" onClick={openPublicPage}><LifeBuoy />帮助<ArrowUpRight /></a>
        <a href="/account/docs" target="_blank" rel="noopener noreferrer" onClick={openPublicPage}><CircleHelp />用户指南<ArrowUpRight /></a>
        <button onClick={promptLogin}><Settings2 />创作区设置</button>
      </nav>
      <div className="gs-account">
        <strong>让你的灵感成为故事</strong>
        <p>登录启创墨域，与小墨一起构思故事、塑造角色、打磨作品，随时继续你的创作。</p>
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
        {demo === 'thinking' ? <div className="gs-thinking" role="status" aria-label="小墨正在思考"><i /><i /><i /></div> :
          <GuestReply animate={demo !== 'restored'} />}
      </div>}
      <div className="gs-compose-wrap">
        {demo === 'idle' && <div className="gs-intro">
          <h1>与小墨开启你的创作之旅！</h1>
          <button className="gs-example" onClick={showIntroduction}>{question}</button>
        </div>}
        <GuestComposer draft={draft} setDraft={setDraft} promptLogin={promptLogin} />
      </div>
    </main>
    <dialog ref={mobileNav} className="gs-drawer" aria-label="创作区导航菜单" onCancel={() => setDrawer(false)}>
      <header><strong>启创墨域</strong><button aria-label="关闭导航" onClick={() => setDrawer(false)}><X /></button></header>{navigation()}
    </dialog>
    <AuthPromptDialog studioLabels redirectPath={returnPath} open={gate} onClose={() => setGate(false)} title="登录后，和小墨一起写" description="创建作品、保存对话，下次回来还能从这里继续。" />
  </section>
}
