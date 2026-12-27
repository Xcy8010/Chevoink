import { newTabTarget } from '@/lib/web-client'
import { useEffect } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ArrowDownToLine, ArrowUpRight } from 'lucide-react'
import { Link, useLocation, useNavigationType } from 'react-router-dom'

import { ANDROID_APK_URL, AndroidIcon, WindowsIcon } from '@/app/routes/settings/client-os'
import { getAndroidDownload } from '@/lib/app-update'
import { getWindowsDownload, WINDOWS_RELEASES_URL } from '@/lib/windows-download'
import AccountLayout from './AccountLayout'
import studioImage from './welcome-assets/studio-opening.png'
import communityImage from './welcome-assets/mobile-community.webp'
import './account-download.css'

export default function AccountDownloadPage() {
  const androidFirst = /Android/i.test(navigator.userAgent)
  const { hash, key } = useLocation()
  const navigation = useNavigationType()
  const installer = useQuery({
    queryKey: ['web', 'windows-download'],
    queryFn: ({ signal }) => getWindowsDownload(signal),
    staleTime: 5 * 60_000,
    retry: false,
  })
  const androidInstaller = useQuery({
    queryKey: ['web', 'android-download'],
    queryFn: ({ signal }) => getAndroidDownload(signal),
    staleTime: 5 * 60_000,
    retry: false,
  })
  const apk = androidInstaller.isError ? undefined : androidInstaller.data
  useEffect(() => {
    if (hash === '#android' || hash === '#windows') {
      document.getElementById(hash.slice(1))?.scrollIntoView?.({ block: 'start', behavior: navigation !== 'POP' && !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'smooth' : 'instant' })
    }
  }, [hash, key, navigation])

  const windows = <section key="windows" className="dl-platform dl-windows" aria-labelledby="windows">
    <div className="dl-copy">
      <h2 id="windows">Windows 版</h2>
      <p>在桌面工作台使用墨域写作助手，整理大纲、编辑章节、查看任务记录。</p>
      {installer.isError ? <>
        <p className="dl-note" role="status">暂时无法读取 Windows 安装包信息。</p>
        <a className="dl-action" href={WINDOWS_RELEASES_URL} target={newTabTarget()} rel="noopener noreferrer">前往发布页下载<ArrowUpRight aria-hidden="true" size={16} /></a>
      </> : installer.data ? <>
        <a className="dl-action" href={installer.data.url}><ArrowDownToLine aria-hidden="true" size={16} />下载 Windows x64 版</a>
        <p className="dl-note">Windows x64 · v{installer.data.version}</p>
        {installer.data.channel === 'preview' && <p className="dl-note">当前为未签名预览版，暂不支持自动更新。安装时 Windows 可能会显示“未知发布者”。</p>}
      </> : <p className="dl-note" role="status">正在读取 Windows 安装包信息…</p>}
    </div>
    <div className="dl-art"><img src={studioImage} alt="Windows 版 Studio 中的第三章细纲对话和工作区变更" width="2559" height="1529" /></div>
  </section>
  const android = <section key="android" className="dl-platform dl-android" aria-labelledby="android">
    <div className="dl-copy">
      <h2 id="android">Android 版</h2>
      <p>在手机上从书架打开作品、继续读章节，也能进入社区查看讨论与回复。</p>
      <a className="dl-action" href={apk?.url ?? ANDROID_APK_URL}><ArrowDownToLine aria-hidden="true" size={16} />下载安卓安装包</a>
      {apk ? <p className="dl-note">Android · v{apk.version} · APK</p> :
        <p className="dl-note" role="status">{androidInstaller.isError ? '暂时无法读取版本信息，可从官网通用入口下载 APK。' : '正在读取 Android 版本信息…'}</p>}
    </div>
    <div className="dl-art"><img src={communityImage} alt="安卓客户端的社区动态、消息列表和个人书架" width="1280" height="960" loading="lazy" /></div>
  </section>

  return <AccountLayout withSidebar={false}>
    <div className="account-download">
      <header className="dl-header">
        <h1>下载启创墨域</h1>
        <nav aria-label="选择下载平台">
          <Link to="#windows"><WindowsIcon />Windows</Link>
          <Link to="#android"><AndroidIcon />Android</Link>
        </nav>
      </header>
      {androidFirst ? [android, windows] : [windows, android]}
    </div>
  </AccountLayout>
}
