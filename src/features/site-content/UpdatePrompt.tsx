import { useEffect, useState } from 'react'
import { requiresAndroidUpdate, verifiedAndroidDownload } from '@/lib/app-update'
import { subscribeNativeAppBack } from '@/features/studio/platform-capabilities'
import { downloadDesktopUpdate, installDesktopUpdate } from '@/lib/desktop-update'
import { openExternalUrl } from '@/lib/native-app'
import StudioAnnouncementDialog from './StudioAnnouncementDialog'

export default function UpdatePrompt({ offer, onDismiss, onBeforeShow, invoker }: {
  offer: import('./startup-prompt').UpdateOffer
  onDismiss: () => void
  onBeforeShow?: () => boolean
  invoker?: HTMLButtonElement | null
}) {
  const [stage, setStage] = useState<'available' | 'downloading' | 'downloaded' | 'confirming'>('available')
  const [error, setError] = useState('')
  const busy = stage === 'downloading' || stage === 'confirming'
  const version = offer.platform === 'windows' ? offer.update.version : offer.manifest.latestVersionName
  const notes = offer.platform === 'windows' ? offer.update.notes : offer.manifest.notes
  const mandatory = offer.platform === 'android' && requiresAndroidUpdate(offer.manifest)
  useEffect(() => {
    if (mandatory) return subscribeNativeAppBack(() => {})
  }, [mandatory])

  async function action() {
    setError('')
    if (offer.platform === 'android') {
      try {
        openExternalUrl(verifiedAndroidDownload(offer.manifest).url)
        if (!mandatory) onDismiss()
      } catch {
        setError('暂时无法打开下载，请稍后重试。')
      }
      return
    }
    if (stage === 'downloaded') {
      setStage('confirming')
      try {
        await installDesktopUpdate(offer.update.version)
        onDismiss()
      } catch {
        setError('未能安装更新。请稍后重试。')
        setStage('downloaded')
      }
      return
    }
    setStage('downloading')
    try {
      await downloadDesktopUpdate(offer.update.version)
      setStage('downloaded')
    } catch {
      setStage('available')
      setError('下载或签名校验未完成，请稍后重试。')
    }
  }

  return <StudioAnnouncementDialog coverTitle="版本更新"
    item={{
      title: `${mandatory ? '重要更新' : '发现新版本'} ${version ?? ''}`.trim(),
      body: mandatory ? '需要更新启创墨域。当前版本已不再支持，请安装最新版后继续使用。' : notes?.trim() || '更新可获取最新功能与修复。',
    }}
    invoker={invoker} onBeforeShow={onBeforeShow} onDismiss={onDismiss} dismissible={!mandatory}
    actions={<>
      <button type="button" className="studio-announcement-close" disabled={busy} onClick={() => void action()}>
        {stage === 'downloading' ? '下载中…' : stage === 'confirming' ? '等待确认…' : stage === 'downloaded' ? '确认安装' : '立即更新'}
      </button>
      <p className="studio-announcement-update-status" role={error ? 'alert' : 'status'}>
        {error || (stage === 'downloaded' ? '安装包已下载并通过签名校验。' : '')}
      </p>
    </>}
  />
}
