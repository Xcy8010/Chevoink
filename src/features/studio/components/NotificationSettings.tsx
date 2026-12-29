import { useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Check, ChevronDown, Pause, Play, Volume2, VolumeX } from 'lucide-react'
import { useShellStore } from '@/store/useShellStore'
import { createSoundPlayer } from '@/features/notifications/sound'
import {
  defaults, kinds, notifications, readSettings, saveSettings, settingsKey, toneIds, tones,
  type NoticeKind, type Preferences, type Tone,
} from '@/features/notifications/preferences'
import './notification-settings.css'

function Row({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return <div className="studio-settings-row">
    <div className="studio-settings-row-copy">
      <span className="studio-settings-row-title">{title}</span>
      {hint && <p>{hint}</p>}
    </div>
    {children}
  </div>
}

function Select<T extends string>({ title, value, options, change }: {
  title: string; value: T; options: readonly T[]; change: (value: T) => void
}) {
  return <span className="sound-select">
    <select aria-label={title} value={value} onChange={event => change(event.target.value as T)}>
      {options.map(option => <option key={option}>{option}</option>)}
    </select>
    <ChevronDown aria-hidden size={15} />
  </span>
}

function position(kind: NoticeKind, anchor: HTMLButtonElement) {
  const rect = anchor.getBoundingClientRect()
  const above = rect.top - 16
  const below = window.innerHeight - rect.bottom - 16
  const up = above > below && below < 430
  return {
    kind, anchor,
    style: {
      left: Math.max(8, rect.right - 212), maxHeight: Math.max(above, below),
      top: up ? undefined : rect.bottom + 6,
      bottom: up ? window.innerHeight - rect.top + 6 : undefined,
    },
  }
}

function PreferencesPanel({ owner }: { owner: string }) {
  const [prefs, setPrefs] = useState(() => readSettings(owner))
  const [menu, setMenu] = useState<ReturnType<typeof position> | null>(null)
  const [playing, setPlaying] = useState('')
  const [error, setError] = useState(false)
  const player = useRef<ReturnType<typeof createSoundPlayer> | null>(null)
  const stop = useRef<() => void>(() => {})
  const list = useRef<HTMLDivElement>(null)
  useEffect(() => {
    function sync(event: StorageEvent) {
      if (event.key !== settingsKey(owner)) return
      stop.current()
      setPrefs(readSettings(owner))
    }
    window.addEventListener('storage', sync)
    return () => {
      window.removeEventListener('storage', sync)
      player.current?.close()
      player.current = null
    }
  }, [owner])

  const anchor = menu?.anchor
  useEffect(() => {
    if (!anchor) return
    const kind = anchor.dataset.kind as NoticeKind
    function outside(event: Event) {
      if (event.target instanceof Node && !list.current?.contains(event.target) && !anchor?.contains(event.target)) setMenu(null)
    }
    function escape(event: KeyboardEvent) {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      setMenu(null)
      anchor?.focus({ preventScroll: true })
    }
    function relocate() {
      if (!anchor) return
      const rect = anchor.getBoundingClientRect()
      const top = main?.getBoundingClientRect().top ?? 0
      setMenu(rect.bottom <= top || rect.top >= window.innerHeight ? null : position(kind, anchor))
    }
    const main = anchor.closest('main')
    if (anchor.matches(':focus-visible')) list.current?.querySelector<HTMLButtonElement>('[aria-pressed=true]')?.focus({ preventScroll: true })
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('keydown', escape, true)
    main?.addEventListener('scroll', relocate)
    window.addEventListener('resize', relocate)
    return () => {
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('keydown', escape, true)
      main?.removeEventListener('scroll', relocate)
      window.removeEventListener('resize', relocate)
    }
  }, [anchor])

  function change(patch: Partial<Preferences>) {
    const next = { ...prefs, ...patch }
    saveSettings(owner, next)
    setPrefs(next)
  }
  function preview(tone: Tone, id: string, volume = prefs.volume) {
    stop.current()
    setError(false)
    if (tone === 'mute' || !volume || id === playing) return
    const audio = player.current ??= createSoundPlayer()
    audio.unlock()
    setPlaying(id)
    stop.current = audio.play(tone, volume, failed => { setPlaying(''); setError(failed) })
  }
  function playButton(tone: Tone, id: string) {
    return <button type="button" className="sound-play" disabled={tone === 'mute'}
      aria-label={(playing === id ? '停止试听' : '试听') + tones[tone][0]} onClick={() => preview(tone, id)}>
      {tone === 'mute' ? <VolumeX size={14} /> : playing === id ? <Pause size={14} /> : <Play size={14} />}
    </button>
  }
  function toggle(kind: NoticeKind, enabled: boolean) {
    change({ alerts: { ...prefs.alerts, [kind]: enabled } })
    if (enabled && kind !== 'ink' && typeof Notification !== 'undefined' && Notification.permission === 'default') {
      void Notification.requestPermission().catch(() => {})
    }
  }
  function choose(tone: Tone) {
    if (!menu) return
    change({ mode: '自定义', sounds: { ...prefs.sounds, [menu.kind]: tone } })
    setMenu(null)
    menu.anchor.focus({ preventScroll: true })
    preview(tone, menu.kind)
  }
  function previewVolume(volume: number) {
    preview(kinds.map(k => prefs.sounds[k]).find(id => id !== 'mute') ?? 'kouzhu', 'volume', volume)
  }
  return <div className="sound-body">
    <p>选择要接收的通知及提醒方式</p>
    <section>
      <h2>桌面通知</h2>
      {kinds.map(kind => {
        const { label, hint } = notifications[kind]
        return <Row key={kind} title={label} hint={hint}>
          {kind === 'done'
            ? <Select title={label} options={['仅在未查看时', '从不']} value={prefs.alerts.done ? '仅在未查看时' : '从不'} change={v => toggle(kind, v !== '从不')} />
            : <button type="button" className="studio-settings-toggle" role="switch" aria-label={label}
                aria-checked={prefs.alerts[kind]} onClick={() => toggle(kind, !prefs.alerts[kind])}><span aria-hidden /></button>}
        </Row>
      })}
      <Row title="通知提示音" hint="离开对应会话、切换标签页或应用时播放">
        <Select<Preferences['mode']> title="通知提示音" options={['默认', '自定义', '静音']} value={prefs.mode} change={mode => {
          stop.current()
          change(mode === '默认' ? { mode, sounds: defaults().sounds } : { mode })
        }} />
      </Row>
    </section>
    <section>
      <h2>提示音设置<button type="button" onClick={() => { stop.current(); change({ ...defaults(), alerts: prefs.alerts }) }}>恢复默认</button></h2>
      {kinds.map(kind => {
        const name = notifications[kind].name
        const tone = prefs.sounds[kind]
        return <Row title={name} key={kind}>
          <div className="sound-controls">
            {playButton(tone, kind)}
            <button type="button" className="sound-pick" data-kind={kind} aria-expanded={menu?.kind === kind}
              aria-label={name + '提示音，' + tones[tone][0]}
              onClick={e => setMenu(menu?.kind === kind ? null : position(kind, e.currentTarget))}>
              {tones[tone][0]}<ChevronDown size={14} />
            </button>
          </div>
        </Row>
      })}
      <Row title="提示音量">
        <div className="sound-controls">
          <Volume2 size={15} />
          <input aria-label="提示音量" type="range" min="0" max="100" value={prefs.volume}
            onChange={e => change({ volume: Number(e.target.value) })}
            onPointerUp={e => previewVolume(Number(e.currentTarget.value))}
            onKeyUp={e => { if (e.key.startsWith('Arrow')) previewVolume(Number(e.currentTarget.value)) }} />
          <output>{prefs.volume}%</output>
        </div>
      </Row>
      {error && <p role="alert">无法播放，请检查浏览器声音权限</p>}
    </section>
    {menu && createPortal(<div className="sound-list studio-settings-style" style={menu.style} ref={list}>
      {toneIds.map(tone => <div key={tone}>
        <button type="button" className="sound-choice" aria-pressed={prefs.sounds[menu.kind] === tone} onClick={() => choose(tone)}>
          <span>{prefs.sounds[menu.kind] === tone && <Check size={14} />}</span>
          <span>{tones[tone][0]}<small>{tones[tone][1]}</small></span>
        </button>
        {tone !== 'mute' && playButton(tone, 'pick-' + tone)}
      </div>)}
    </div>, document.body)}
  </div>
}

export default function NotificationSettings() {
  const owner = useShellStore(state => state.sessionUser?.id)
  return owner ? <PreferencesPanel key={owner} owner={owner} /> : null
}
