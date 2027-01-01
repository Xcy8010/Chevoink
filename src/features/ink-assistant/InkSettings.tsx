import { isHandheldUI } from '@/lib/handheld'
import { PencilLine } from 'lucide-react'
import { useState, useSyncExternalStore } from 'react'
import type { InkLook } from '../../../shared/ink-profile-look'
import ChoiceMenu from '@/components/ui/ChoiceMenu'
import { useToast } from '@/components/ui/toast-context'
import { useInk, type InkSessionState } from './ink-context'
import { command, inkApi } from './ink-client'
import { InkPortrait } from './InkPortrait'
import { InkNoticeSettings } from './InkNoticeSettings'
import { InkEditor } from './InkEditor'
import { InkLookPicker } from './InkLookPicker'
import './look-picker.css'

// The settings panel may close while a write is in flight. Its session scope
// survives that close, but is retired on account, device or epoch changes.
const switches = new WeakMap<object, ReturnType<typeof lookQueue>>()
function lookQueue() {
  const listeners = new Set<() => void>()
  let pending: InkLook | undefined
  let confirmed: { look: InkLook; name: string; version: number } | undefined
  function publish(look?: InkLook) {
    pending = look
    listeners.forEach(update => update())
  }
  return {
    subscribe(update: () => void) {
      listeners.add(update)
      return () => { listeners.delete(update) }
    },
    // A cache notification may arrive one render after the verified write.
    read(identity?: InkSessionState['identity']) {
      return pending ?? (identity && confirmed && confirmed.version > identity.version ? confirmed.look : identity?.profile?.look)
    },
    async choose(ink: InkSessionState, look: InkLook, error: (message: string) => void) {
      const identity = ink.identity
      if (!identity?.profile) { ink.togglePet(); return }
      if (this.read(identity) === look) return
      const active = !!pending
      publish(look)
      if (active) return
      const { epoch, profile: { name } } = identity
      let version = confirmed?.name === name ? Math.max(confirmed.version, identity.version) : identity.version
      const outbox = ink.draft?.outbox
      const generation = outbox?.generation()
      const current = () => outbox?.generation() === generation
      try {
        while (pending) {
          const target = pending
          const reply = await inkApi.execute(command(epoch, { kind: 'profile', name, look: target, version }))
          if (!current()) return
          const view = await inkApi.view()
          if (!current()) return
          if (view.epoch === epoch) ink.updated(view)
          if (reply.failure || view.epoch !== epoch || view.version !== version + 1 ||
            view.profile?.name !== name || view.profile.look !== target) {
            error('设置有变化，请重新选择。')
            return
          }
          version = view.version
          confirmed = { name, look: target, version }
          if (pending === target) break
        }
      } catch {
        if (current()) error('未能确认形象已保存，请稍后核对。')
      } finally {
        publish()
        if (current()) ink.refresh(true)
      }
    },
  }
}

const empty = lookQueue()
function sessionQueue(ink: InkSessionState | null) {
  if (!ink) return empty
  const key = ink.draft ?? ink.updated
  const queue = switches.get(key) ?? lookQueue()
  switches.set(key, queue)
  return queue
}

export default function InkSettings() {
  const ink = useInk()
  const toast = useToast()
  const [editing, setEditing] = useState(false)
  const queue = sessionQueue(ink)
  const selected = useSyncExternalStore(queue.subscribe, () => queue.read(ink?.identity))
  if (!ink?.identity) return <p role="status">正在读取伙伴设置…</p>
  const { profile, epoch } = ink.identity
  const show = !!profile && ink.pet.show
  return <section className="studio-settings-groups text-[var(--text-primary)]">
    <div className="mb-4 flex items-center justify-between gap-2">
      <span className="text-xs text-[var(--text-secondary)]">{isHandheldUI()?'在创作区显示伙伴悬浮窗':<>按 <kbd className="rounded bg-[var(--surface-muted)] px-1.5 py-1">Alt + Shift + P</kbd> 显示或隐藏智能伙伴</>}</span>
      <button type="button" className="shrink-0 rounded-lg bg-[var(--surface-muted)] px-3 py-2 text-sm" onClick={ink.togglePet}>{show ? '隐藏智能伙伴' : '显示智能伙伴'}</button>
    </div>
    <div className="mb-8 flex flex-col items-center gap-3">
      <InkPortrait size={130} look={selected ?? 'ink'} quiet={ink.pet.quiet} preview/>
      <button type="button" className="flex items-center gap-2 text-lg font-semibold" onClick={() => profile ? setEditing(true) : ink.open()}>
        {profile ? <><PencilLine size={16}/>{profile.name}</> : '领养小墨'}
      </button>
    </div>
    <section className="studio-settings-group"><h2>我的智能伙伴</h2>
      <InkLookPicker selected={selected} busy={false} choose={look => void queue.choose(ink, look, toast.error)}/>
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
