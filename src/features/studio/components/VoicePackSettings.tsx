import { useVoiceInput } from '../agent/hooks/useVoiceInput'

export default function VoicePackSettings() {
  const voice = useVoiceInput({ scopeKey: 'studio-voice-pack-settings', disabled: false, onTranscript: () => undefined })
  const downloading = voice.packProgress !== null
  const unavailable = voice.packState === 'unavailable'
  const incomplete = voice.packState === 'incomplete'
  const action = unavailable ? '重新检查' : incomplete ? '修复语音包' : voice.modelReady ? '删除本机语音包' : '下载本机语音包'
  const busy = downloading || ['checking', 'downloading', 'deleting'].includes(voice.state)
  return (
    <section aria-label="语言包" className="space-y-4">
      <p className="text-sm font-medium">本机语音包</p>
      <p role="status" className="text-xs text-[var(--text-secondary)]">
        {downloading ? `正在下载 ${Math.floor(voice.progress * 100)}%` : voice.state === 'checking' ? '正在检查…' : voice.state === 'deleting' ? '正在删除…' : unavailable ? '检查失败' : incomplete ? '文件不完整' : voice.modelReady ? '已下载' : '未下载'}
      </p>
      {voice.error ? <p role="alert" className="text-xs text-red-500">{voice.error}</p> : null}
      <button type="button" disabled={busy} onClick={() => {
        if (unavailable) voice.retryCheck?.()
        else void (voice.modelReady ? voice.removeModel() : voice.download())
      }} className="min-h-11 rounded-lg border border-[var(--border-subtle)] px-4 text-sm disabled:opacity-50">
        {downloading ? '下载中' : voice.state === 'checking' ? '检查中' : voice.state === 'deleting' ? '删除中' : action}
      </button>
      {downloading ? <button type="button" onClick={voice.cancelDownload} className="ml-3 min-h-11 px-3 text-sm">取消下载</button> : null}
    </section>
  )
}
