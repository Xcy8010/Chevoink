import { newTabTarget } from '@/lib/web-client'
import WebPageLink from './WebPageLink'
import { useEffect, useRef, useState } from 'react'
import { ArrowDownToLine, ArrowRight, ArrowUpRight, BookOpen, Layers3, PenLine } from 'lucide-react'
import { useLocation } from 'react-router-dom'
import AccountLayout from './AccountLayout'
import WritingScenarioRail from './WritingScenarioRail'
import launcher from './welcome-assets/android-launcher.png'
import outline from './welcome-assets/agent-outline.png'
import memory from './welcome-assets/agent-character-memory.png'
import editor from './welcome-assets/agent-editor.png'
import discovery from '../../../docs/assets/previews/desktop-discover.png'
import community from './welcome-assets/mobile-community.webp'
import reader from './welcome-assets/mobile-reading.webp'
import poster from './feature-film/poster.webp'
import film from './feature-film/chevoink-studio.mp4'
import film4k from './feature-film/chevoink-studio-4k.mp4'
import mobileFilm from './feature-film/chevoink-studio-mobile.mp4'
import captions from './feature-film/captions.vtt?url'
import filmCredits from './feature-film/NOTICE.txt?url&no-inline'
import './features-page.css'

const filmTitle = '启创墨域 · 一念成境，落笔成世界'

const workflow = [
  { title: '把想法变成章节细纲', text: '告诉墨域写作助手这一章要发生什么。在 Studio 里一边讨论，一边打开细纲核对情节的先后。', image: outline, alt: '创作对话、章节细纲预览与作品目录并排显示', to: '/account/docs?doc=writing-agent#doc-conversation' },
  { title: '让人物前后一致', text: '在作品记忆里翻出人物设定、章节摘要与时间线，续写时找回之前留下的线索。', image: memory, alt: '创作记忆中的人物列表、人物设定和关键经历', to: '/account/docs?doc=memory' },
  { title: '逐段审阅改稿', text: '在 Editor 打开待审正文，保留合适的改动，也能让墨域写作助手换一种写法。', image: editor, alt: 'Editor 在正文里标出待审段落', to: '/account/docs?doc=approval#doc-changeset' },
] as const

const spaces = [
  { label: '找一本书', title: '看看最近更新了什么', text: '从推荐、分类和作品榜单出发，找到想读的书。', to: '/discover', action: '前往发现', image: discovery, alt: '墨域发现页的推荐作品和更新列表' },
  { label: '接着读', title: '把下一章带在身边', text: '从作品目录打开章节，在阅读器里调字号、划线或听书。', to: '/account/docs?doc=reader', action: '查看阅读指南', image: reader, alt: '移动端作品详情、目录和正文阅读器' },
  { label: '聊作品', title: '让一个好问题找到同好', text: '到墨域社区聊刚读完的章节，或与其他作者交流写作心得。', to: '/community', action: '进入墨域社区', image: community, alt: '移动端社区里的讨论、消息和个人书架' },
] as const

