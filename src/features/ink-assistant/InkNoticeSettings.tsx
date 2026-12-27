import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import ChoiceMenu from '@/components/ui/ChoiceMenu'
import { command, inkApi, type InkIdentity } from './ink-client'
import { disableNotice, enableNotice, supported } from './ink-notices'

function showTime(minutes: number) {
  return [Math.floor(minutes / 60), minutes % 60].map(n => String(n).padStart(2, '0')).join(':')
}
function minute(value: string) {
  const [h, m] = value.split(':').map(Number)
  return h * 60 + m
}

export function InkNoticeSettings({ owner, identity, changed }: {
  owner: string; identity: InkIdentity; changed: () => void
}) {
  const { version, epoch, silence } = identity
  const setting = useQuery({ queryKey: ['ink', owner, 'notices'], queryFn: ({ signal }) => inkApi.notices(signal), retry: 1, staleTime: 60_000 })
  const mode = setting.data?.mode ?? 'off'
  const enabled = mode !== 'off'
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState('')
  const [pick, setPick] = useState<boolean>()
  const [from, setFrom] = useState(() => showTime(silence?.start ?? 1320))
  const [to, setTo] = useState(() => showTime(silence?.end ?? 480))
  const custom = pick ?? !!silence
  const same = from === to
  const dirty = custom !== !!silence || custom && (minute(from) !== silence?.start || minute(to) !== silence?.end)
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
    } catch { setNote('暂时改不了通知设置，消息会留在对话里。') }
    finally { setBusy(false) }
  }
  async function saveQuiet() {
    if (busy || !dirty || (custom && (!from || !to || same))) return
    setBusy(true)
    setNote('')
    const value = custom ? { start: minute(from), end: minute(to), zone: Intl.DateTimeFormat().resolvedOptions().timeZone } : null
    try {
      await inkApi.execute(command(epoch, { kind: 'silence', version, silence: value }))
      const updated = await inkApi.identity()
      changed()
      if ((updated.silence?.start ?? null) !== (value?.start ?? null) || (updated.silence?.end ?? null) !== (value?.end ?? null)
        || (updated.silence?.zone ?? null) !== (value?.zone ?? null)) setNote('设置刚有变化，请再确认一次时间。')
      else { setPick(undefined); setNote('已保存免打扰设置。') }
    } catch { setNote('没能保存这段时间，请稍后再试。') }
    finally { setBusy(false) }
  }
  const detail = !supported() ? '这台设备可以在墨域里查看新消息。' :
    enabled && Notification.permission !== 'granted' ? '浏览器已停用通知。请在浏览器设置中允许。' :
    mode === 'page' ? '墨域在后台打开时，只提醒约好的事和等你处理的任务。' :
    '只提醒约好的事和等你处理的任务，通知不显示正文。'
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
      <div className="studio-settings-row spacious flex-wrap gap-2">
        <div className="studio-settings-row-copy"><span className="studio-settings-row-title">免打扰</span>
          {custom && <p>这段时间只在对话里留消息。</p>}
        </div>
        <ChoiceMenu label="免打扰" value={custom ? 'custom' : 'device'} options={[{ value: 'device', label: '跟随设备' }, { value: 'custom', label: '自定时段' }]}
          onChange={option => { setPick(option === 'custom'); setNote('') }}/>
      </div>
      {(custom || dirty) && <div className="studio-settings-row spacious flex-wrap gap-2">
        {custom && <div className="flex flex-wrap items-center gap-2 text-sm">
          <input aria-label="免打扰开始时间" className="rounded-lg bg-[var(--surface-muted)] px-2 py-1.5" type="time" value={from} onChange={e => setFrom(e.target.value)}/>
          <span>{minute(from) > minute(to) ? '至次日' : '至'}</span>
          <input aria-label="免打扰结束时间" className="rounded-lg bg-[var(--surface-muted)] px-2 py-1.5" type="time" value={to} onChange={e => setTo(e.target.value)}/>
        </div>}
        {dirty && <button type="button" className="rounded-lg border border-[var(--border-subtle)] px-3 py-2 text-sm disabled:opacity-50"
          disabled={busy || custom && (same || !from || !to)} onClick={() => void saveQuiet()}>保存</button>}
      </div>}
    </div>
    {(note || custom && same || setting.isError) && <p className="mt-2 text-xs text-[var(--text-secondary)]" role="status">
      {custom && same ? '开始和结束时间要不同。' : note || '暂时读取不到这台设备的设置。'}
    </p>}
  </section>
}
