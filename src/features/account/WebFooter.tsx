import { newTabTarget } from '@/lib/web-client'
import WebPageLink from './WebPageLink'
import type { ReactNode } from 'react'
import { Github, Globe, MessagesSquare } from 'lucide-react'

import { agentMarkUrl } from '@/lib/brand-assets'
import { WINDOWS_RELEASES_URL } from '@/lib/windows-download'
import { FEEDBACK_QQ_GROUP_URL } from '../../../shared/contracts'
import './web-footer.css'

const productLinks = [
  ['套餐定价', '/account/plan'],
  ['使用文档', '/account/docs'],
  ['常见问题', '/account/docs?doc=faq'],
  ['客户端下载', '/account/download'],
]

const policyLinks = [
  ['服务条款', '/legal?kind=terms'],
  ['隐私政策', '/legal?kind=privacy'],
  ['举报与投诉', '/report'],
  ['提交申诉', '/appeal'],
]

export default function WebFooter({ children, accountMenu }: { children?: ReactNode; accountMenu?: ReactNode }) {
  return <footer className="web-footer" id="footer">
    <div className="web-footer-inner">
      <div className={children ? 'web-footer-top has-contact' : 'web-footer-top'}>
        <WebPageLink className="web-footer-brand" to="/" aria-label="返回墨域首页">
          <img src={agentMarkUrl} alt="" width="38" height="38" />
        </WebPageLink>
        <nav className="web-footer-group footer-product" aria-label="产品与支持">
          <h2>启创墨域</h2>
          {productLinks.map(([label, to]) => <WebPageLink key={to} to={to}>{label}</WebPageLink>)}
        </nav>
        <nav className="web-footer-group footer-policies" aria-label="条款与政策">
          <h2>条款与政策</h2>
          {policyLinks.map(([label, to]) => <WebPageLink key={to} to={to}>{label}</WebPageLink>)}
        </nav>
        {children && <nav className="web-footer-group footer-contact" aria-label="联系与合作">
          <h2>联系与合作</h2>{children}
        </nav>}
      </div>
      <div className="web-footer-bottom">
        <div className="footer-imprint">
          <span>ChevoInk © 2026 Xcy8010</span>
          {children ? <WebPageLink to="/account/docs?doc=changelog">更新日志</WebPageLink> : <WebPageLink to="/version">版本更新</WebPageLink>}
        </div>
        <div className="footer-utilities">
          <a href={WINDOWS_RELEASES_URL} target={newTabTarget()} rel="noopener noreferrer" aria-label="GitHub 发布页" title="GitHub 发布页"><Github size={19} aria-hidden="true"/></a>
          <a href={FEEDBACK_QQ_GROUP_URL} target={newTabTarget()} rel="noopener noreferrer" aria-label="墨域 QQ 交流群" title="墨域 QQ 交流群"><MessagesSquare size={20} aria-hidden="true"/></a>
          <span className="footer-locale" lang="zh-CN"><Globe size={16} aria-hidden="true"/>简体中文</span>
          {accountMenu}
        </div>
      </div>
    </div>
  </footer>
}
