import WebPageLink from './WebPageLink'
import { useEffect, useRef, useState } from 'react'
import { ArrowRight, ArrowUpRight } from 'lucide-react'
import { Link, useLocation } from 'react-router-dom'
import AccountLayout from './AccountLayout'
import { agentCases } from './agent-intro-content'
import studio from './welcome-assets/agent-studio.png'
import editor from './welcome-assets/agent-editor.png'
import outline from './welcome-assets/agent-outline.png'
import memory from './welcome-assets/agent-character-memory.png'
import relationshipMap from './welcome-assets/agent-relationship-map.png'
import drafting from './welcome-assets/studio-opening.png'
import mobileEditing from './welcome-assets/mobile-writing.webp'
import './agent-intro.css'

const caseImages = { opening: drafting, threads: relationshipMap, revision: mobileEditing }

const scenes = [
  { id: 'studio', name: 'Studio', title: '先聊清楚，再动笔。', text: '在作品里新建对话，让墨域写作助手读完前文，列出下一章的细纲。写到一半有了新想法，随时都能补充。', image: studio, alt: 'Studio 左侧列出作品，中间是修改细纲的对话，右侧显示人物关系网', link: '了解创作对话', to: '/account/docs?doc=writing-agent#doc-conversation' },
  { id: 'editor', name: 'Editor', title: '回到正文，逐句改稿。', text: '从目录打开章节，在正文里对照待审改动。按段落采纳或拒绝，也可以在右侧对话里告诉墨域写作助手，这一处还想怎么写。', image: editor, alt: 'Editor 左侧是章节目录，中间标出待审核的段落，右侧保留创作对话', link: '了解改稿与审查', to: '/account/docs?doc=approval#doc-changeset' },
  { id: 'memory', name: '作品记忆', title: '写到后来，人物依然有来处。', text: '梳理人物之间的牵连，留下重要设定。续写前，让墨域写作助手核对旧章节里的约定和还没有收束的线索。', image: memory, alt: '创作记忆的人物列表，右侧展示所选人物的设定与关键经历', link: '了解作品记忆', to: '/account/docs?doc=memory' },
] as const

export default function AgentIntroPage() {
  const intro = useRef<HTMLDivElement>(null)
  const track = useRef<HTMLDivElement>(null)
  const [selected, setSelected] = useState(0)
  const location = useLocation()

  useEffect(() => {
    const page = intro.current
    if (!page || !('IntersectionObserver' in window)) return
    const reveal = new IntersectionObserver(entries => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue
        entry.target.setAttribute('data-entered', '')
        reveal.unobserve(entry.target)
      }
    }, { root: page.closest('.account-web'), rootMargin: '0px 0px 12px' })
    page.setAttribute('data-reveal-ready', '')
    page.querySelectorAll('[data-reveal]').forEach(el => reveal.observe(el))
    return () => { reveal.disconnect(); page.removeAttribute('data-reveal-ready') }
  }, [])

  useEffect(() => {
    const root = track.current?.closest('.account-web')
    const steps = track.current?.querySelectorAll<HTMLElement>('.agent-step')
    if (!root || !steps) return
    const update = () => {
      const center = root.getBoundingClientRect().top + root.clientHeight * .52
      let next = 0
      steps.forEach((step, i) => { if (step.getBoundingClientRect().top <= center) next = i })
      setSelected(next)
    }
    update()
    root.addEventListener('scroll', update, { passive: true })
    window.addEventListener('resize', update)
    return () => { root.removeEventListener('scroll', update); window.removeEventListener('resize', update) }
  }, [])

  useEffect(() => {
    if (location.hash) document.getElementById(location.hash.slice(1))?.scrollIntoView({ block: 'start', inline: 'center' })
    else track.current?.closest('.account-web')?.scrollTo({ top: 0 })
  }, [location.key, location.hash])

  return <AccountLayout withSidebar={false}>
    <div className="agent-intro" ref={intro}>
      <header className="agent-lead">
        <h1><span className="agent-signature">墨域写作助手 · Chevoink Agent</span>
          <span>把一个<span className="agent-sparkword">念头</span></span><span>写成一本书。</span>
        </h1>
        <div className="agent-lead-actions">
          <WebPageLink className="agent-primary" to="/studio">开始创作 <ArrowRight size={16} /></WebPageLink>
          <Link className="agent-textlink" to="#studio">了解工作模式 ↓</Link>
        </div>
      </header>

      <div className="agent-overture">
        <span className="agent-orbit" aria-hidden="true">✳</span>
        <figure><img src={outline} alt="创作对话旁展开章节细纲预览和作品目录" width="2547" height="1393" /></figure>
        <span className="agent-quote-mark" aria-hidden="true">”</span>
      </div>

      <section aria-label="工作模式与作品记忆" className="agent-track" ref={track}>
        <div className="agent-steps">
          {scenes.map((scene, i) => <article id={scene.id} key={scene.id} className="agent-step" data-reveal="" data-active={i === selected}>
            <span className="agent-mode">{scene.name}</span>
            <h2>{scene.title}</h2><p>{scene.text}</p>
            <WebPageLink className="agent-textlink" to={scene.to}>{scene.link} <ArrowUpRight size={15}/></WebPageLink>
            <img className="agent-inline-preview" loading="lazy" src={scene.image} alt={scene.alt} />
          </article>)}
        </div>
        <div className="agent-sticky-preview" aria-hidden="true">
          {scenes.map((scene, i) => <img key={scene.id} src={scene.image} data-active={i === selected} alt="" />)}
        </div>
      </section>

      <section className="agent-examples" aria-labelledby="agent-examples-title">
        <h2 id="agent-examples-title" data-reveal="">你想从哪一页开始？</h2>
        <div className="agent-case-rail">
          {agentCases.map(item => <article key={item.id} id={item.id} data-reveal="" className={'agent-case agent-case-' + item.id}>
            <span className="agent-mode">{item.audience}</span><h3>{item.title}</h3>
            <blockquote>{item.prompt}</blockquote>
            <div className="agent-case-art" aria-hidden="true"><img src={caseImages[item.id]} alt="" loading="lazy" /></div>
            <WebPageLink className="agent-textlink" to={item.to}>{item.guide} <ArrowUpRight size={15}/></WebPageLink>
          </article>)}
        </div>
      </section>

      <section className="agent-notes" data-reveal="" aria-label="创作与账户">
        <div><h2>你的稿件，由你定稿。</h2><p>墨域写作助手完成修改后，你可以回到章节核对正文，在变更记录里逐项检查。</p>
          <WebPageLink className="agent-textlink" to="/account/docs?doc=approval">了解变更审查 <ArrowUpRight size={15}/></WebPageLink></div>
        <div><h2>选好套餐，再开写。</h2><p>查看当前创作权益、可用额度和计费说明。</p>
          <WebPageLink className="agent-textlink" to="/account/plan">查看定价 <ArrowUpRight size={15}/></WebPageLink></div>
      </section>
      <section className="agent-end" data-reveal=""><h2>第一句，你来定。</h2>
        <WebPageLink className="agent-primary" to="/studio">打开创作工作台 <ArrowRight size={16}/></WebPageLink></section>
    </div>
  </AccountLayout>
}
