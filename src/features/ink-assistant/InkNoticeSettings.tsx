import { useLayoutEffect, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import ChoiceMenu from '@/components/ui/ChoiceMenu'
import { useToast } from '@/components/ui/toast-context'
import { command, inkApi, type InkIdentity } from './ink-client'
import { deviceNoticeMode, disableNotice, enableNotice, supported } from './ink-notices'

function showTime(minutes: number) {
  return [Math.floor(minutes / 60), minutes % 60].map(n => String(n).padStart(2, '0')).join(':')
}
function minute(value: string) {
  const [h, m] = value.split(':').map(Number)
  return h * 60 + m
}

type Period = { custom: boolean; from: string; to: string; zone: string }
function period(silence: InkIdentity['silence']): Period {
  return { custom: !!silence, from: showTime(silence?.start ?? 1320), to: showTime(silence?.end ?? 480),
    zone: silence?.zone ?? Intl.DateTimeFormat().resolvedOptions().timeZone }
}
function samePeriod(a: Period, b: Period) {
  return a.custom === b.custom && (!a.custom || a.from === b.from && a.to === b.to && a.zone === b.zone)
}
function zoneName(zone: string) {
  try {
    const parts = new Intl.DateTimeFormat('zh-CN', { timeZone: zone, timeZoneName: 'longGeneric' }).formatToParts()
    return parts.find(part => part.type === 'timeZoneName')?.value ?? zone
  } catch { return zone }
}

type Once = NonNullable<InkIdentity['quietOnce']>
const localTime = new Intl.DateTimeFormat('zh-CN', { month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
function TemporaryQuiet({ start, end }: Once) {
  const [now, setNow] = useState(Date.now)
  useLayoutEffect(() => {
    if (end <= now) return
    const next = now < start ? start : end
    const timer = window.setTimeout(() => setNow(Date.now()), Math.min(2_147_000_000, Math.max(1, next - Date.now())))
    return () => window.clearTimeout(timer)
  }, [start, end, now])
  if (end <= now) return null
  return <div className="studio-settings-row spacious">
    <div className="studio-settings-row-copy">
      <span className="studio-settings-row-title">{now < start ? '已安排一次免打扰' : '临时免打扰生效中'}</span>
      <p>{localTime.format(start)} 至 {localTime.format(end)}（本地时间）。保存日常免打扰设置会同时取消这次安排。</p>
    </div>
  </div>
}

export function InkNoticeSettings({ owner, identity, changed }: {
  owner: string; identity: InkIdentity; changed: () => void
}) {
  const toast = useToast()
  const [saved, setSaved] = useState<InkIdentity>()
  const { version, epoch, silence, quietOnce } = saved && saved.epoch === identity.epoch && saved.version > identity.version ? saved : identity
  const setting = useQuery({ queryKey: ['ink', owner, 'notices'], queryFn: async ({ signal }) => {
    const saved = await inkApi.notices(signal)
    return { ...saved, deviceMode: await deviceNoticeMode(owner, saved) }
  }, retry: false, staleTime: 60_000, refetchOnWindowFocus: 'always', refetchOnMount: 'always' })
  const mode = supported() && Notification.permission === 'granted' && !setting.isError && setting.data?.owner === owner
    ? setting.data.deviceMode ?? 'off' : 'off'
  const enabled = mode !== 'off'
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState('')
  const [draft, setDraft] = useState<{ base: Period; value: Period; once?: Once }>()
  const mounted = useRef(false)
  useLayoutEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])
  const refresh = setting.refetch
  useLayoutEffect(() => {
    if (!supported() || !navigator.permissions?.query) return
    let status: PermissionStatus | undefined, closed = false
    const update = () => { setNote(''); void refresh() }
    void navigator.permissions.query({ name: 'notifications' }).then(value => {
      if (closed) return
      status = value
      status.addEventListener('change', update)
    }).catch(() => {})
    return () => { closed = true; status?.removeEventListener('change', update) }
  }, [refresh])
  const current = period(silence)
  const value = draft?.value ?? current
  const { custom, from, to, zone } = value
  const dirty = !samePeriod(value, current)
  const added = quietOnce && (quietOnce.start !== draft?.once?.start || quietOnce.end !== draft?.once?.end)
  const conflict = dirty && draft && (added || !samePeriod(current, draft.base))
  const error = conflict ? '免打扰设置已在别处更改，请取消编辑后重新核对。' :
    custom && (!from || !to) ? '请填写开始和结束时间。' : custom && from === to ? '开始和结束时间要不同。' : ''
  function edit(patch: Partial<Period>) {
    const next = { ...value, ...patch }
    setDraft(samePeriod(next, current) ? undefined : {
      base: dirty && draft ? draft.base : current, once: dirty && draft ? draft.once : quietOnce, value: next,
    })
    setNote('')
  }
  async function toggle() {
    if (busy || !setting.data || setting.data.owner !== owner) return
    setBusy(true)
    setNote('')
    try {
      if (enabled) await disableNotice(owner, setting.data.binding)
      else {
        const result = await enableNotice(owner, setting.data.binding, setting.data.publicKey)
        if (result === 'denied') setNote('请先在设备或浏览器里允许墨域发送通知。')
        if (result === 'unsupported') setNote('这台设备暂时只能在墨域里查看新消息。')
      }
      await setting.refetch()
    } catch { if (mounted.current) toast.error('暂时改不了通知设置，消息会留在对话里。') }
    finally { setBusy(false) }
  }
  async function saveQuiet() {
    if (busy || !dirty || error) return
    setBusy(true)
    setNote('')
    const next = custom ? { start: minute(from), end: minute(to), zone } : null
    try {
      await inkApi.execute(command(epoch, { kind: 'silence', version, silence: next }))
      if (!mounted.current) return
      const updated = await inkApi.identity()
      if (!mounted.current) return
      changed()
      if (updated.epoch === epoch) setSaved(updated)
      if (updated.epoch !== epoch || updated.silence === undefined || updated.quietOnce || !samePeriod(period(updated.silence), value)) {
        toast.error('设置刚有变化，请再确认一次时间。')
      } else { setDraft(undefined); setNote('已保存免打扰设置。') }
    } catch { if (mounted.current) toast.error('没能保存这段时间，请稍后再试。') }
    finally { setBusy(false) }
  }
  const events = '只提醒约好的时间、关注事项的新进展、交办结果和等你回复的任务。通知不显示正文。'
  const detail = !supported() ? '这台设备可以在墨域里查看新消息。' :
    Notification.permission === 'denied' ? '浏览器已停用通知。请在浏览器设置中允许。' :
    mode === 'page' ? '仅在墨域页面保持后台打开时提醒。' + events :
    mode === 'push' ? events :
    setting.data?.mode && setting.data.mode !== 'off' ? '这台设备暂时收不到通知。消息会留在对话里，你可以尝试重新开启提醒。' :
    '开启后，' + events
  return <section className="studio-settings-group">
    <h2>消息通知</h2>
    <div className="studio-settings-card">
      <div className="studio-settings-row spacious">
        <div className="studio-settings-row-copy"><span className="studio-settings-row-title">在这台设备上提醒我</span><p>{detail}</p></div>
        <button role="switch" aria-label="在这台设备上提醒我" aria-checked={enabled} type="button"
          disabled={busy || setting.data?.owner !== owner || !enabled && !supported()} onClick={() => void toggle()}
          className="w-10 shrink-0 rounded-full bg-[var(--surface-muted)] p-0.5 aria-checked:bg-[var(--text-primary)] disabled:opacity-50">
          <span className={'block h-4 w-4 rounded-full transition-transform ' + (enabled ? 'translate-x-5 bg-[var(--surface-default)]' : 'bg-[var(--text-primary)]')}/>
        </button>
      </div>
      {quietOnce && <TemporaryQuiet key={quietOnce.start + ':' + quietOnce.end} {...quietOnce}/>}
      <div className="studio-settings-row spacious flex-wrap gap-2">
        <div className="studio-settings-row-copy"><span className="studio-settings-row-title">免打扰</span>
          <p>{custom ? '所有设备共用这个时段，按' + zoneName(zone) + '执行。期间只在对话里留消息。' : '跟随各设备的通知设置。选择自定时段可让所有设备同时静音。'}</p>
        </div>
        <ChoiceMenu label="免打扰" disabled={busy} value={custom ? 'custom' : 'device'}
          options={[{ value: 'device', label: '跟随设备' }, { value: 'custom', label: '自定时段' }]}
          onChange={option => edit({ custom: option === 'custom' })}/>
      </div>
      {(custom || dirty) && <div className="studio-settings-row spacious flex-wrap gap-2">
        {custom && <div className="flex flex-wrap items-center gap-2 text-sm">
          <input aria-label="免打扰开始时间" disabled={busy} className="rounded-lg bg-[var(--surface-muted)] px-2 py-1.5" type="time" value={from} onChange={e => edit({ from: e.target.value })}/>
          <span>{minute(from) > minute(to) ? '至次日' : '至'}</span>
          <input aria-label="免打扰结束时间" disabled={busy} className="rounded-lg bg-[var(--surface-muted)] px-2 py-1.5" type="time" value={to} onChange={e => edit({ to: e.target.value })}/>
        </div>}
        {dirty && <div className="ml-auto flex items-center gap-2 text-sm">
          <button type="button" disabled={busy} className="rounded-lg px-3 py-2 hover:bg-[var(--surface-muted)]"
            onClick={() => { setDraft(undefined); setNote('') }}>取消</button>
          <button type="button" className="rounded-lg border border-[var(--border-subtle)] px-3 py-2 disabled:opacity-50"
            disabled={busy || !!error} onClick={() => void saveQuiet()}>{busy ? '保存中…' : '保存'}</button>
        </div>}
      </div>}
    </div>
    {(note || error || setting.isError) && <p className="mt-2 text-xs text-[var(--text-secondary)]" role="status">
      {error || note || '暂时读取不到这台设备的设置。'}
    </p>}
  </section>
}
