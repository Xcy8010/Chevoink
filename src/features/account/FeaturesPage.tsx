import WebPageLink from './WebPageLink'
import { useEffect, useRef, useState } from 'react'
import { ArrowDownToLine, ArrowRight, ArrowUpRight, BookOpen, Layers3, PenLine, Play } from 'lucide-react'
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
import captions from './feature-film/captions.vtt?url'
import promptFrame from './feature-film/prompt.webp'
import outlineFrame from './feature-film/outline.webp'
import draftFrame from './feature-film/draft.webp'
import editFrame from './feature-film/edit.webp'
import './features-page.css'

const chapters = [
  { time: 13, stamp: '00:13', name: '写下故事的起点', text: '一艘空船带来一封信，邮戳上的日期却是明天。作者把这个念头写进 Studio。', image: promptFrame },
  { time: 23, stamp: '00:23', name: '打开三幕大纲', text: '空船靠岸、明日邮戳、对岸回音。打开小墨保存的大纲，看三个场景怎样接在一起。', image: outlineFrame },
  { time: 33, stamp: '00:33', name: '读第一章《夜渡》', text: '小墨写入第一章。渡铃响了两声，沈禾走下石阶，发现船里留着一封信。', image: draftFrame },
  { time: 44, stamp: '00:44', name: '在 Editor 改写结尾', text: '作者让对岸那个人开口喊出「小禾，接绳」。保存后重新打开章节，这句话已经写进正文。', image: editFrame },
] as const

const workflow = [
  { title: '把想法变成章节细纲', text: '告诉小墨这一章要发生什么。在 Studio 里一边讨论，一边打开细纲核对情节的先后。', image: outline, alt: '创作对话、章节细纲预览与作品目录并排显示', to: '/account/docs?doc=writing-agent#doc-conversation' },
  { title: '让人物前后一致', text: '在作品记忆里翻出人物设定、章节摘要与时间线，续写时找回之前留下的线索。', image: memory, alt: '创作记忆中的人物列表、人物设定和关键经历', to: '/account/docs?doc=memory' },
  { title: '逐段审阅改稿', text: '在 Editor 打开待审正文，保留合适的改动，也能让小墨换一种写法。', image: editor, alt: 'Editor 在正文里标出待审段落', to: '/account/docs?doc=approval#doc-changeset' },
] as const

const spaces = [
  { label: '找一本书', title: '看看最近更新了什么', text: '从推荐、分类和作品榜单出发，找到想读的书。', to: '/discover', action: '前往发现', image: discovery, alt: '墨域发现页的推荐作品和更新列表' },
  { label: '接着读', title: '把下一章带在身边', text: '从作品目录打开章节，在阅读器里调字号、划线或听书。', to: '/account/docs?doc=reader', action: '查看阅读指南', image: reader, alt: '移动端作品详情、目录和正文阅读器' },
  { label: '聊作品', title: '让一个好问题找到同好', text: '到墨域社区聊刚读完的章节，或与其他作者交流写作心得。', to: '/community', action: '进入墨域社区', image: community, alt: '移动端社区里的讨论、消息和个人书架' },
] as const

