import WebPageLink from './WebPageLink'
import { useEffect, useRef } from 'react'
import { ArrowRight, ArrowUpRight } from 'lucide-react'
import { useLocation, useNavigate } from 'react-router-dom'
import { isMobileWebClient } from '@/lib/web-client'
import AccountLayout from './AccountLayout'
import WelcomeInkFilm from './WelcomeInkFilm'
import inkSky from './welcome-assets/ink-sky.mp4'
import mobileInkSky from './welcome-assets/ink-sky-mobile.webp'
import mobileInkSkyDrift from './welcome-assets/ink-sky-mobile-drift.webp'
import blueInk from './welcome-assets/blue-ink.webp'
import androidLauncher from './welcome-assets/android-launcher.png'
import studioOpening from './welcome-assets/studio-new-task.png'
import WelcomeStories from './WelcomeStories'
import './welcome.css'

function TextLink({ to, children }: { to: string; children: string }) {
  return <WebPageLink className="welcome-text-link" to={to}>{children}<ArrowUpRight size={16} aria-hidden="true" /></WebPageLink>
}

export default function WelcomePage() {
  const page = useRef<HTMLDivElement>(null)
  const { hash } = useLocation()
  const navigate = useNavigate()
  const start = <>立即体验<ArrowRight size={18} aria-hidden="true" /></>
  useEffect(() => {
    if (hash) document.getElementById(hash.slice(1))?.scrollIntoView({ block: 'start', behavior: 'instant' })
  }, [hash])
  useEffect(() => {
    if (!page.current || !('IntersectionObserver' in window)) return
    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) {
        if (entry.isIntersecting) {
          entry.target.classList.add('is-visible')
          observer.unobserve(entry.target)
        }
      }
    }, { root: page.current, threshold: .12 })
    page.current.querySelectorAll('[data-reveal]').forEach(element => observer.observe(element))
    return () => observer.disconnect()
  }, [])
  return <AccountLayout welcomeRef={page} withSidebar={false}>
    <section className="welcome-opening" aria-labelledby="welcome-title">
      <div className="welcome-landscape" aria-hidden="true"><WelcomeInkFilm src={inkSky} poster={blueInk} mobileFrames={[mobileInkSky, mobileInkSkyDrift]} /></div>
      <div className="welcome-intro">
        <div className="welcome-mark"><img src={androidLauncher} alt="启创墨域 App 图标" width="192" height="192" /></div>
        <h1 id="welcome-title">一念启创，落墨成域</h1>
        <p>构思大纲，打磨章节，发布作品。<wbr />在一个地方，和小墨一起写作。</p>
        {isMobileWebClient()
          ? <button type="button" className="welcome-start" onClick={() => navigate('/studio')}>{start}</button>
          : <WebPageLink className="welcome-start" to="/studio">{start}</WebPageLink>}
      </div>
      <nav className="welcome-jumps" aria-label="本页产品导览">
        <a href="#explore">阅读与发现</a><a href="#studio-preview">创作工作台</a><a href="#reading">随身阅读</a>
      </nav>
      <figure className="welcome-product-preview" id="studio-preview">
        <img src={studioOpening} alt="墨域深色创作工作台，左侧是作品列表，中间是新对话输入框和创作建议" width="2555" height="1398" />
        <figcaption><span>墨域创作工作台</span><TextLink to="/studio">进入创作中心</TextLink></figcaption>
      </figure>
    </section>

    <WelcomeStories />
  </AccountLayout>
}