export default function FeaturesPage() {
  const { hash } = useLocation()
  const root = useRef<HTMLDivElement>(null)
  const [step, setStep] = useState(0)
  const [space, setSpace] = useState(0)
  const [playError, setPlayError] = useState(false)
  const [ultraHD, setUltraHD] = useState(false)
  const movie = useRef<HTMLVideoElement>(null)
  const resume = useRef<{ at: number; playing: boolean } | null>(null)

  function switchQuality(high: boolean) {
    const video = movie.current
    if (!video) return
    resume.current ??= { at: video.ended ? 0 : video.currentTime, playing: !video.paused }
    setPlayError(false)
    setUltraHD(high)
    if (high) video.src = film4k
    else {
      video.removeAttribute('src')
      video.load()
    }
  }
  useEffect(() => {
    if (hash === '#writing-scenarios' || hash === '#feature-film') {
      document.getElementById(hash.slice(1))?.scrollIntoView({ block: 'start' })
    }
  }, [hash])

  const selected = workflow[step]
  const destination = spaces[space]

  useEffect(() => {
    if (!root.current || !('IntersectionObserver' in window)) return
    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) if (entry.isIntersecting) {
        entry.target.classList.add('fx-arrived')
        observer.unobserve(entry.target)
      }
    }, { root: root.current.closest('.account-web') })
    root.current.querySelectorAll('[data-arrive]').forEach(el => observer.observe(el))
    return () => observer.disconnect()
  }, [])

  return <AccountLayout withSidebar={false}>
    <div className="fx-page" ref={root}>
      <header className="fx-hero">
        <img src={launcher} alt="" width="66" height="66" />
        <h1>在启创墨域写小说<br/>从想法到实现</h1>
        <p>在 Studio 里和墨域写作助手讨论情节、整理人物关系，到 Editor 里逐段审稿。大纲、设定和章节都保存在同一部作品里，定稿后就能发布给读者。</p>
        <div className="fx-actions"><WebPageLink className="fx-pill" to="/studio">开始创作 <ArrowRight size={16}/></WebPageLink><WebPageLink to="/agent">了解 Chevoink Agent <ArrowUpRight size={15}/></WebPageLink></div>
      </header>

      <figure className="fx-movie" id="feature-film">
        <video ref={movie} controls playsInline preload="metadata" poster={poster} tabIndex={0} aria-label={filmTitle}
          onLoadedMetadata={({ currentTarget: video }) => {
            const pending = resume.current
            if (!pending) return
            resume.current = null
            video.currentTime = pending.at
            if (pending.playing) void video.play().catch(() => { /* Playback may need another user gesture. */ })
          }}
          onError={event => {
            if (event.target !== event.currentTarget) return
            if (ultraHD) switchQuality(false)
            else setPlayError(true)
          }} onPlaying={() => setPlayError(false)}>
          <source src={mobileFilm} type="video/mp4" media="(max-width: 767px)" />
          <source src={film} type="video/mp4" onError={() => setPlayError(true)} />
          <track kind="captions" srcLang="zh-CN" label="简体中文" src={captions} />
        </video>
        <figcaption>
          <span>{filmTitle}<span className="fx-duration"> · 00:32</span></span>
          <button type="button" className="fx-quality" aria-pressed={ultraHD} aria-label="4K 画质"
            title={ultraHD ? '恢复自动画质' : '切换至 4K 画质'} onClick={() => switchQuality(!ultraHD)}>4K</button>
          <details>
            <summary>查看影片文字稿</summary>
            <p>古筝弦音响起，一滴墨落在纸上。墨色洇开，群山浮出云海。镜头擦过山峰，风吹松梢。视野渐渐抬升，远山隐入白雾。</p>
            <p>雾白化作纸白。启创墨域 Studio 中，作者打开《山河入梦》，在对话框里逐字写下「让江边的太阳升起。」</p>
            <p>句号化作一轮红日，从江面升起。洞箫渐入，一只孤鹜展翅飞过朝霞。画面浮现「启创墨域」和「一念成境，落笔成世界」。</p>
            <p><a href={filmCredits} target={newTabTarget()} rel="noreferrer">配乐与素材署名</a></p>
          </details>
        </figcaption>
        {playError && <p role="status">影片暂时无法播放，请<a href={film} download>下载影片</a>观看。</p>}
      </figure>

      <div className="fx-width">
        <section className="fx-pillars" data-arrive="" aria-label="墨域的创作方式">
          {[
            { Icon: PenLine, label: '一起构思', text: '让一次创作对话留下可用的细纲。' },
            { Icon: Layers3, label: '带着前文写', text: '把人物设定、时间线和手边的章节放在一起。' },
            { Icon: BookOpen, label: '写给读者', text: '校对卷章，发布作品，读到读者的回应。' },
          ].map(({Icon,label,text}) => <article key={label}><Icon size={22} aria-hidden="true"/><h2>{label}</h2><p>{text}</p></article>)}
        </section>
        <section className="fx-section" data-arrive="">
          <h2>把想法写进正文</h2><p className="fx-deck">从梳理情节到逐段定稿，作品和对话始终在手边。</p>
          <div className="fx-work">
            <div className="fx-list">{workflow.map((item,i)=><div key={item.title}>
              <button type="button" onClick={()=>setStep(i)} aria-expanded={step===i} aria-controls={'fx-step-'+i}>{item.title}<span aria-hidden="true">{step===i?'−':'+'}</span></button>
              <div id={'fx-step-'+i} hidden={step!==i}><p>{item.text}</p><WebPageLink className="fx-more" to={item.to}>阅读指南 <ArrowUpRight size={14}/></WebPageLink></div>
            </div>)}</div>
            <figure className="fx-visual"><img key={selected.image} src={selected.image} alt={selected.alt} loading="lazy"/></figure>
          </div>
        </section>
        <section className="fx-section" data-arrive="">
          <h2>在创作之外，找到好故事</h2><p className="fx-deck">读别人的作品，也让读者发现你的下一章。</p>
          <div className="fx-switch" role="group" aria-label="阅读和社区场景">{spaces.map((item,i)=><button key={item.label} aria-pressed={space===i} onClick={()=>setSpace(i)}>{item.label}</button>)}</div>
          <div className="fx-showcase" key={destination.label}><div><h3>{destination.title}</h3><p>{destination.text}</p><WebPageLink to={destination.to} className="fx-more">{destination.action} <ArrowUpRight size={16}/></WebPageLink></div>
            <img src={destination.image} alt={destination.alt} loading="lazy"/></div>
        </section>
      </div>
      <WritingScenarioRail />
      <div className="fx-width">
        <section className="fx-section fx-explore" data-arrive=""><h2>探索更多</h2>
          <div>{[['创作指南','从第一部作品开始。','/account/docs'],['套餐定价','查看创作权益和额度。','/account/plan'],['客户端下载','在 Windows 和安卓上接着写。','/account/download']].map(([title,desc,to])=><WebPageLink key={to} to={to}><h3>{title} <ArrowUpRight size={17}/></h3><p>{desc}</p></WebPageLink>)}</div>
        </section>
        <section className="fx-outro" data-arrive=""><h2>现在，写下你的下一章。</h2><div className="fx-actions"><WebPageLink className="fx-pill" to="/studio">打开创作工作台 <ArrowRight size={16}/></WebPageLink><WebPageLink to="/account/download"><ArrowDownToLine size={16}/> 下载客户端</WebPageLink></div></section>
      </div>
    </div>
  </AccountLayout>
}
