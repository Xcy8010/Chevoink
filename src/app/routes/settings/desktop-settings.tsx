import { useEffect, useRef, useState } from 'react'
import { ExternalLink, Info, RefreshCw } from 'lucide-react'
import { invoke } from '@tauri-apps/api/core'
import { useToast } from '@/components/ui/toast-context'
import UpdatePrompt from '@/features/site-content/UpdatePrompt'
import { useStartupPrompt } from '@/features/site-content/startup-prompt'
import { checkDesktopUpdate, getDesktopInfo, type DesktopInfo, type DesktopUpdate } from '@/lib/desktop-update'
import { SectionTitle, SettingsGroup, SettingsRow } from './settings-row'

export default function DesktopSettings() {
  const toast = useToast()
  const { available, beginManualUpdate } = useStartupPrompt()
  const [info, setInfo] = useState<DesktopInfo | null>(null)
  const [checked, setChecked] = useState<DesktopUpdate | null>()
  const [open, setOpen] = useState<DesktopUpdate | null>(null)
  const [busy, setBusy] = useState(false)
  const invoker = useRef<HTMLButtonElement | null>(null)
  const update = checked !== undefined ? checked : available?.platform === 'windows' ? available.update : null
  useEffect(() => {
    let cancelled = false
    void getDesktopInfo().then(value => {
      if (!cancelled) setInfo(value)
    }).catch(() => { /* Older hosts keep their native menu. */ })
    return () => { cancelled = true }
  }, [])

  async function act(action: 'update' | 'browser') {
    if (busy || open) return
    if (info?.settingsActions !== 1) {
      toast.info('此版本请使用原客户端菜单，或手动安装新版客户端。')
      return
    }
    if (action === 'update') {
      if (!beginManualUpdate()) return
      invoker.current = document.activeElement instanceof HTMLButtonElement ? document.activeElement : null
      if (update) {
        setOpen(update)
        return
      }
    }

    setBusy(true)
    try {
      if (action === 'update' && info.updateDialogs === 1) {
        const result = await checkDesktopUpdate(true)
        if (result.status === 'update') {
          setChecked(result.update)
          setOpen(result.update)
        } else if (result.status === 'latest') {
          setChecked(null)
          toast.success('当前已是最新版本。')
        } else {
          toast.info('当前版本请从官网或 Windows 发行页手动更新。')
        }
      } else {
        await invoke('desktop_settings_action', { action })
      }
    } catch {
      toast.error('客户端操作未完成，请稍后重试。')
    } finally {
      setBusy(false)
    }
  }

  return <section id="settings-about">
    <SectionTitle>Windows 客户端</SectionTitle>
    <SettingsGroup>
      <SettingsRow icon={<RefreshCw className="size-[18px]" />} title="检查客户端更新"
        value={busy ? '检查中…' : update ? `发现新版本 ${update.version}` : undefined}
        onClick={() => void act('update')} />
      <SettingsRow icon={<ExternalLink className="size-[18px]" />} title="在浏览器打开官网" onClick={() => void act('browser')} />
      <SettingsRow icon={<Info className="size-[18px]" />} title="版本信息" caption={`Windows x64 · ${info?.version ?? navigator.userAgent.match(/ChevoinkDesktop\/([\d.]+)/)?.[1] ?? '未知'}`} />
    </SettingsGroup>
    {open && <UpdatePrompt offer={{ platform: 'windows', update: open }} onDismiss={() => setOpen(null)} invoker={invoker.current} />}
  </section>
}
