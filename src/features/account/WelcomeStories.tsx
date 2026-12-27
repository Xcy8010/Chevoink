import { useQuery } from '@tanstack/react-query'
import { useShellStore } from '@/store/useShellStore'
import { fetchCreditSummary } from './credits-api'
import { plans } from '../../../shared/membership'
import WebPageLink from './WebPageLink'
import { ArrowUpRight, BookOpen, BookOpenText, BookPlus, ChevronRight, FileCheck2, GitBranch, Headphones, Image as ImageIcon, Layers, NotebookPen, SquarePen } from 'lucide-react'

import discovery from '../../../docs/assets/previews/desktop-discover.png'
import WelcomeInkFilm from './WelcomeInkFilm'
import inkFilm from './welcome-assets/ink-tide.mp4'
import mobileInkFilm from './welcome-assets/ink-tide-mobile.webp'
import mobileInkFilmDrift from './welcome-assets/ink-tide-mobile-drift.webp'
import inkPoster from './welcome-assets/ink-tide-poster.webp'
import mobileWriting from './welcome-assets/mobile-writing.webp'
import mobileReading from './welcome-assets/mobile-reading.webp'
import mobileMemory from './welcome-assets/mobile-memory.webp'
import studio from './welcome-assets/studio-completed-task.png'
import './welcome-stories.css'

const features = [
  { id: 'studio', scene: 'write', title: '从一个念头，写到第一章', text: '在工作台里与墨域写作助手讨论人物和情节。选定方向，把大纲展开成章节，随时回看这一轮改了什么。', alt: '墨域桌面工作台的写作对话和任务变更清单' },
  { id: 'explore', scene: 'discover', title: '找到下一本想读的书', text: '按题材翻看作品封面，从推荐和榜单里挑一本。打开详情，读上几页，把喜欢的作品收进书架。', alt: '墨域桌面发现页按题材展示作品封面，下方是为你推荐的书单' },
  { id: 'mobile-studio', scene: 'pocket', title: '把创作工作台带在身边', text: '在手机上打开作品，查看墨域写作助手完成了哪些修改。待办和操作记录都在原来的对话里。', alt: '安卓创作工作台中的作品、与墨域写作助手的对话和任务进度' },
  { id: 'reading', scene: 'read', title: '读到哪一段，就从哪里继续', text: '从作品目录进入正文，调到合适的字号，划下想记住的句子。需要腾出双手时，也可以听书。', alt: '墨域移动端的作品详情和阅读器，选中段落可以听书、发段评或划线' },
] as const

const tools = [
  { label: '作品记忆', icon: NotebookPen, doc: 'memory' },
  { label: '多窗口', icon: GitBranch, doc: 'multi-window' },
  { label: '写作技能', icon: Layers, doc: 'skills' },
  { label: '封面设计', icon: ImageIcon, doc: 'cover' },
  { label: '作品卷章', icon: BookOpen, doc: 'novel-structure' },
]

const platforms = [
  { label: '网页创作台', action: '打开创作中心', to: '/studio', scene: 'write' },
  { label: '网页阅读', action: '发现作品', to: '/discover', scene: 'read' },
  { label: 'Windows 桌面版', action: '下载 Windows 版', to: '/account/download#windows', scene: 'discover' },
  { label: '安卓客户端', action: '下载安卓版', to: '/account/download#android', scene: 'memory' },
] as const

const guides = [
  { title: '创建第一部作品', copy: '建好作品，安排卷章，开始写第一段正文。', doc: 'quick-start#doc-first-novel', icon: BookPlus },
  { title: '查看创作进度', copy: '打开原任务，查看已完成的内容，补充新的写作要求。', doc: 'writing-agent#doc-resume', icon: SquarePen },
  { title: '检查章节改动', copy: '找到本次修改的位置，对照实际内容逐项审阅。', doc: 'approval#doc-changeset', icon: FileCheck2 },
  { title: '制作作品封面', copy: '给出画面方向，从生成的候选里选定作品封面。', doc: 'cover#doc-generate', icon: ImageIcon },
  { title: '发布写好的章节', copy: '核对章节状态，确认读者可以看到哪些内容。', doc: 'novel-structure#doc-chapter-states', icon: BookOpenText },
  { title: '开始听书', copy: '在阅读器里开启朗读，调整音色与播放速度。', doc: 'reader#doc-tts', icon: Headphones },
]

function GettingStarted() {
  const user = useShellStore(s => s.sessionUser)
  const summary = useQuery({
    queryKey: ['credits', 'summary', user?.id], queryFn: () => fetchCreditSummary(),
    enabled: !!user, staleTime: 15_000,
  })
  return <section className="welcome-plans" id="start" aria-labelledby="welcome-start-title">
    <header className="tour-title"><h2 id="welcome-start-title">开始使用</h2><p>比较各套餐的创作额度和墨域写作助手权益。</p></header>
    <div className="welcome-plan-grid">
      {(['plus','pro69','ultra'] as const).map(base=>{
        const current = user ? summary.data?.plan : undefined
        const id = base === 'pro69' && (current === 'pro149' || current === 'pro299') ? current : base
        const plan=plans[id]
        const name=base==='pro69'?'Pro':plan.name
        return <article key={id}>
          <h3>{name}</h3><p>{plan.description}</p>
          <div className="plan-value">¥{plan.price}<small> / 月{id==='pro69' && current!==id?'起':''}</small></div>
          {user && summary.data?.plan === id
            ? <WebPageLink className="tour-button" to={'/checkout?product='+id} state={{origin:'/welcome#start'}}>续费当前套餐</WebPageLink>
            : user && summary.isLoading
              ? <button type="button" className="tour-button" disabled>正在查看套餐…</button>
              : <WebPageLink className="tour-button" to={'/plan?select='+id}>获取 {name}<ArrowUpRight size={16}/></WebPageLink>}
        </article>
      })}
    </div>
  </section>
}

