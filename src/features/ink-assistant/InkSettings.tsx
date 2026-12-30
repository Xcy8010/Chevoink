import { isHandheldUI, isNativeAndroidTablet, subscribeStudioViewport } from '@/lib/handheld'
import { Check, PencilLine } from 'lucide-react'
import { useState, useSyncExternalStore } from 'react'
import ChoiceMenu from '@/components/ui/ChoiceMenu'
import { useToast } from '@/components/ui/toast-context'
import { useInk } from './ink-context'
import { command, inkApi } from './ink-client'
import { InkPortrait } from './InkPortrait'
import { InkNoticeSettings } from './InkNoticeSettings'
import { InkEditor } from './InkEditor'
import { inkLookLabel } from '../../../shared/ink-profile-look'

const looks = [
  { id: 'ink', name: inkLookLabel('ink'), description: '墨滴精灵，尾尖泛着青光' },
  { id: 'fish', name: inkLookLabel('fish'), description: '蓝发少女，围裙上绣着小鲸鱼' },
] as const

const portraitTablet = () => isNativeAndroidTablet() &&
  (window.screen.orientation?.type?.startsWith('portrait') ?? window.screen.height >= window.screen.width)

export default function InkSettings() {
  const ink = useInk()
  const toast = useToast()
  const portrait = useSyncExternalStore(subscribeStudioViewport, portraitTablet, () => false)
  const [editing, setEditing] = useState(false)
  const [busy, setBusy] = useState(false)
  if (!ink?.identity) return <p role="status">正在读取伙伴设置…</p>
  const { profile, version, epoch } = ink.identity
  const show = !!profile && ink.pet.show
  return <section className="studio-settings-groups text-[var(--text-primary)]">
    <div className="mb-4 flex items-center justify-between gap-2">
      <span className="text-xs text-[var(--text-secondary)]">{isHandheldUI()?'在创作区显示伙伴悬浮窗':<>按 <kbd className="rounded bg-[var(--surface-muted)] px-1.5 py-1">Alt + Shift + P</kbd> 显示或隐藏智能伙伴</>}</span>
      <button type="button" className="shrink-0 rounded-lg bg-[var(--surface-muted)] px-3 py-2 text-sm" onClick={ink.togglePet}>{show ? '隐藏智能伙伴' : '显示智能伙伴'}</button>
    </div>
    <div className="mb-8 flex flex-col items-center gap-3">
      <InkPortrait size={130} fish={profile?.look === 'fish'} quiet={ink.pet.quiet} preview/>
      <button type="button" className="flex items-center gap-2 text-lg font-semibold" onClick={() => profile ? setEditing(true) : ink.open()}>
        {profile ? <><PencilLine size={16}/>{profile.name}</> : '领养小墨'}
      </button>
    </div>
    <section className="studio-settings-group"><h2>我的智能伙伴</h2>
      <div className="grid gap-3 sm:grid-cols-2">
        {looks.map(look => {
          const selected = profile?.look === look.id
          return <button type="button" key={look.id} disabled={busy} aria-pressed={selected} onClick={async () => {
            if (!profile) { ink.togglePet(); return }
            if (selected || busy) return
            setBusy(true)
            try {
              await inkApi.execute(command(epoch, { kind: 'profile', name: profile.name, look: look.id, version }))
              const view = await inkApi.view()
              ink.updated(view)
              ink.refresh(true)
              if (view.profile?.look !== look.id) toast.error('设置有变化，请重新选择。')
            } catch { toast.error('暂时没能换好，稍后再试。') } finally { setBusy(false) }
          }} className="flex min-w-0 items-center gap-3 rounded-2xl border border-[var(--border-subtle)] px-4 py-3 text-left hover:bg-[var(--surface-muted)] aria-pressed:border-[var(--text-secondary)]">
            <InkPortrait fish={look.id === 'fish'} size={80} still/>
            <span className="flex flex-1 flex-col gap-1"><strong>{look.name}</strong>
              <span className="text-xs text-[var(--text-secondary)]">{look.description}</span></span>
            {selected && <Check size={18} className={portrait ? "shrink-0 sm:me-3.5" : "shrink-0"}/>}
          </button>
        })}
      </div>
    </section>
    <section className="studio-settings-group">
      <h2>陪伴偏好</h2><div className="studio-settings-card">
        <div className="studio-settings-row spacious"><span className="studio-settings-row-title">显示范围</span>
          <ChoiceMenu label="显示范围" value={ink.pet.scope} options={[{ value: 'all', label: '墨域全站' }, { value: 'studio', label: '仅创作区' }]} onChange={scope => ink.setPet({ scope })}/>
        </div>
        <div className="studio-settings-row spacious"><div className="studio-settings-row-copy"><span className="studio-settings-row-title">安静陪伴</span><p>保留日常呼吸，减少主动动作。</p></div>
          <button role="switch" aria-label="安静陪伴" aria-checked={ink.pet.quiet} type="button" className="w-10 rounded-full bg-[var(--surface-muted)] p-0.5 aria-checked:bg-[var(--text-primary)]" onClick={() => ink.setPet({ quiet: !ink.pet.quiet })}>
            <span className={'block h-4 w-4 rounded-full transition-transform ' + (ink.pet.quiet ? 'translate-x-5 bg-[var(--surface-default)]' : 'bg-[var(--text-primary)]')}/>
          </button>
        </div>
        <div className="studio-settings-row spacious"><span className="studio-settings-row-title">屏幕位置</span>
          <button type="button" className="rounded-lg border border-[var(--border-subtle)] px-3 py-2 text-sm" onClick={() => ink.setPet({ point: undefined })}>恢复默认</button>
        </div>
      </div>
    </section>
    {profile && <InkNoticeSettings key={ink.owner + ':' + epoch} owner={ink.owner} identity={ink.identity} changed={() => ink.refresh(true)}/>}
    {editing && profile && <InkEditor close={() => setEditing(false)}/>}
  </section>
}