export default function FeaturesPage() {
  const { hash } = useLocation()
  const root = useRef<HTMLDivElement>(null)
  const video = useRef<HTMLVideoElement>(null)
  const [step, setStep] = useState(0)
  const [space, setSpace] = useState(0)
  const [chapter, setChapter] = useState(0)
  const [playError, setPlayError] = useState(false)
  useEffect(() => {
    if (hash === '#writing-scenarios' || hash === '#feature-film') {
      document.getElementById(hash.slice(1))?.scrollIntoView({ block: 'start' })
    }
  }, [hash])

  const selected = workflow[step]
  const destination = spaces[space]
  const clip = chapters[chapter]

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

  function playChapter(time: number) {
    const player = video.current
    if (!player) return
    player.scrollIntoView({ block: 'center' })
    player.focus({ preventScroll: true })
    player.currentTime = time
    void player.play().catch(() => setPlayError(true))
  }

  return <AccountLayout withSidebar={false}>
    <div className="fx-page" ref={root}>
      <header className="fx-hero">
        <img src={launcher} alt="" width="66" height="66" />
        <h1>在启创墨域写小说<br/>从想法到实现</h1>
        <p>在 Studio 里和小墨讨论情节、整理人物关系，到 Editor 里逐段审稿。大纲、设定和章节都保存在同一部作品里，定稿后就能发布给读者。</p>
        <div className="fx-actions"><WebPageLink className="fx-pill" to="/studio">开始创作 <ArrowRight size={16}/></WebPageLink><WebPageLink to="/agent">了解 Chevoink Agent <ArrowUpRight size={15}/></WebPageLink></div>
      </header>

      <figure className="fx-movie" id="feature-film">
        <video ref={video} controls playsInline preload="metadata" poster={poster} tabIndex={0} aria-label="从想法到实现，《明日来信》创作实录"
          onError={() => setPlayError(true)} onPlaying={() => setPlayError(false)}>
          <source src={film} type="video/mp4"/><track kind="captions" srcLang="zh-CN" label="简体中文" src={captions}/>
        </video>
        <figcaption><span>从想法到实现 ·《明日来信》创作实录<span className="fx-duration"> · 01:00</span></span>
          <details><summary>查看影片文字稿</summary><p>一念启创，落墨成域。停航七年的渡口，一艘空船载来一封信，邮戳却是明天。作者在 Studio 写下《明日来信》的构想。小墨列出空船靠岸、明日邮戳、对岸回音三幕，作者打开大纲，读到第一章《夜渡》。在 Editor 采纳初稿后，作者选中结尾，把「对岸有人叫了他的名字」改成父亲的一声招呼。重新打开章节，最后一句写着「小禾，接绳。」沈禾伸手去接，才想起父亲已经走了七年。片尾，蓝紫色粒子汇成墨滴和「启创墨域」四个字，音乐渐收。</p></details></figcaption>
        {playError && <p role="status">可使用播放器继续播放，或<a href={film} download>下载影片</a>。</p>}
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
        <section className="fx-section" data-arrive="">
          <h2>走进墨域的创作现场</h2><p className="fx-deck">从渡口的一艘空船，到《夜渡》的最后一句。选一个片段开始看。</p>
          <div className="fx-work fx-clips"><button className="fx-clip" onClick={()=>playChapter(clip.time)} aria-label={'播放片段：'+clip.name}>
            <img key={clip.image} src={clip.image} alt="" loading="lazy"/><span><Play size={17} fill="currentColor"/>播放此段</span></button>
            <div className="fx-list">{chapters.map((item,i)=><div key={item.name}><button aria-expanded={i===chapter} aria-controls={'fx-clip-'+i} onClick={()=>setChapter(i)}>{item.name}<span>{item.stamp}</span></button>
              <p id={'fx-clip-'+i} hidden={chapter!==i}>{item.text}</p></div>)}</div></div>
        </section>
        <section className="fx-section fx-explore" data-arrive=""><h2>探索更多</h2>
          <div>{[['创作指南','从第一部作品开始。','/account/docs'],['套餐定价','查看创作权益和额度。','/account/plan'],['客户端下载','在 Windows 和安卓上接着写。','/account/download']].map(([title,desc,to])=><WebPageLink key={to} to={to}><h3>{title} <ArrowUpRight size={17}/></h3><p>{desc}</p></WebPageLink>)}</div>
        </section>
        <section className="fx-outro" data-arrive=""><h2>现在，写下你的下一章。</h2><div className="fx-actions"><WebPageLink className="fx-pill" to="/studio">打开创作工作台 <ArrowRight size={16}/></WebPageLink><WebPageLink to="/account/download"><ArrowDownToLine size={16}/> 下载客户端</WebPageLink></div></section>
      </div>
    </div>
  </AccountLayout>
}