type Scene = typeof features[number]['scene'] | 'memory'

function ProductScene({ scene, label }: { scene: Scene; label?: string }) {
  return <div className={'product-scene scene-' + scene} role={label ? 'img' : undefined} aria-label={label} aria-hidden={label ? undefined : true}>
    {scene === 'write' && <>
      <img className="scene-desktop" src={studio} alt="" width="2558" height="1399" loading="lazy" decoding="async"/>
      <span className="scene-task-detail"><img src={studio} alt="" loading="lazy" decoding="async"/></span>
    </>}
    {scene === 'discover' && <img className="scene-desktop" src={discovery} alt="" width="1280" height="698" loading="lazy" decoding="async"/>}
    {scene === 'pocket' && <span className="scene-phone phone-agent"><img src={mobileWriting} alt="" width="2048" height="1536" loading="lazy" decoding="async"/></span>}
    {scene === 'read' && <>
      <span className="scene-phone phone-book"><img src={mobileReading} alt="" width="1920" height="1440" loading="lazy" decoding="async"/></span>
      <span className="scene-phone phone-reader"><img src={mobileReading} alt="" width="1920" height="1440" loading="lazy" decoding="async"/></span>
    </>}
    {scene === 'memory' && <img className="scene-phone-collection" src={mobileMemory} alt="" width="1024" height="768" loading="lazy" decoding="async"/>}
  </div>
}

function DownloadClosing() {
  const android = /Android/i.test(navigator.userAgent)
  const windows = /Windows/i.test(navigator.userAgent)
  return <section className="welcome-download-close" id="download" aria-labelledby="welcome-download-title" style={{ backgroundImage: 'url(' + inkPoster + ')' }}>
    <WelcomeInkFilm src={inkFilm} poster={inkPoster} mobileFrames={[mobileInkFilm, mobileInkFilmDrift]} />
    <div className="download-close-copy">
      <h2 id="welcome-download-title">用启创墨域，写下你的故事</h2>
      <p>在 Windows 和安卓上，接着读，接着写。</p>
      <WebPageLink className={'tour-button' + (android ? '' : ' mobile-download')} to="/account/download#android">下载 Android 版</WebPageLink>
      {!android && <WebPageLink className="tour-button desktop-download" to={'/account/download' + (windows ? '#windows' : '')}>{windows ? '下载 Windows 版' : '下载客户端'}</WebPageLink>}
    </div>
  </section>
}

export default function WelcomeStories() {
  return <div className="welcome-tour">
    <GettingStarted />
    <section className="welcome-features tour-wrap" id="features" aria-labelledby="welcome-features-title">
      <header className="tour-title"><h2 id="welcome-features-title">在墨域创作与阅读</h2></header>
      <div className="feature-list">{features.map(feature =>
        <article className="feature-row" key={feature.id} id={feature.id}>
          <div className="feature-note" data-reveal><h3>{feature.title}</h3><p>{feature.text}</p></div>
          <ProductScene scene={feature.scene} label={feature.alt}/>
        </article>)}</div>
    </section>
    <section className="welcome-toolset tour-wrap" aria-labelledby="welcome-tools-title">
      <header className="tour-title">
        <h2 id="welcome-tools-title">把常用工具带进写作流程</h2>
        <p>让墨域写作助手记住设定、分头整理章节，或为作品画一张封面。</p>
        <WebPageLink className="tour-quiet-link" to="/account/docs?doc=writing-agent#doc-tools">了解创作工具<ChevronRight size={15}/></WebPageLink>
      </header>
      <nav className="tour-tool-links" aria-label="创作工具指南">{tools.map(({ label, doc, icon: Icon }) =>
        <WebPageLink to={'/account/docs?doc=' + doc} key={doc}><Icon size={34} strokeWidth={1.6} aria-hidden="true"/><span>{label}</span></WebPageLink>)}</nav>
    </section>
    <section className="welcome-platforms" aria-labelledby="welcome-platforms-title">
      <header className="tour-title">
        <h2 id="welcome-platforms-title">在不同设备上使用墨域</h2><p>在电脑上写作，拿起手机接着读。用同一个账户打开你的作品和书架。</p>
        <WebPageLink className="tour-button" to="/account/download">查看客户端下载<ChevronRight size={15}/></WebPageLink>
      </header>
      <div className="tour-platform-grid">{platforms.map(item =>
        <article key={item.label}><ProductScene scene={item.scene}/>
          <h3>{item.label}</h3><WebPageLink className="tour-button" to={item.to}>{item.action}<ChevronRight size={14}/></WebPageLink>
        </article>)}</div>
    </section>
    <section className="welcome-guides tour-wrap" aria-labelledby="welcome-guides-title">
      <header className="tour-title"><h2 id="welcome-guides-title">创作与阅读指南</h2></header>
      <div className="tour-guide-grid">{guides.map(({ title, copy, doc, icon: Icon }) =>
        <WebPageLink key={doc} to={'/account/docs?doc=' + doc}>
          <Icon className="guide-mark" size={25} strokeWidth={1.5} aria-hidden="true"/>
          <h3>{title}</h3><p>{copy}</p><ArrowUpRight className="guide-arrow" size={17} aria-hidden="true"/>
        </WebPageLink>)}</div>
    </section>
    <DownloadClosing />
  </div>
}
